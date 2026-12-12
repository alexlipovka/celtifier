import { ClipType, EndType, FillRule } from "clipper2-ts";
import type { Paths64 } from "clipper2-ts";
import { resolveRibbonParams } from "../curves/index.ts";
import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  approxCubicBezierLength,
  dist,
  dot,
  lenSq,
  lerp,
  pointToSegmentDistance,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { buildInterlacedRailGeometry, resolveBridgeSegmentIndices } from "../ribbon/index.ts";
import type {
  CrossingBridge,
  InterlacedKnotGeometry,
  InterlacedRailCurve,
  KnotGeometry,
  RailMetrics,
} from "../ribbon/index.ts";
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

interface RibbonOffsetContext {
  readonly scale: number;
  readonly joinType: ReturnType<typeof toJoinType>;
  readonly miterLimit: number;
  readonly chordTolerance: number;
  readonly halfWidth64: number;
  readonly ribbonWidth: number;
  readonly crossingGap: number;
}

interface ResolvedCrossingBridge {
  readonly bridge: CrossingBridge;
  readonly overStrandId: string;
  readonly overSegmentIndex: number;
  readonly underStrandId: string;
  readonly underSegmentIndex: number;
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

function resolveCrossingBridges(
  geometry: KnotGeometry,
  topology: KnotTopology | undefined,
  offsetCtx: RibbonOffsetContext,
): ResolvedCrossingBridge[] {
  const cutoutHalfWidth64 = (offsetCtx.ribbonWidth * 0.5 + offsetCtx.crossingGap) * offsetCtx.scale;

  const resolved: ResolvedCrossingBridge[] = [];
  for (const entry of resolveBridgeSegmentIndices(geometry, topology)) {
    const { bridge, overStrand, underStrand, overSegmentIndex, underSegmentIndex } = entry;
    if (!overStrand || !underStrand) {
      throw new Error(`Missing strand curve for crossing "${bridge.edgeId}"`);
    }
    if (overSegmentIndex < 0 || underSegmentIndex < 0) {
      throw new Error(`Unable to resolve crossing junction for edge "${bridge.edgeId}"`);
    }

    const bridgePts = flattenBezierSegments(
      [bridge.inSegment, bridge.outSegment],
      offsetCtx.chordTolerance,
      false,
    );
    const bridgePath64 = toPath64(bridgePts, offsetCtx.scale, false);
    const cutoutTree = offsetPaths64(
      bridgePath64.length >= 2 ? [bridgePath64] : [],
      cutoutHalfWidth64,
      offsetCtx.joinType,
      EndType.Butt,
      offsetCtx.miterLimit,
    );
    const cutoutMask64: Paths64 = [];
    collectTreePaths64(cutoutTree, cutoutMask64);

    resolved.push({
      bridge,
      overStrandId: bridge.overStrandId,
      overSegmentIndex,
      underStrandId: bridge.underStrandId,
      underSegmentIndex,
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
  const overIn = crossing.overSegmentIndex;
  const overOut = (crossing.overSegmentIndex + 1) % segCount;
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
  offsetCtx: RibbonOffsetContext,
  clipMasks: readonly Paths64[number][],
): Paths64 {
  const path64 = toPath64(pts, offsetCtx.scale, false);
  if (path64.length < 2) {
    return [];
  }
  const tree = offsetPaths64(
    [path64],
    offsetCtx.halfWidth64,
    offsetCtx.joinType,
    EndType.Butt,
    offsetCtx.miterLimit,
  );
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
  offsetCtx: RibbonOffsetContext,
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
    const pts = flattenBezierSegments(expandedSegs, offsetCtx.chordTolerance, true);
    const path64 = toPath64(pts, offsetCtx.scale, true);
    const tree = offsetPaths64(
      path64.length >= 2 ? [path64] : [],
      offsetCtx.halfWidth64,
      offsetCtx.joinType,
      EndType.Joined,
      offsetCtx.miterLimit,
    );
    const out: Paths64 = [];
    collectTreePaths64(tree, out);
    return out;
  }

  const crossingAtJunction = new Map<number, ResolvedCrossingBridge>();
  const junctions: number[] = [];
  for (const c of underCrossings) {
    const junctionIdx = (c.underSegmentIndex + 1) % n;
    if (!crossingAtJunction.has(junctionIdx)) {
      crossingAtJunction.set(junctionIdx, c);
      junctions.push(junctionIdx);
    }
  }
  junctions.sort((a, b) => a - b);

  const cutoutReach = offsetCtx.ribbonWidth + 2 * offsetCtx.crossingGap;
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
      const pts = flattenBezierSegments(segs, offsetCtx.chordTolerance, false);
      accumulatedPaths64.push(
        ...offsetAndSubtractMask(pts, offsetCtx, [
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
      const segPts = flattenSegmentWithBounds(pieces, offsetCtx.chordTolerance, needInterior);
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
      ...offsetAndSubtractMask(startPts, offsetCtx, cStart.cutoutMask64),
      ...offsetAndSubtractMask(midPts, offsetCtx, []),
      ...offsetAndSubtractMask(endPts, offsetCtx, cEnd.cutoutMask64),
    );
  }

  return accumulatedPaths64;
}

function buildOutlinedLayers(
  outerPolygons: readonly FabricationPolygon[],
  outlineWidth: number,
  offsetCtx: RibbonOffsetContext,
): {
  readonly layers: readonly FabricationContourLayer[];
  readonly hairlineLoops: readonly (readonly Vec2[])[];
} {
  const innerWidth = offsetCtx.ribbonWidth - 2 * outlineWidth;
  if (innerWidth <= 1e-6 || outerPolygons.length === 0) {
    return {
      layers: [{ role: "outline", polygons: outerPolygons }],
      hairlineLoops: collectHairlineLoops(outerPolygons),
    };
  }

  const outerPaths64 = polygonsToPaths64(outerPolygons, offsetCtx.scale);
  const innerTree = offsetPaths64(
    outerPaths64,
    -outlineWidth * offsetCtx.scale,
    offsetCtx.joinType,
    EndType.Polygon,
    offsetCtx.miterLimit,
  );
  const innerPolygons = polyTreeToFabricationPolygons(innerTree, offsetCtx.scale);
  if (innerPolygons.length === 0) {
    return {
      layers: [{ role: "outline", polygons: outerPolygons }],
      hairlineLoops: collectHairlineLoops(outerPolygons),
    };
  }

  const innerPaths64 = polygonsToPaths64(innerPolygons, offsetCtx.scale);
  const borderTree = booleanPaths64(
    ClipType.Difference,
    outerPaths64,
    innerPaths64,
    FillRule.NonZero,
  );
  const borderPolygons = polyTreeToFabricationPolygons(borderTree, offsetCtx.scale);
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

/** Longest cut along a rail, in multiples of the rail-to-rail clearance. */
const MAX_CUT_REACH = 8;

function wrapMod(value: number, modulus: number): number {
  if (modulus <= 0) {
    return 0;
  }
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
}

function findArcSegmentIndex(arcLengths: readonly number[], s: number): number {
  let lo = 0;
  let hi = arcLengths.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arcLengths[mid]! <= s) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function railPointAt(rail: InterlacedRailCurve, loopLen: number, s: number): Vec2 {
  const wrapped = wrapMod(s, loopLen);
  const i = findArcSegmentIndex(rail.arcLengths, wrapped);
  const a = rail.points[i]!;
  const b = rail.points[(i + 1) % rail.points.length]!;
  const segLen = dist(a, b);
  return segLen > 1e-12 ? lerp(a, b, Math.min(1, (wrapped - rail.arcLengths[i]!) / segLen)) : a;
}

function distanceToPolyline(pt: Vec2, polyline: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    best = Math.min(best, pointToSegmentDistance(pt, polyline[i]!, polyline[i + 1]!));
  }
  return best;
}

function sampleRailArcRange(
  rail: InterlacedRailCurve,
  loopLen: number,
  startS: number,
  endS: number,
): Vec2[] {
  const span = Math.min(endS - startS, loopLen * 0.999999);
  if (span <= 1e-12) {
    return [];
  }
  const m = rail.points.length;
  const s0 = wrapMod(startS, loopLen);
  const firstIdx = findArcSegmentIndex(rail.arcLengths, s0);
  const out: Vec2[] = [railPointAt(rail, loopLen, s0)];
  for (let k = 1; k <= m; k++) {
    const idx = (firstIdx + k) % m;
    const ahead = rail.arcLengths[idx]! + (firstIdx + k >= m ? loopLen : 0) - s0;
    if (ahead >= span) {
      break;
    }
    out.push(rail.points[idx]!);
  }
  out.push(railPointAt(rail, loopLen, s0 + span));
  return out;
}

function railLoopLength(rail: InterlacedRailCurve): number {
  const last = rail.points.length - 1;
  return last < 1 ? 0 : rail.arcLengths[last]! + dist(rail.points[last]!, rail.points[0]!);
}

/**
 * Arc distance from `fromS`, up to `maxReach`, at which the rail is `clearance` away from `other`.
 * Measured along the curve, because rails that bend together stay close longer than straight ones.
 */
function measureClearReach(
  rail: InterlacedRailCurve,
  fromS: number,
  direction: 1 | -1,
  maxReach: number,
  other: readonly Vec2[],
  clearance: number,
): number {
  const loopLen = railLoopLength(rail);
  const step = clearance / 16;
  for (let reach = step; reach < maxReach; reach += step) {
    const pt = railPointAt(rail, loopLen, fromS + direction * reach);
    if (distanceToPolyline(pt, other) >= clearance) {
      return reach;
    }
  }
  return maxReach;
}

interface RailCutout {
  readonly overStrandId: string;
  readonly overCenterline: readonly Vec2[];
  readonly mask64: Paths64;
}

/** Build the cutout each over rail leaves in the rail passing under it, indexed by bridge. */
function buildRailCutouts(
  interlaced: InterlacedKnotGeometry,
  railCtx: RibbonOffsetContext,
): RailCutout[] {
  const { railHalfWidth, effectiveGap } = interlaced.metrics;
  const cutoutHalfWidth64 = (railHalfWidth + effectiveGap) * railCtx.scale;
  const cutouts: RailCutout[] = new Array<RailCutout>(interlaced.bridges.length);

  const clearance = 2 * railHalfWidth + effectiveGap;
  const maxReach = MAX_CUT_REACH * clearance;

  const underCenterlines = new Map<number, readonly Vec2[]>();
  for (const rail of interlaced.rails) {
    for (const { otherBridgeIndex, arcLen } of rail.subCrossings) {
      if (otherBridgeIndex !== undefined) {
        underCenterlines.set(
          otherBridgeIndex,
          sampleRailArcRange(rail, railLoopLength(rail), arcLen - maxReach, arcLen + maxReach),
        );
      }
    }
  }

  for (const rail of interlaced.rails) {
    const loopLen = railLoopLength(rail);
    const reachLimit = Math.min(maxReach, 0.45 * loopLen);
    for (const { bridgeIndex, arcLen } of rail.subCrossings) {
      if (bridgeIndex === undefined) {
        continue;
      }
      const under = underCenterlines.get(bridgeIndex)!;
      const overCenterline = sampleRailArcRange(
        rail,
        loopLen,
        arcLen - measureClearReach(rail, arcLen, -1, reachLimit, under, clearance),
        arcLen + measureClearReach(rail, arcLen, 1, reachLimit, under, clearance),
      );
      const mask64: Paths64 = [];
      const path64 = toPath64(overCenterline, railCtx.scale, false);
      if (path64.length >= 2) {
        collectTreePaths64(
          offsetPaths64(
            [path64],
            cutoutHalfWidth64,
            railCtx.joinType,
            EndType.Butt,
            railCtx.miterLimit,
          ),
          mask64,
        );
      }
      cutouts[bridgeIndex] = { overStrandId: rail.strandId, overCenterline, mask64 };
    }
  }
  return cutouts;
}

function buildClosedRailPaths64(
  rail: InterlacedRailCurve,
  railCtx: RibbonOffsetContext,
): Paths64 {
  const path64 = toPath64(rail.points, railCtx.scale, true);
  if (path64.length < 2) {
    return [];
  }
  const tree = offsetPaths64(
    [path64],
    railCtx.halfWidth64,
    railCtx.joinType,
    EndType.Joined,
    railCtx.miterLimit,
  );
  const out: Paths64 = [];
  collectTreePaths64(tree, out);
  return out;
}

function buildInterlacedRailPaths64(
  rail: InterlacedRailCurve,
  cutouts: readonly RailCutout[],
  metrics: RailMetrics,
  railCtx: RibbonOffsetContext,
  mergeSilhouette: boolean,
): Paths64 {
  const loopLen = railLoopLength(rail);
  if (loopLen <= 1e-12) {
    return [];
  }

  const subs = rail.subCrossings;
  const underIndices = subs.flatMap((sub, i) => (sub.parity === "under" ? [i] : []));
  if (underIndices.length === 0) {
    return buildClosedRailPaths64(rail, railCtx);
  }

  // A zero gap inside one merged outline has nothing to cut, and cutting would only leave
  // coincident edges for the union to turn into pinholes.
  const maskFor = (cutout: RailCutout): Paths64 =>
    metrics.effectiveGap === 0 && (mergeSilhouette || cutout.overStrandId === rail.strandId)
      ? []
      : cutout.mask64;

  const clearance = 2 * metrics.railHalfWidth + metrics.effectiveGap;
  const out: Paths64 = [];
  for (let r = 0; r < underIndices.length; r++) {
    const startIdx = underIndices[r]!;
    const endIdx = underIndices[(r + 1) % underIndices.length]!;
    const startCutout = cutouts[subs[startIdx]!.otherBridgeIndex!]!;
    const endCutout = cutouts[subs[endIdx]!.otherBridgeIndex!]!;
    const overSub = subs[(startIdx + 1) % subs.length]!;

    const sStart = subs[startIdx]!.arcLen;
    const span = wrapMod(subs[endIdx]!.arcLen - sStart, loopLen) || loopLen;
    const sEnd = sStart + span;

    if (overSub.parity !== "over") {
      const spanPts = sampleRailArcRange(rail, loopLen, sStart, sEnd);
      out.push(
        ...offsetAndSubtractMask(spanPts, railCtx, [...maskFor(startCutout), ...maskFor(endCutout)]),
      );
      continue;
    }

    // Each end is cut only by its own over rail, so a loop returning to the same crossing is
    // never cut where it passes over.
    const toOver = wrapMod(overSub.arcLen - sStart, loopLen);
    const fromOver = span - toOver;
    const startReach = measureClearReach(rail, sStart, 1, toOver, startCutout.overCenterline, clearance);
    const endReach = measureClearReach(rail, sEnd, -1, fromOver, endCutout.overCenterline, clearance);
    const overlap = 0.25 * Math.min(metrics.railHalfWidth, toOver, fromOver);
    const cutEnd = sStart + startReach;
    const cutStart = sEnd - endReach;

    const startPts = sampleRailArcRange(rail, loopLen, sStart, cutEnd + overlap);
    const midPts = sampleRailArcRange(rail, loopLen, cutEnd, cutStart);
    const endPts = sampleRailArcRange(rail, loopLen, cutStart - overlap, sEnd);
    out.push(
      ...offsetAndSubtractMask(startPts, railCtx, maskFor(startCutout)),
      ...offsetAndSubtractMask(midPts, railCtx, []),
      ...offsetAndSubtractMask(endPts, railCtx, maskFor(endCutout)),
    );
  }

  return out;
}

function buildInterlacedFabricationOutlines(
  geometry: KnotGeometry,
  resolvedOptions: ReturnType<typeof resolveFabricationOptions>,
  topology: KnotTopology | undefined,
  offsetCtx: RibbonOffsetContext,
): KnotFabricationResult {
  const interlaced = buildInterlacedRailGeometry(geometry, {
    doubleGapRatio: resolvedOptions.ribbonStroke.doubleGapRatio,
    cornerJoin: resolvedOptions.cornerJoin,
    chordTolerance: resolvedOptions.chordTolerance,
    topology,
  });
  const scale = offsetCtx.scale;
  const railCtx: RibbonOffsetContext = {
    ...offsetCtx,
    halfWidth64: interlaced.metrics.railHalfWidth * scale,
  };
  const cutouts = buildRailCutouts(interlaced, railCtx);

  const strandResults: StrandFabricationResult[] = [];
  const allPolygons: (readonly FabricationPolygon[])[] = [];
  const allRailsPolygons: FabricationPolygon[] = [];

  for (let strandIndex = 0; strandIndex < geometry.strands.length; strandIndex++) {
    const strand = geometry.strands[strandIndex]!;
    if (strand.segments.length === 0) {
      continue;
    }
    const railPair = interlaced.railsByStrand.get(strand.strandId);
    const rawPaths64: Paths64 = [];
    if (railPair) {
      for (const rail of railPair) {
        rawPaths64.push(
          ...buildInterlacedRailPaths64(
            rail,
            cutouts,
            interlaced.metrics,
            railCtx,
            resolvedOptions.mergeSilhouette,
          ),
        );
      }
    }
    const unionTree = booleanPaths64(ClipType.Union, rawPaths64, null, FillRule.NonZero);
    const railsPolygons = polyTreeToFabricationPolygons(unionTree, scale);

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
  }

  if (resolvedOptions.mergeSilhouette) {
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
  }

  return {
    options: resolvedOptions,
    strands: strandResults,
    bounds: computePolygonsBounds(allPolygons),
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
  const offsetCtx: RibbonOffsetContext = {
    scale,
    joinType: toJoinType(resolvedOptions.cornerJoin),
    miterLimit: resolvedOptions.miterLimit,
    chordTolerance: resolvedOptions.chordTolerance,
    halfWidth64: params.ribbonWidth * 0.5 * scale,
    ribbonWidth: params.ribbonWidth,
    crossingGap: params.crossingGap,
  };

  if (resolvedOptions.ribbonStroke.ribbonStyle === "interlaced") {
    return buildInterlacedFabricationOutlines(
      geometry,
      resolvedOptions,
      options?.topology,
      offsetCtx,
    );
  }

  const resolvedCrossings = resolveCrossingBridges(geometry, options?.topology, offsetCtx);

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
    overMap.set(rc.overSegmentIndex, rc);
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
      offsetCtx,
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
        { ...offsetCtx, halfWidth64: slitHalfWidth64 },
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
        offsetCtx,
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
            offsetCtx,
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
