import { ClipType, EndType, FillRule } from "clipper2-ts";
import type { Paths64 } from "clipper2-ts";
import { resolveRibbonParams } from "../curves/index.ts";
import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  approxCubicBezierLength,
  cubicBezierTangent,
  dist,
  dot,
  lenSq,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { CrossingBridge, KnotGeometry } from "../ribbon/index.ts";
import {
  booleanPaths64,
  collectHairlineLoops,
  collectTreePaths64,
  computePolygonsBounds,
  computeSafeScale,
  offsetPaths64,
  polygonsToPaths64,
  polyTreeToFabricationPolygons,
  toJoinType,
  toPath64,
  unionPolygons,
} from "./clipperBridge.ts";
import { flattenBezierSegments, flattenStrandCurve } from "./flatten.ts";
import { resolveFabricationOptions } from "./params.ts";
import type {
  FabricationContourLayer,
  FabricationOptions,
  FabricationPolygon,
  FabricationSilhouetteOptions,
  KnotFabricationResult,
  StrandFabricationResult,
} from "./types.ts";

interface ResolvedCrossingBridge {
  readonly bridge: CrossingBridge;
  readonly overStrandId: string;
  readonly overStepIndex: number;
  readonly underStrandId: string;
  readonly underStepIndex: number;
  readonly cutoutMask64: Paths64;
}

function computeGeometryMaxCoord(geometry: KnotGeometry): number {
  let maxAbs = 0;
  for (const strand of geometry.strands) {
    for (const seg of strand.segments) {
      for (const pt of [seg.p0, seg.p1, seg.p2, seg.p3]) {
        maxAbs = Math.max(maxAbs, Math.abs(pt.x), Math.abs(pt.y));
      }
    }
  }
  return maxAbs + geometry.params.ribbonWidth + geometry.params.crossingGap;
}

