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
import {
  bridgeSegments,
  buildEarPatch,
  buildInterlacedRailGeometry,
  hasEar,
  pointAtArcLen,
  resolveBridgeSegmentIndices,
  sampleArcRange,
  stepCount,
  stepSegmentRange,
  wrapArcLen,
} from "../ribbon/index.ts";
import type {
  CrossingBridge,
  InterlacedKnotGeometry,
  InterlacedRailCurve,
  KnotGeometry,
} from "../ribbon/index.ts";
import type { EndCapStyle, RailMetrics } from "../style/index.ts";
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

/** A crossing's cutout can reach almost halfway along the steps beside it, so the part exposed to it runs to the middle of the step. */
const MID_STEP = 0.5;

interface RibbonOffsetContext {
  readonly scale: number;
  readonly joinType: ReturnType<typeof toJoinType>;
  readonly miterLimit: number;
  readonly chordTolerance: number;
  readonly halfWidth64: number;
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly endCap: EndCapStyle;
  /** Extend open ends slightly past `EndType.Butt` (used by `double` slits so they cleanly sever `outer`). */
  readonly extendOpenEnds?: number;
  /** Place span splits by whole strand steps, so that a run cut short by a bend is not treated as a step. */
  readonly splitByStep: boolean;
}

function extendPolylineEnds(pts: readonly Vec2[], extendStart: number, extendEnd: number): Vec2[] {
  if (pts.length < 2 || (extendStart <= 0 && extendEnd <= 0)) {
    return [...pts];
  }
  const out = pts.map((p) => ({ x: p.x, y: p.y }));
  if (extendStart > 0) {
    const a = out[0]!;
    const b = out[1]!;
    const d = dist(a, b);
    if (d > 1e-12) {
      out[0] = { x: a.x + ((a.x - b.x) / d) * extendStart, y: a.y + ((a.y - b.y) / d) * extendStart };
    }
  }
  if (extendEnd > 0) {
    const n = out.length;
    const a = out[n - 2]!;
    const b = out[n - 1]!;
    const d = dist(a, b);
    if (d > 1e-12) {
      out[n - 1] = { x: b.x + ((b.x - a.x) / d) * extendEnd, y: b.y + ((b.y - a.y) / d) * extendEnd };
    }
  }
  return out;
}

function endCapToClipperEndType(endCap: EndCapStyle): EndType {
  return endCap === "round" ? EndType.Round : EndType.Butt;
}

function roundCapDiskPaths64(
  center: Vec2,
  offsetCtx: RibbonOffsetContext,
  clipMasks: readonly Paths64[number][],
): Paths64 {
  const radius = offsetCtx.halfWidth64 / offsetCtx.scale;
  if (radius <= 1e-12) {
    return [];
  }
  const cos = Math.max(-1, 1 - offsetCtx.chordTolerance / Math.max(radius, offsetCtx.chordTolerance));
  const sides = Math.max(16, Math.min(64, Math.ceil((2 * Math.PI) / Math.max(1e-3, Math.acos(cos)))));
  const ring: Vec2[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (2 * Math.PI * i) / sides;
    ring.push({ x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
  }
  const disk = toPath64(ring, offsetCtx.scale, true);
  if (disk.length < 3) {
    return [];
  }
  if (clipMasks.length === 0) {
    return [disk];
  }
  const diffTree = booleanPaths64(ClipType.Difference, [disk], [...clipMasks], FillRule.NonZero);
  const out: Paths64 = [];
  collectTreePaths64(diffTree, out);
  return out;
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
      bridgeSegments(bridge),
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
  closed: boolean,
  overCrossingsBySegment: ReadonlyMap<number, ResolvedCrossingBridge>,
): CubicBezier[] {
  const out: CubicBezier[] = [];
  let current = seg;
  const overAsOut =
    !closed && idx === 0 ? undefined : overCrossingsBySegment.get((idx - 1 + segCount) % segCount);
  const overAsIn = overCrossingsBySegment.get(idx);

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
  closed: boolean,
  overCrossingsBySegment: ReadonlyMap<number, ResolvedCrossingBridge>,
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
        closed,
        overCrossingsBySegment,
      ),
    );
  }
  return out;
}

function isOverSegmentForCrossing(
  strandId: string,
  segIndex: number,
  segCount: number,
  closed: boolean,
  crossing: ResolvedCrossingBridge,
): boolean {
  if (crossing.overStrandId !== strandId) {
    return false;
  }
  const overIn = crossing.overSegmentIndex;
  const overOut = closed ? (crossing.overSegmentIndex + 1) % segCount : crossing.overSegmentIndex + 1;
  return segIndex === overIn || (overOut < segCount && segIndex === overOut);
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

/** `pts` with a vertex at `fraction` of its length, and the index of that vertex. */
function insertVertexAt(pts: readonly Vec2[], fraction: number): { readonly pts: readonly Vec2[]; readonly index: number } {
  const lengths = pts.slice(1).map((p, i) => dist(pts[i]!, p));
  let remaining = fraction * lengths.reduce((total, l) => total + l, 0);
  let chord = 0;
  while (chord < lengths.length - 1 && remaining > lengths[chord]!) {
    remaining -= lengths[chord]!;
    chord++;
  }
  const vertex = lerp(pts[chord]!, pts[chord + 1]!, remaining / lengths[chord]!);
  return { pts: [...pts.slice(0, chord + 1), vertex, ...pts.slice(chord + 1)], index: chord + 1 };
}

/** Indices of `strand`'s segments, grouped by strand step or one by one. */
function groupSegments(strand: StrandCurve, byStep: boolean): number[][] {
  if (!byStep) {
    return strand.segments.map((_, i) => [i]);
  }
  return Array.from({ length: stepCount(strand) }, (_, step) => {
    const [start, end] = stepSegmentRange(strand, step);
    return Array.from({ length: end - start + 1 }, (_, k) => start + k);
  });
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

/** What cat's ears on `segments` add to the ribbon or slit beside them. */
function earPatches64(
  segments: readonly CubicBezier[],
  halfWidth: number,
  offsetCtx: Pick<RibbonOffsetContext, "scale" | "chordTolerance" | "ribbonWidth">,
  clipMasks: Paths64 = [],
): Paths64 {
  const patches = segments
    .filter(hasEar)
    .map((segment) => buildEarPatch(segment, () => offsetCtx.ribbonWidth / 2, () => halfWidth, offsetCtx.chordTolerance))
    .map((patch) => toPath64(patch, offsetCtx.scale, true));
  if (patches.length === 0 || clipMasks.length === 0) {
    return patches;
  }
  const out: Paths64 = [];
  collectTreePaths64(booleanPaths64(ClipType.Difference, patches, clipMasks, FillRule.NonZero), out);
  return out;
}

function buildStrandSolidPaths64(
  strand: StrandCurve,
  underCrossings: readonly ResolvedCrossingBridge[],
  overCrossingsBySegment: ReadonlyMap<number, ResolvedCrossingBridge>,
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
      strand.closed,
      overCrossingsBySegment,
    );
    const rawPts = flattenBezierSegments(expandedSegs, offsetCtx.chordTolerance, strand.closed);
    const ext = !strand.closed ? (offsetCtx.extendOpenEnds ?? 0) : 0;
    const pts = ext > 0 ? extendPolylineEnds(rawPts, ext, ext) : rawPts;
    const path64 = toPath64(pts, offsetCtx.scale, strand.closed);
    const endType = strand.closed ? EndType.Joined : endCapToClipperEndType(offsetCtx.endCap);
    const tree = offsetPaths64(
      path64.length >= 2 ? [path64] : [],
      offsetCtx.halfWidth64,
      offsetCtx.joinType,
      endType,
      offsetCtx.miterLimit,
    );
    const out: Paths64 = earPatches64(strand.segments, offsetCtx.halfWidth64 / offsetCtx.scale, offsetCtx);
    collectTreePaths64(tree, out);
    return out;
  }

  const crossingAtJunction = new Map<number, ResolvedCrossingBridge>();
  const junctions: number[] = [];
  for (const c of underCrossings) {
    const junctionIdx = strand.closed ? (c.underSegmentIndex + 1) % n : c.underSegmentIndex + 1;
    if (!crossingAtJunction.has(junctionIdx)) {
      crossingAtJunction.set(junctionIdx, c);
      junctions.push(junctionIdx);
    }
  }
  junctions.sort((a, b) => a - b);

  const cutoutReach = offsetCtx.ribbonWidth + 2 * offsetCtx.crossingGap;
  const accumulatedPaths64: Paths64 = [];
  const uCount = junctions.length;
  const groups = groupSegments(strand, offsetCtx.splitByStep);
  const groupStartingAt = new Map(groups.map((group, i) => [group[0]!, i]));
  const groupLength = (group: readonly number[]): number =>
    group.reduce((total, idx) => total + approxCubicBezierLength(strand.segments[idx]!), 0);
  const startsAtOver = (group: readonly number[]): boolean =>
    !strand.closed && group[0] === 0 ? false : overCrossingsBySegment.has((group[0]! - 1 + n) % n);
  const endsAtOver = (group: readonly number[]): boolean => overCrossingsBySegment.has(group.at(-1)!);

  const emitSpan = (
    span: readonly (readonly number[])[],
    cStart: ResolvedCrossingBridge | null,
    cEnd: ResolvedCrossingBridge | null,
  ): void => {
    const startMasks = cStart?.cutoutMask64 ?? [];
    const endMasks = cEnd?.cutoutMask64 ?? [];
    const m = span.length;
    const spanSegments = span.flatMap((group) => group.map((idx) => strand.segments[idx]!));
    accumulatedPaths64.push(
      ...earPatches64(spanSegments, offsetCtx.halfWidth64 / offsetCtx.scale, offsetCtx, [...startMasks, ...endMasks]),
    );

    // 1-group span: starts at cStart (or free start) and ends at cEnd (or free end), no over-pass inside.
    if (m === 1) {
      const segs = expandSegmentsWithOverBridges(
        strand.strandId,
        span[0]!,
        strand.segments,
        strand.closed,
        overCrossingsBySegment,
      );
      const rawPts = flattenBezierSegments(segs, offsetCtx.chordTolerance, false);
      const ext = offsetCtx.extendOpenEnds ?? 0;
      const pts = ext > 0 ? extendPolylineEnds(rawPts, cStart === null ? ext : 0, cEnd === null ? ext : 0) : rawPts;
      accumulatedPaths64.push(
        ...offsetAndSubtractMask(pts, offsetCtx, [...startMasks, ...endMasks]),
      );
      if (offsetCtx.endCap === "round") {
        if (cStart === null && pts.length > 0) {
          accumulatedPaths64.push(...roundCapDiskPaths64(pts[0]!, offsetCtx, endMasks));
        }
        if (cEnd === null && pts.length > 0) {
          accumulatedPaths64.push(...roundCapDiskPaths64(pts[pts.length - 1]!, offsetCtx, startMasks));
        }
      }
      return;
    }

    const first = span[0]!;
    const last = span[m - 1]!;
    const touchesCrossing = (group: readonly number[], crossing: ResolvedCrossingBridge | null): boolean =>
      crossing !== null &&
      group.some((idx) => isOverSegmentForCrossing(strand.strandId, idx, n, strand.closed, crossing));

    // Choose which group holds the start/end split so under-pass cutouts never touch an over-pass.
    let startSplitSpanPos = 0;
    if (
      cStart !== null &&
      m >= 4 &&
      groupLength(first) < cutoutReach * 1.5 &&
      !endsAtOver(first) &&
      !touchesCrossing(span[1]!, cStart)
    ) {
      startSplitSpanPos = 1;
    }

    let endSplitSpanPos = m - 1;
    if (
      cEnd !== null &&
      m >= 4 &&
      groupLength(last) < cutoutReach * 1.5 &&
      endSplitSpanPos - 1 > startSplitSpanPos &&
      !startsAtOver(last) &&
      !touchesCrossing(span[m - 2]!, cEnd)
    ) {
      endSplitSpanPos = m - 2;
    }

    const startSplitEndsAtOver = endsAtOver(span[startSplitSpanPos]!);
    const endSplitStartsAtOver = startsAtOver(span[endSplitSpanPos]!);
    const spanPts: Vec2[] = [];
    let kStart = 0;
    let kEnd = 0;

    for (let pos = 0; pos < m; pos++) {
      const pieces = expandSegmentsWithOverBridges(
        strand.strandId,
        span[pos]!,
        strand.segments,
        strand.closed,
        overCrossingsBySegment,
      );
      const isStartSplit = pos === startSplitSpanPos;
      const isEndSplit = pos === endSplitSpanPos;
      const begin = Math.max(0, spanPts.length - 1);
      let groupPts: readonly Vec2[];
      if (offsetCtx.splitByStep && (isStartSplit || isEndSplit)) {
        const splitsAtOver = isStartSplit ? startSplitEndsAtOver : endSplitStartsAtOver;
        const fraction = splitsAtOver ? MID_STEP : isStartSplit ? 0.75 : 0.25;
        const split = insertVertexAt(flattenBezierSegments(pieces, offsetCtx.chordTolerance, false), fraction);
        groupPts = split.pts;
        if (isStartSplit) {
          kStart = begin + split.index;
        } else {
          kEnd = begin + split.index - 1;
        }
      } else {
        groupPts = flattenSegmentWithBounds(pieces, offsetCtx.chordTolerance, isStartSplit || isEndSplit);
        const end = begin + groupPts.length - 1;
        const vertexAt = (fraction: number): number => Math.min(end - 2, begin + Math.floor((end - begin) * fraction));
        if (isStartSplit) {
          kStart = Math.max(begin + 1, vertexAt(startSplitEndsAtOver ? 0.35 : 0.75));
        } else if (isEndSplit) {
          kEnd = Math.max(kStart + 1, begin + 1, vertexAt(endSplitStartsAtOver ? 0.65 : 0.25));
        }
      }
      spanPts.push(...(pos === 0 ? groupPts : groupPts.slice(1)));
    }

    // Three overlapping sub-polylines sharing 1 chord at kStart and kEnd for a seamless union.
    const ext = offsetCtx.extendOpenEnds ?? 0;
    const startPts =
      ext > 0 && cStart === null
        ? extendPolylineEnds(spanPts.slice(0, kStart + 2), ext, 0)
        : spanPts.slice(0, kStart + 2);
    const midPts = spanPts.slice(kStart, kEnd + 2);
    const endPts =
      ext > 0 && cEnd === null
        ? extendPolylineEnds(spanPts.slice(kEnd), 0, ext)
        : spanPts.slice(kEnd);

    accumulatedPaths64.push(
      ...offsetAndSubtractMask(startPts, offsetCtx, startMasks),
      ...offsetAndSubtractMask(midPts, offsetCtx, []),
      ...offsetAndSubtractMask(endPts, offsetCtx, endMasks),
    );
    if (offsetCtx.endCap === "round" && spanPts.length > 0) {
      if (cStart === null) {
        accumulatedPaths64.push(...roundCapDiskPaths64(spanPts[0]!, offsetCtx, []));
      }
      if (cEnd === null) {
        accumulatedPaths64.push(...roundCapDiskPaths64(spanPts[spanPts.length - 1]!, offsetCtx, []));
      }
    }
  };

  if (strand.closed) {
    for (let r = 0; r < uCount; r++) {
      const startJunction = junctions[r]!;
      const endJunction = junctions[(r + 1) % uCount]!;
      const cStart = crossingAtJunction.get(startJunction)!;
      const cEnd = crossingAtJunction.get(endJunction)!;

      const span: (readonly number[])[] = [];
      let cursor = groupStartingAt.get(startJunction)!;
      const endGroup = groupStartingAt.get(endJunction)!;
      do {
        span.push(groups[cursor]!);
        cursor = (cursor + 1) % groups.length;
      } while (cursor !== endGroup && span.length < groups.length);
      emitSpan(span, cStart, cEnd);
    }
  } else {
    const firstEndGroup = groupStartingAt.get(junctions[0]!)!;
    emitSpan(groups.slice(0, firstEndGroup), null, crossingAtJunction.get(junctions[0]!)!);
    for (let r = 0; r + 1 < uCount; r++) {
      const startGroup = groupStartingAt.get(junctions[r]!)!;
      const endGroup = groupStartingAt.get(junctions[r + 1]!)!;
      emitSpan(
        groups.slice(startGroup, endGroup),
        crossingAtJunction.get(junctions[r]!)!,
        crossingAtJunction.get(junctions[r + 1]!)!,
      );
    }
    const lastStartGroup = groupStartingAt.get(junctions[uCount - 1]!)!;
    emitSpan(groups.slice(lastStartGroup), crossingAtJunction.get(junctions[uCount - 1]!)!, null);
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

function distanceToPolyline(pt: Vec2, polyline: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    best = Math.min(best, pointToSegmentDistance(pt, polyline[i]!, polyline[i + 1]!));
  }
  return best;
}

function railPointsBetween(rail: InterlacedRailCurve, start: number, end: number): Vec2[] {
  return sampleArcRange(rail, start, end).map((s) => s.pt);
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
  const limit = rail.closed
    ? maxReach
    : Math.min(maxReach, direction === 1 ? Math.max(0, rail.loopLen - fromS) : Math.max(0, fromS));
  const step = clearance / 16;
  for (let reach = step; reach < limit; reach += step) {
    const pt = pointAtArcLen(rail, fromS + direction * reach);
    if (distanceToPolyline(pt, other) >= clearance) {
      return reach;
    }
  }
  return limit;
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
    for (const { parity, bridgeIndex, arcLen } of rail.subCrossings) {
      if (parity === "under") {
        underCenterlines.set(
          bridgeIndex,
          railPointsBetween(rail, arcLen - maxReach, arcLen + maxReach),
        );
      }
    }
  }

  for (const rail of interlaced.rails) {
    const { loopLen } = rail;
    const reachLimit = Math.min(maxReach, 0.45 * loopLen);
    for (const { parity, bridgeIndex, arcLen } of rail.subCrossings) {
      if (parity === "under") {
        continue;
      }
      const under = underCenterlines.get(bridgeIndex)!;
      const overCenterline = railPointsBetween(
        rail,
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

function buildUnbrokenRailPaths64(
  rail: InterlacedRailCurve,
  railCtx: RibbonOffsetContext,
): Paths64 {
  const path64 = toPath64(rail.points, railCtx.scale, rail.closed);
  if (path64.length < 2) {
    return [];
  }
  const endType = rail.closed ? EndType.Joined : endCapToClipperEndType(railCtx.endCap);
  const tree = offsetPaths64(
    [path64],
    railCtx.halfWidth64,
    railCtx.joinType,
    endType,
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
  const { loopLen } = rail;
  if (loopLen <= 1e-12) {
    return [];
  }

  const subs = rail.subCrossings;
  const underIndices = subs.flatMap((sub, i) => (sub.parity === "under" ? [i] : []));
  if (underIndices.length === 0) {
    return buildUnbrokenRailPaths64(rail, railCtx);
  }

  // A zero gap inside one merged outline has nothing to cut, and cutting would only leave
  // coincident edges for the union to turn into pinholes.
  const maskFor = (cutout: RailCutout): Paths64 =>
    metrics.effectiveGap === 0 && (mergeSilhouette || cutout.overStrandId === rail.strandId)
      ? []
      : cutout.mask64;

  const clearance = 2 * metrics.railHalfWidth + metrics.effectiveGap;
  const out: Paths64 = [];

  if (rail.closed) {
    for (let r = 0; r < underIndices.length; r++) {
      const startIdx = underIndices[r]!;
      const endIdx = underIndices[(r + 1) % underIndices.length]!;
      const startCutout = cutouts[subs[startIdx]!.bridgeIndex]!;
      const endCutout = cutouts[subs[endIdx]!.bridgeIndex]!;
      const overSub = subs[(startIdx + 1) % subs.length]!;

      const sStart = subs[startIdx]!.arcLen;
      const span = wrapArcLen(subs[endIdx]!.arcLen - sStart, loopLen) || loopLen;
      const sEnd = sStart + span;

      if (overSub.parity !== "over") {
        const spanPts = railPointsBetween(rail, sStart, sEnd);
        out.push(
          ...offsetAndSubtractMask(spanPts, railCtx, [...maskFor(startCutout), ...maskFor(endCutout)]),
        );
        continue;
      }

      // Each end is cut only by its own over rail, so a loop returning to the same crossing is
      // never cut where it passes over.
      const toOver = wrapArcLen(overSub.arcLen - sStart, loopLen);
      const fromOver = span - toOver;
      const startReach = measureClearReach(rail, sStart, 1, toOver, startCutout.overCenterline, clearance);
      const endReach = measureClearReach(rail, sEnd, -1, fromOver, endCutout.overCenterline, clearance);
      const overlap = 0.25 * Math.min(metrics.railHalfWidth, toOver, fromOver);
      const cutEnd = sStart + startReach;
      const cutStart = sEnd - endReach;

      const startPts = railPointsBetween(rail, sStart, cutEnd + overlap);
      const midPts = railPointsBetween(rail, cutEnd, cutStart);
      const endPts = railPointsBetween(rail, cutStart - overlap, sEnd);
      out.push(
        ...offsetAndSubtractMask(startPts, railCtx, maskFor(startCutout)),
        ...offsetAndSubtractMask(midPts, railCtx, []),
        ...offsetAndSubtractMask(endPts, railCtx, maskFor(endCutout)),
      );
    }
    return out;
  }

  const emitOpenSpan = (
    sStart: number,
    sEnd: number,
    startCutout: RailCutout | null,
    endCutout: RailCutout | null,
    firstOverArcLen: number | null,
    lastOverArcLen: number | null,
  ): void => {
    const startMasks = startCutout ? maskFor(startCutout) : [];
    const endMasks = endCutout ? maskFor(endCutout) : [];
    if (firstOverArcLen === null || lastOverArcLen === null) {
      const spanPts = railPointsBetween(rail, sStart, sEnd);
      out.push(...offsetAndSubtractMask(spanPts, railCtx, [...startMasks, ...endMasks]));
      if (railCtx.endCap === "round") {
        if (startCutout === null && rail.points.length > 0) {
          out.push(...roundCapDiskPaths64(rail.points[0]!, railCtx, endMasks));
        }
        if (endCutout === null && rail.points.length > 0) {
          out.push(...roundCapDiskPaths64(rail.points[rail.points.length - 1]!, railCtx, startMasks));
        }
      }
      return;
    }

    const toOver = startCutout !== null ? Math.max(0, firstOverArcLen - sStart) : 0;
    const fromOver = endCutout !== null ? Math.max(0, sEnd - lastOverArcLen) : 0;
    const startReach =
      startCutout !== null ? measureClearReach(rail, sStart, 1, toOver, startCutout.overCenterline, clearance) : 0;
    const endReach =
      endCutout !== null ? measureClearReach(rail, sEnd, -1, fromOver, endCutout.overCenterline, clearance) : 0;
    const overlap =
      0.25 *
      Math.min(
        metrics.railHalfWidth,
        startCutout !== null ? toOver : Infinity,
        endCutout !== null ? fromOver : Infinity,
      );
    const cutEnd = sStart + startReach;
    const cutStart = sEnd - endReach;

    if (startCutout !== null) {
      out.push(...offsetAndSubtractMask(railPointsBetween(rail, sStart, cutEnd + overlap), railCtx, startMasks));
    }
    out.push(...offsetAndSubtractMask(railPointsBetween(rail, cutEnd, cutStart), railCtx, []));
    if (endCutout !== null) {
      out.push(...offsetAndSubtractMask(railPointsBetween(rail, cutStart - overlap, sEnd), railCtx, endMasks));
    }
    if (railCtx.endCap === "round" && rail.points.length > 0) {
      if (startCutout === null) {
        out.push(...roundCapDiskPaths64(rail.points[0]!, railCtx, []));
      }
      if (endCutout === null) {
        out.push(...roundCapDiskPaths64(rail.points[rail.points.length - 1]!, railCtx, []));
      }
    }
  };

  const firstUnderIdx = underIndices[0]!;
  emitOpenSpan(
    0,
    subs[firstUnderIdx]!.arcLen,
    null,
    cutouts[subs[firstUnderIdx]!.bridgeIndex]!,
    firstUnderIdx > 0 ? subs[0]!.arcLen : null,
    firstUnderIdx > 0 ? subs[firstUnderIdx - 1]!.arcLen : null,
  );
  for (let r = 0; r + 1 < underIndices.length; r++) {
    const startIdx = underIndices[r]!;
    const endIdx = underIndices[r + 1]!;
    const hasOver = endIdx - startIdx > 1;
    emitOpenSpan(
      subs[startIdx]!.arcLen,
      subs[endIdx]!.arcLen,
      cutouts[subs[startIdx]!.bridgeIndex]!,
      cutouts[subs[endIdx]!.bridgeIndex]!,
      hasOver ? subs[startIdx + 1]!.arcLen : null,
      hasOver ? subs[endIdx - 1]!.arcLen : null,
    );
  }
  const lastUnderIdx = underIndices[underIndices.length - 1]!;
  const hasTrailingOver = lastUnderIdx + 1 < subs.length;
  emitOpenSpan(
    subs[lastUnderIdx]!.arcLen,
    loopLen,
    cutouts[subs[lastUnderIdx]!.bridgeIndex]!,
    null,
    hasTrailingOver ? subs[lastUnderIdx + 1]!.arcLen : null,
    hasTrailingOver ? subs[subs.length - 1]!.arcLen : null,
  );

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
    endCap: resolvedOptions.ribbonStroke.endCap,
    splitByStep: params.strandStyle === "straight",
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
  const overCrossingsByStrandSegment = new Map<string, Map<number, ResolvedCrossingBridge>>();
  for (const rc of resolvedCrossings) {
    let underList = underCrossingsByStrand.get(rc.underStrandId);
    if (!underList) {
      underList = [];
      underCrossingsByStrand.set(rc.underStrandId, underList);
    }
    underList.push(rc);

    let overMap = overCrossingsByStrandSegment.get(rc.overStrandId);
    if (!overMap) {
      overMap = new Map();
      overCrossingsByStrandSegment.set(rc.overStrandId, overMap);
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
    const overCrossingsBySegment = overCrossingsByStrandSegment.get(strand.strandId) ?? new Map();
    const rawPaths64 = buildStrandSolidPaths64(
      strand,
      underCrossings,
      overCrossingsBySegment,
      offsetCtx,
    );
    const unionTree = booleanPaths64(ClipType.Union, rawPaths64, null, FillRule.NonZero);
    const outerPolygons = polyTreeToFabricationPolygons(unionTree, scale);

    if (resolvedOptions.ribbonStroke.ribbonStyle === "double") {
      const slitHalfWidth = params.ribbonWidth * resolvedOptions.ribbonStroke.doubleGapRatio * 0.5;
      const slitHalfWidth64 = slitHalfWidth * scale;
      const extendOpenEnds =
        resolvedOptions.ribbonStroke.endCap === "flat"
          ? Math.max(4 / scale, 0.1 * slitHalfWidth)
          : 0;
      const slitRawPaths64 = buildStrandSolidPaths64(
        strand,
        underCrossings,
        overCrossingsBySegment,
        { ...offsetCtx, halfWidth64: slitHalfWidth64, extendOpenEnds },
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
  const closedPaths64: Paths64 = [];
  const openPaths64: Paths64 = [];

  for (const strand of nonEmptyStrands) {
    const pts = flattenStrandCurve(strand, resolvedOptions.chordTolerance);
    const path64 = toPath64(pts, scale, strand.closed);
    if (path64.length >= 2) {
      (strand.closed ? closedPaths64 : openPaths64).push(path64);
    }
  }

  if (closedPaths64.length === 0 && openPaths64.length === 0) {
    return [];
  }

  const halfWidth64 = params.ribbonWidth * 0.5 * scale;
  const { chordTolerance } = resolvedOptions;
  const basePaths64: Paths64 = nonEmptyStrands.flatMap((strand) =>
    earPatches64(strand.segments, params.ribbonWidth / 2, { scale, chordTolerance, ribbonWidth: params.ribbonWidth }),
  );
  if (closedPaths64.length > 0) {
    collectTreePaths64(
      offsetPaths64(closedPaths64, halfWidth64, joinType, EndType.Joined, resolvedOptions.miterLimit),
      basePaths64,
    );
  }
  if (openPaths64.length > 0) {
    collectTreePaths64(
      offsetPaths64(
        openPaths64,
        halfWidth64,
        joinType,
        endCapToClipperEndType(resolvedOptions.ribbonStroke.endCap),
        resolvedOptions.miterLimit,
      ),
      basePaths64,
    );
  }
  if (basePaths64.length === 0) {
    return [];
  }

  if (margin === 0) {
    return polyTreeToFabricationPolygons(
      booleanPaths64(ClipType.Union, basePaths64, null, FillRule.NonZero),
      scale,
    );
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