function findBestJunctionStepIndex(
  strand: StrandCurve,
  crossingPoint: Vec2,
  targetTangent: Vec2,
  preferAligned: boolean,
  excludeStepIndex?: number,
): number {
  const segs = strand.segments;
  let bestIdx = -1;
  let bestDist = Infinity;
  let bestScore = -Infinity;

  for (let i = 0; i < segs.length; i++) {
    if (i === excludeStepIndex) {
      continue;
    }
    const d = dist(segs[i]!.p3, crossingPoint);
    if (d > 1e-3 && d >= bestDist) {
      continue;
    }
    const tan = cubicBezierTangent(segs[i]!, 1);
    const alignment = dot(tan, targetTangent);
    const score = preferAligned ? alignment : -Math.abs(alignment);
    if (d < bestDist - 1e-6 || (Math.abs(d - bestDist) <= 1e-6 && score > bestScore)) {
      bestDist = d;
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

function resolveCrossingBridges(
  geometry: KnotGeometry,
  topology: KnotTopology | undefined,
  chordTolerance: number,
  scale: number,
  joinType: ReturnType<typeof toJoinType>,
  miterLimit: number,
): ResolvedCrossingBridge[] {
  const { ribbonWidth, crossingGap } = geometry.params;
  const cutoutHalfWidth64 = (ribbonWidth * 0.5 + crossingGap) * scale;
  const strandById = new Map<string, StrandCurve>();
  for (const strand of geometry.strands) {
    strandById.set(strand.strandId, strand);
  }

  const topoMatches =
    topology !== undefined && topology.crossings.length === geometry.bridges.length;

  const resolved: ResolvedCrossingBridge[] = [];
  for (let i = 0; i < geometry.bridges.length; i++) {
    const bridge = geometry.bridges[i]!;
    let overStepIndex = -1;
    let underStepIndex = -1;

    if (topoMatches) {
      const c = topology!.crossings[i]!;
      if (
        c.overStrandId === bridge.overStrandId &&
        c.underStrandId === bridge.underStrandId
      ) {
        overStepIndex = c.overStepIndex;
        underStepIndex = c.underStepIndex;
      }
    }

    if (overStepIndex < 0 || underStepIndex < 0) {
      const overStrand = strandById.get(bridge.overStrandId);
      const underStrand = strandById.get(bridge.underStrandId);
      if (!overStrand || !underStrand) {
        throw new Error(`Missing strand curve for crossing "${bridge.edgeId}"`);
      }
      const inTan = cubicBezierTangent(bridge.inSegment, 1);
      overStepIndex = findBestJunctionStepIndex(
        overStrand,
        bridge.crossingPoint,
        inTan,
        true,
      );
      underStepIndex = findBestJunctionStepIndex(
        underStrand,
        bridge.crossingPoint,
        inTan,
        false,
        bridge.underStrandId === bridge.overStrandId ? overStepIndex : undefined,
      );
      if (overStepIndex < 0 || underStepIndex < 0) {
        throw new Error(`Unable to resolve crossing junction for edge "${bridge.edgeId}"`);
      }
    }

    const bridgePts = flattenBezierSegments(
      [bridge.inSegment, bridge.outSegment],
      chordTolerance,
      false,
    );
    const bridgePath64 = toPath64(bridgePts, scale, false);
    const cutoutTree = offsetPaths64(
      bridgePath64.length >= 2 ? [bridgePath64] : [],
      cutoutHalfWidth64,
      joinType,
      EndType.Butt,
      miterLimit,
    );
    const cutoutMask64: Paths64 = [];
    collectTreePaths64(cutoutTree, cutoutMask64);

    resolved.push({
      bridge,
      overStrandId: bridge.overStrandId,
      overStepIndex,
      underStrandId: bridge.underStrandId,
      underStepIndex,
      cutoutMask64,
    });
  }

  return resolved;
}

function recoverInBridgeSplitT(segIn: CubicBezier, inBridge: CubicBezier): number | null {
  const handle = sub(segIn.p3, segIn.p2);
  const d2 = lenSq(handle);
  if (d2 > 1e-12) {
    const t = dot(sub(inBridge.p2, segIn.p2), handle) / d2;
    if (t > 1e-4 && t < 1 - 1e-4) {
      return t;
    }
  }
  const chord = sub(segIn.p3, segIn.p0);
  const c2 = lenSq(chord);
  if (c2 > 1e-12) {
    const t = dot(sub(inBridge.p0, segIn.p0), chord) / c2;
    if (t > 1e-4 && t < 1 - 1e-4) {
      return t;
    }
  }
  return null;
}

function recoverOutBridgeSplitT(segOut: CubicBezier, outBridge: CubicBezier): number | null {
  const handle = sub(segOut.p1, segOut.p0);
  const d2 = lenSq(handle);
  if (d2 > 1e-12) {
    const t = dot(sub(outBridge.p1, segOut.p0), handle) / d2;
    if (t > 1e-4 && t < 1 - 1e-4) {
      return t;
    }
  }
  const chord = sub(segOut.p3, segOut.p0);
  const c2 = lenSq(chord);
  if (c2 > 1e-12) {
    const t = dot(sub(outBridge.p3, segOut.p0), chord) / c2;
    if (t > 1e-4 && t < 1 - 1e-4) {
      return t;
    }
  }
  return null;
}

function expandSingleSegmentWithOverBridges(
  strandId: string,
  idx: number,
  seg: CubicBezier,
  segCount: number,
  overCrossingsByStep: ReadonlyMap<number, ResolvedCrossingBridge>,
): CubicBezier[] {
  const out: CubicBezier[] = [];
  let current = seg;
  const overAsOut = overCrossingsByStep.get((idx - 1 + segCount) % segCount);
  const overAsIn = overCrossingsByStep.get(idx);

  if (overAsOut && overAsOut.overStrandId === strandId) {
    const tOut = recoverOutBridgeSplitT(current, overAsOut.bridge.outSegment);
    if (tOut !== null) {
      out.push(overAsOut.bridge.outSegment);
      current = splitCubicBezier(current, tOut).right;
    }
  }

  if (overAsIn && overAsIn.overStrandId === strandId) {
    const tIn = recoverInBridgeSplitT(current, overAsIn.bridge.inSegment);
    if (tIn !== null) {
      out.push(splitCubicBezier(current, tIn).left);
      out.push(overAsIn.bridge.inSegment);
      return out;
    }
  }

  out.push(current);
  return out;
}

function expandSegmentsWithOverBridges(
  strandId: string,
  segIndices: readonly number[],
  segments: readonly CubicBezier[],
  overCrossingsByStep: ReadonlyMap<number, ResolvedCrossingBridge>,
): CubicBezier[] {
  const n = segments.length;
  const out: CubicBezier[] = [];
  for (const idx of segIndices) {
    out.push(
      ...expandSingleSegmentWithOverBridges(
        strandId,
        idx,
        segments[idx]!,
        n,
        overCrossingsByStep,
      ),
    );
  }
  return out;
}

function isOverSegmentForCrossing(
  strandId: string,
  segIndex: number,
  segCount: number,
  crossing: ResolvedCrossingBridge,
): boolean {
  if (crossing.overStrandId !== strandId) {
    return false;
  }
  const overIn = crossing.overStepIndex;
  const overOut = (crossing.overStepIndex + 1) % segCount;
  return segIndex === overIn || segIndex === overOut;
}

/**
 * Flatten a single segment (with optional over-bridge splits), ensuring at least 3 chords
 * when `ensureInteriorChords` is true so an interior shared chord can separate two sub-spans.
 */
function flattenSegmentWithBounds(
  segPieces: readonly CubicBezier[],
  chordTolerance: number,
  ensureInteriorChords: boolean,
): Vec2[] {
  let pieces = segPieces;
  if (ensureInteriorChords && pieces.length === 1) {
    const s = pieces[0]!;
    const q1 = splitCubicBezier(s, 0.5);
    const l = splitCubicBezier(q1.left, 0.5);
    const r = splitCubicBezier(q1.right, 0.5);
    pieces = [l.left, l.right, r.left, r.right];
  }
  const pts = flattenBezierSegments(pieces, chordTolerance, false);
  if (ensureInteriorChords && pts.length < 4 && pieces.length >= 1) {
    const dense: Vec2[] = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      dense.push({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 }, b);
    }
    return dense;
  }
  return pts;
}

function offsetAndSubtractMask(
  pts: readonly Vec2[],
  halfWidth64: number,
  scale: number,
  joinType: ReturnType<typeof toJoinType>,
  miterLimit: number,
  clipMasks: readonly Paths64[number][],
): Paths64 {
  const path64 = toPath64(pts, scale, false);
  if (path64.length < 2) {
    return [];
  }
  const tree = offsetPaths64([path64], halfWidth64, joinType, EndType.Butt, miterLimit);
  const rawPaths: Paths64 = [];
  collectTreePaths64(tree, rawPaths);
  if (rawPaths.length === 0 || clipMasks.length === 0) {
    return rawPaths;
  }
  const diffTree = booleanPaths64(
    ClipType.Difference,
    rawPaths,
    [...clipMasks],
    FillRule.NonZero,
  );
  const out: Paths64 = [];
  collectTreePaths64(diffTree, out);
  return out;
}

function buildStrandSolidPaths64(
  strand: StrandCurve,
  underCrossings: readonly ResolvedCrossingBridge[],
  overCrossingsByStep: ReadonlyMap<number, ResolvedCrossingBridge>,
  chordTolerance: number,
  halfWidth64: number,
  ribbonWidth: number,
  crossingGap: number,
  scale: number,
  joinType: ReturnType<typeof toJoinType>,
  miterLimit: number,
): Paths64 {
  const n = strand.segments.length;
  if (n === 0) {
    return [];
  }

  if (underCrossings.length === 0) {
    const allIndices = Array.from({ length: n }, (_, idx) => idx);
    const expandedSegs = expandSegmentsWithOverBridges(
      strand.strandId,
      allIndices,
      strand.segments,
      overCrossingsByStep,
    );
    const pts = flattenBezierSegments(expandedSegs, chordTolerance, true);
    const path64 = toPath64(pts, scale, true);
    const tree = offsetPaths64(
      path64.length >= 2 ? [path64] : [],
      halfWidth64,
      joinType,
      EndType.Joined,
      miterLimit,
    );
    const out: Paths64 = [];
    collectTreePaths64(tree, out);
    return out;
  }

  const crossingAtJunction = new Map<number, ResolvedCrossingBridge>();
  const junctions: number[] = [];
  for (const c of underCrossings) {
    const junctionIdx = (c.underStepIndex + 1) % n;
    if (!crossingAtJunction.has(junctionIdx)) {
      crossingAtJunction.set(junctionIdx, c);
      junctions.push(junctionIdx);
    }
  }
  junctions.sort((a, b) => a - b);

  const cutoutReach = ribbonWidth + 2 * crossingGap;
  const accumulatedPaths64: Paths64 = [];
  const uCount = junctions.length;

  for (let r = 0; r < uCount; r++) {
    const startJunction = junctions[r]!;
    const endJunction = junctions[(r + 1) % uCount]!;
    const cStart = crossingAtJunction.get(startJunction)!;
    const cEnd = crossingAtJunction.get(endJunction)!;

    const spanSegIndices: number[] = [];
    let cursor = startJunction;
    do {
      spanSegIndices.push(cursor);
      cursor = (cursor + 1) % n;
    } while (cursor !== endJunction && spanSegIndices.length < n);

    const m = spanSegIndices.length;

    // 1-segment span: starts at cStart (under) and ends at cEnd (under), no over-pass inside.
    if (m === 1) {
      const segs = expandSegmentsWithOverBridges(
        strand.strandId,
        spanSegIndices,
        strand.segments,
        overCrossingsByStep,
      );
      const pts = flattenBezierSegments(segs, chordTolerance, false);
      accumulatedPaths64.push(
        ...offsetAndSubtractMask(pts, halfWidth64, scale, joinType, miterLimit, [
          ...cStart.cutoutMask64,
          ...cEnd.cutoutMask64,
        ]),
      );
      continue;
    }

    // Flatten each segment of the span while tracking exact segment vertex ranges.
    const firstIdx = spanSegIndices[0]!;
    const lastIdx = spanSegIndices[m - 1]!;
    const firstSegLen = approxCubicBezierLength(strand.segments[firstIdx]!);
    const lastSegLen = approxCubicBezierLength(strand.segments[lastIdx]!);

    // Choose which segment holds the start/end split so under-pass cutouts never touch an over-pass.
    let startSplitSpanPos = 0;
    if (
      m >= 4 &&
      firstSegLen < cutoutReach * 1.5 &&
      !overCrossingsByStep.has(firstIdx) &&
      !isOverSegmentForCrossing(strand.strandId, spanSegIndices[1]!, n, cStart)
    ) {
      startSplitSpanPos = 1;
    }

    let endSplitSpanPos = m - 1;
    if (
      m >= 4 &&
      lastSegLen < cutoutReach * 1.5 &&
      endSplitSpanPos - 1 > startSplitSpanPos &&
      !overCrossingsByStep.has((lastIdx - 1 + n) % n) &&
      !isOverSegmentForCrossing(strand.strandId, spanSegIndices[m - 2]!, n, cEnd)
    ) {
      endSplitSpanPos = m - 2;
    }

    const spanPts: Vec2[] = [];
    const segStartVertex: number[] = new Array(m);
    const segEndVertex: number[] = new Array(m);

    for (let pos = 0; pos < m; pos++) {
      const segIdx = spanSegIndices[pos]!;
      const pieces = expandSingleSegmentWithOverBridges(
        strand.strandId,
        segIdx,
        strand.segments[segIdx]!,
        n,
        overCrossingsByStep,
      );
      const needInterior = pos === startSplitSpanPos || pos === endSplitSpanPos;
      const segPts = flattenSegmentWithBounds(pieces, chordTolerance, needInterior);
      if (pos === 0) {
        segStartVertex[pos] = 0;
        spanPts.push(...segPts);
      } else {
        segStartVertex[pos] = spanPts.length - 1;
        spanPts.push(...segPts.slice(1));
      }
      segEndVertex[pos] = spanPts.length - 1;
    }

    const sBegin = segStartVertex[startSplitSpanPos]!;
    const sEnd = segEndVertex[startSplitSpanPos]!;
    const startEndsAtOver = overCrossingsByStep.has(spanSegIndices[startSplitSpanPos]!);
    const startFrac = startEndsAtOver ? 0.35 : 0.75;
    const kStart = Math.max(
      sBegin + 1,
      Math.min(sEnd - 2, sBegin + Math.floor((sEnd - sBegin) * startFrac)),
    );

    const eBegin = segStartVertex[endSplitSpanPos]!;
    const eEnd = segEndVertex[endSplitSpanPos]!;
    const endStartsAtOver = overCrossingsByStep.has(
      (spanSegIndices[endSplitSpanPos]! - 1 + n) % n,
    );
    const endFrac = endStartsAtOver ? 0.65 : 0.25;
    const kEnd = Math.max(
      Math.max(kStart + 1, eBegin + 1),
      Math.min(eEnd - 2, eBegin + Math.floor((eEnd - eBegin) * endFrac)),
    );

    // Three overlapping sub-polylines sharing 1 chord at kStart and kEnd for a seamless union.
    const startPts = spanPts.slice(0, kStart + 2);
    const midPts = spanPts.slice(kStart, kEnd + 2);
    const endPts = spanPts.slice(kEnd);

    accumulatedPaths64.push(
      ...offsetAndSubtractMask(
        startPts,
        halfWidth64,
        scale,
        joinType,
        miterLimit,
        cStart.cutoutMask64,
      ),
      ...offsetAndSubtractMask(midPts, halfWidth64, scale, joinType, miterLimit, []),
      ...offsetAndSubtractMask(
        endPts,
        halfWidth64,
        scale,
        joinType,
        miterLimit,
        cEnd.cutoutMask64,
      ),
    );
  }

  return accumulatedPaths64;
}

function buildOutlinedLayers(
  outerPolygons: readonly FabricationPolygon[],
  outlineWidth: number,
  ribbonWidth: number,
  scale: number,
  joinType: ReturnType<typeof toJoinType>,
  miterLimit: number,
): {
  readonly layers: readonly FabricationContourLayer[];
  readonly hairlineLoops: readonly (readonly Vec2[])[];
} {
  const innerWidth = ribbonWidth - 2 * outlineWidth;
  if (innerWidth <= 1e-6 || outerPolygons.length === 0) {
    return {
      layers: [{ role: "outline", polygons: outerPolygons }],
      hairlineLoops: collectHairlineLoops(outerPolygons),
    };
  }

  const outerPaths64 = polygonsToPaths64(outerPolygons, scale);
  const innerTree = offsetPaths64(
    outerPaths64,
    -outlineWidth * scale,
    joinType,
    EndType.Polygon,
    miterLimit,
  );
  const innerPolygons = polyTreeToFabricationPolygons(innerTree, scale);
  if (innerPolygons.length === 0) {
    return {
      layers: [{ role: "outline", polygons: outerPolygons }],
      hairlineLoops: collectHairlineLoops(outerPolygons),
    };
  }

  const innerPaths64 = polygonsToPaths64(innerPolygons, scale);
  const borderTree = booleanPaths64(
    ClipType.Difference,
    outerPaths64,
    innerPaths64,
    FillRule.NonZero,
  );
  const borderPolygons = polyTreeToFabricationPolygons(borderTree, scale);
  return {
    layers: [
      { role: "outline", polygons: borderPolygons },
      { role: "fill", polygons: innerPolygons },
    ],
    hairlineLoops: [
      ...collectHairlineLoops(outerPolygons),
      ...collectHairlineLoops(innerPolygons),
    ],
  };
}

/**
 * Build zero-overlap closed fabrication contour polygons and deduplicated hairline loops
 * for a knot geometry.
 */
export function buildKnotFabricationOutlines(
  geometry: KnotGeometry,
  options?: FabricationOptions,
): KnotFabricationResult {
  const params = resolveRibbonParams(geometry.params);
  const resolvedOptions = resolveFabricationOptions(options);
  const nonEmptyStrands = geometry.strands.filter((s) => s.segments.length > 0);
  if (nonEmptyStrands.length === 0) {
    return {
      options: resolvedOptions,
      strands: [],
      bounds: null,
    };
  }

  const scale = computeSafeScale(computeGeometryMaxCoord(geometry));
  const joinType = toJoinType(resolvedOptions.cornerJoin);
  const halfWidth64 = params.ribbonWidth * 0.5 * scale;

  const resolvedCrossings = resolveCrossingBridges(
    geometry,
    options?.topology,
    resolvedOptions.chordTolerance,
    scale,
    joinType,
    resolvedOptions.miterLimit,
  );

  const underCrossingsByStrand = new Map<string, ResolvedCrossingBridge[]>();
  const overCrossingsByStrandStep = new Map<string, Map<number, ResolvedCrossingBridge>>();
  for (const rc of resolvedCrossings) {
    let underList = underCrossingsByStrand.get(rc.underStrandId);
    if (!underList) {
      underList = [];
      underCrossingsByStrand.set(rc.underStrandId, underList);
    }
    underList.push(rc);

    let overMap = overCrossingsByStrandStep.get(rc.overStrandId);
    if (!overMap) {
      overMap = new Map();
      overCrossingsByStrandStep.set(rc.overStrandId, overMap);
    }
    overMap.set(rc.overStepIndex, rc);
  }

  const strandResults: StrandFabricationResult[] = [];
  const allPolygons: (readonly FabricationPolygon[])[] = [];
  const allOuterPolygons: FabricationPolygon[] = [];
  const allRailsPolygons: FabricationPolygon[] = [];

  for (let strandIndex = 0; strandIndex < geometry.strands.length; strandIndex++) {
    const strand = geometry.strands[strandIndex]!;
    if (strand.segments.length === 0) {
      continue;
    }

    const underCrossings = underCrossingsByStrand.get(strand.strandId) ?? [];
    const overCrossingsByStep = overCrossingsByStrandStep.get(strand.strandId) ?? new Map();
    const rawPaths64 = buildStrandSolidPaths64(
      strand,
      underCrossings,
      overCrossingsByStep,
      resolvedOptions.chordTolerance,
      halfWidth64,
      params.ribbonWidth,
      params.crossingGap,
      scale,
      joinType,
      resolvedOptions.miterLimit,
    );
    const unionTree = booleanPaths64(ClipType.Union, rawPaths64, null, FillRule.NonZero);
    const outerPolygons = polyTreeToFabricationPolygons(unionTree, scale);

    if (resolvedOptions.ribbonStroke.ribbonStyle === "double") {
      const slitHalfWidth64 =
        params.ribbonWidth * resolvedOptions.ribbonStroke.doubleGapRatio * 0.5 * scale;
      const slitRawPaths64 = buildStrandSolidPaths64(
        strand,
        underCrossings,
        overCrossingsByStep,
        resolvedOptions.chordTolerance,
        slitHalfWidth64,
        params.ribbonWidth,
        params.crossingGap,
        scale,
        joinType,
        resolvedOptions.miterLimit,
      );
      const slitTree = booleanPaths64(ClipType.Union, slitRawPaths64, null, FillRule.NonZero);
      const slitPolygons = polyTreeToFabricationPolygons(slitTree, scale);
      const outerPaths64 = polygonsToPaths64(outerPolygons, scale);
      const slitPaths64 = polygonsToPaths64(slitPolygons, scale);
      const railsTree = booleanPaths64(
        ClipType.Difference,
        outerPaths64,
        slitPaths64,
        FillRule.NonZero,
      );
      const railsPolygons = polyTreeToFabricationPolygons(railsTree, scale);

      if (resolvedOptions.mergeSilhouette) {
        allRailsPolygons.push(...railsPolygons);
      } else {
        allPolygons.push(railsPolygons);
        strandResults.push({
          strandId: strand.strandId,
          strandIndex,
          layers: [{ role: "rails", polygons: railsPolygons }],
          hairlineLoops: collectHairlineLoops(railsPolygons),
        });
      }
      continue;
    }

    if (resolvedOptions.mergeSilhouette) {
      allOuterPolygons.push(...outerPolygons);
      continue;
    }

    if (resolvedOptions.ribbonStroke.ribbonStyle === "outlined") {
      const outlined = buildOutlinedLayers(
        outerPolygons,
        resolvedOptions.ribbonStroke.outlineWidth,
        params.ribbonWidth,
        scale,
        joinType,
        resolvedOptions.miterLimit,
      );
      allPolygons.push(outerPolygons);
      strandResults.push({
        strandId: strand.strandId,
        strandIndex,
        layers: outlined.layers,
        hairlineLoops: outlined.hairlineLoops,
      });
      continue;
    }

    allPolygons.push(outerPolygons);
    const layers: FabricationContourLayer[] = [{ role: "solid", polygons: outerPolygons }];
    strandResults.push({
      strandId: strand.strandId,
      strandIndex,
      layers,
      hairlineLoops: collectHairlineLoops(outerPolygons),
    });
  }

  if (resolvedOptions.mergeSilhouette) {
    if (resolvedOptions.ribbonStroke.ribbonStyle === "double") {
      const mergedRails = unionPolygons(allRailsPolygons, scale);
      if (mergedRails.length > 0) {
        strandResults.push({
          strandId: "silhouette",
          strandIndex: 0,
          layers: [{ role: "rails", polygons: mergedRails }],
          hairlineLoops: collectHairlineLoops(mergedRails),
        });
        allPolygons.push(mergedRails);
      }
    } else {
      const mergedOuter = unionPolygons(allOuterPolygons, scale);
      if (mergedOuter.length > 0) {
        if (resolvedOptions.ribbonStroke.ribbonStyle === "outlined") {
          const outlined = buildOutlinedLayers(
            mergedOuter,
            resolvedOptions.ribbonStroke.outlineWidth,
            params.ribbonWidth,
            scale,
            joinType,
            resolvedOptions.miterLimit,
          );
          strandResults.push({
            strandId: "silhouette",
            strandIndex: 0,
            layers: outlined.layers,
            hairlineLoops: outlined.hairlineLoops,
          });
        } else {
          strandResults.push({
            strandId: "silhouette",
            strandIndex: 0,
            layers: [{ role: "solid", polygons: mergedOuter }],
            hairlineLoops: collectHairlineLoops(mergedOuter),
          });
        }
        allPolygons.push(mergedOuter);
      }
    }
  }

  return {
    options: resolvedOptions,
    strands: strandResults,
    bounds: computePolygonsBounds(allPolygons),
  };
}

/**
 * Union all strand ribbons of `geometry` (ignoring crossing gaps) and optionally expand outward
 * by `margin` for downstream 3D silhouette baseplate extrusion.
 */
export function buildKnotSilhouettePolygons(
  geometry: KnotGeometry,
  margin: number = 0,
  options?: FabricationSilhouetteOptions,
): FabricationPolygon[] {
  if (typeof margin !== "number" || !Number.isFinite(margin) || margin < 0) {
    throw new Error(`margin must be a finite number >= 0, received ${String(margin)}`);
  }

  const params = resolveRibbonParams(geometry.params);
  const resolvedOptions = resolveFabricationOptions(options);
  const nonEmptyStrands = geometry.strands.filter((s) => s.segments.length > 0);
  if (nonEmptyStrands.length === 0) {
    return [];
  }

  const scale = computeSafeScale(computeGeometryMaxCoord(geometry) + margin);
  const joinType = toJoinType(resolvedOptions.cornerJoin);
  const strandPaths64: Paths64 = [];

  for (const strand of nonEmptyStrands) {
    const pts = flattenStrandCurve(strand, resolvedOptions.chordTolerance);
    const path64 = toPath64(pts, scale, true);
    if (path64.length >= 2) {
      strandPaths64.push(path64);
    }
  }

  if (strandPaths64.length === 0) {
    return [];
  }

  const baseTree = offsetPaths64(
    strandPaths64,
    params.ribbonWidth * 0.5 * scale,
    joinType,
    EndType.Joined,
    resolvedOptions.miterLimit,
  );
  if (margin === 0) {
    return polyTreeToFabricationPolygons(baseTree, scale);
  }

  const basePaths64: Paths64 = [];
  collectTreePaths64(baseTree, basePaths64);
  if (basePaths64.length === 0) {
    return [];
  }

  const expandedTree = offsetPaths64(
    basePaths64,
    margin * scale,
    joinType,
    EndType.Polygon,
    resolvedOptions.miterLimit,
  );
  return polyTreeToFabricationPolygons(expandedTree, scale);
}
