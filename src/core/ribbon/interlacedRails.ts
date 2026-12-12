import type { StrandCurve } from "../curves/index.ts";
import type { CrossingParity, KnotTopology } from "../knot/index.ts";
import {
  add,
  clamp,
  collectFlatParams,
  cross,
  cubicBezierTangent,
  dist,
  distSq,
  dot,
  evalCubicBezier,
  len,
  lerp,
  lineLineIntersection,
  nearestFraction,
  normalize,
  perp,
  rotate,
  scale,
  segmentSegmentIntersection,
  sub,
} from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { DEFAULT_MITER_LIMIT, resolveRibbonStrokeStyle } from "../style/index.ts";
import type { CornerJoin } from "../style/index.ts";
import { resolveBridgeSegmentIndices } from "./crossingLookup.ts";
import { buildArcLengthLoop, sampleArcRange, wrapArcLen } from "./railSampling.ts";
import type { ArcLengthLoop, ArcSample } from "./railSampling.ts";
import type { KnotGeometry } from "./types.ts";

export type RailSide = 1 | -1;

export interface RailMetrics {
  readonly railWidth: number;
  readonly railHalfWidth: number;
  readonly railOffset: number;
  readonly innerGap: number;
  readonly effectiveGap: number;
}

export interface InterlacedRailSubCrossing {
  readonly edgeId: string;
  readonly crossingIndex: number;
  readonly point: Vec2;
  readonly arcLen: number;
  readonly parity: CrossingParity;
  readonly sinCross: number;
  /** Index of the bridge at this crossing, shared by the over and the under rail. */
  readonly bridgeIndex: number;
}

export interface InterlacedRailCurve extends ArcLengthLoop {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly side: RailSide;
  readonly subCrossings: readonly InterlacedRailSubCrossing[];
}

export interface InterlacedRailBridge {
  readonly edgeId: string;
  readonly crossingIndex: number;
  readonly overStrandId: string;
  readonly overSide: RailSide;
  readonly underStrandId: string;
  readonly underSide: RailSide;
  readonly crossingPoint: Vec2;
  readonly points: readonly Vec2[];
}

export interface InterlacedKnotGeometry {
  readonly metrics: RailMetrics;
  readonly rails: readonly InterlacedRailCurve[];
  readonly railsByStrand: ReadonlyMap<string, readonly [InterlacedRailCurve, InterlacedRailCurve]>;
  readonly bridges: readonly InterlacedRailBridge[];
}

export interface InterlacedRailOptions {
  readonly doubleGapRatio?: number;
  readonly cornerJoin?: CornerJoin;
  readonly chordTolerance?: number;
  readonly topology?: KnotTopology;
}

interface CenterSample {
  readonly pt: Vec2;
  readonly tan: Vec2;
  readonly norm: Vec2;
}

interface BuiltRailData extends ArcLengthLoop {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly side: RailSide;
  readonly junctionRailArcLens: readonly number[];
  readonly subCrossings: SubCrossingOnRail[];
}

interface SubCrossingOnRail extends InterlacedRailSubCrossing {
  readonly rail: BuiltRailData;
}

interface Passage {
  readonly junctionIdx: number;
  readonly sinCross: number;
}

const MAX_FLATTEN_DEPTH = 14;
const CORNER_COS_THRESHOLD = 1 - 1e-4;
const MIN_OFFSET_SCALE = 0.04;
const POINT_DEDUP_EPS = 1e-9;
const INTERSECTION_EPS = 1e-6;
const DISJOINT_BOX_PAD = 1e-3;
/** How far from a corner its two inner offsets may meet, in multiples of the rail offset. */
const MAX_INNER_JOIN_REACH = 6;
const RAIL_SIDES: readonly RailSide[] = [1, -1];

function isSamePoint(a: Vec2, b: Vec2): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy <= POINT_DEDUP_EPS * POINT_DEDUP_EPS;
}

function passageKey(strandId: string, junctionIdx: number): string {
  return `${strandId}:${junctionIdx}`;
}

function windowKey(rail: BuiltRailData, junctionIdx: number): string {
  return `${rail.strandId}:${rail.side}:${junctionIdx}`;
}

/** Distance forward along the rail from one arc length to another; a whole lap when they coincide. */
function arcAhead(rail: ArcLengthLoop, from: number, to: number): number {
  const ahead = wrapArcLen(to - from, rail.loopLen);
  return ahead <= 1e-9 ? rail.loopLen : ahead;
}

export function computeRailMetrics(
  ribbonWidth: number,
  doubleGapRatio: number,
  crossingGap: number,
): RailMetrics {
  if (typeof ribbonWidth !== "number" || !Number.isFinite(ribbonWidth) || ribbonWidth <= 0) {
    throw new Error(`ribbonWidth must be a finite number > 0, received ${String(ribbonWidth)}`);
  }
  if (
    typeof doubleGapRatio !== "number" ||
    !Number.isFinite(doubleGapRatio) ||
    doubleGapRatio <= 0 ||
    doubleGapRatio >= 1
  ) {
    throw new Error(
      `doubleGapRatio must be a finite number strictly in (0, 1), received ${String(doubleGapRatio)}`,
    );
  }
  if (typeof crossingGap !== "number" || !Number.isFinite(crossingGap) || crossingGap < 0) {
    throw new Error(`crossingGap must be a finite number >= 0, received ${String(crossingGap)}`);
  }

  const railWidth = ribbonWidth * (1 - doubleGapRatio) * 0.5;
  const railHalfWidth = railWidth * 0.5;
  const railOffset = ribbonWidth * (1 + doubleGapRatio) * 0.25;
  const innerGap = ribbonWidth * doubleGapRatio;
  const effectiveGap = Math.min(crossingGap, innerGap * 0.45);
  return { railWidth, railHalfWidth, railOffset, innerGap, effectiveGap };
}

function flattenStrandSpans(strand: StrandCurve, chordTolerance: number): CenterSample[][] {
  let lastValidTan: Vec2 = { x: 1, y: 0 };
  return strand.segments.map((seg) => {
    const tValues = [0];
    collectFlatParams(seg, 0, 1, chordTolerance * chordTolerance, MAX_FLATTEN_DEPTH, tValues);
    return tValues.map((t) => {
      const tan = cubicBezierTangent(seg, t);
      if (len(tan) > 1e-12) {
        lastValidTan = tan;
      }
      return { pt: evalCubicBezier(seg, t), tan: lastValidTan, norm: perp(lastValidTan) };
    });
  });
}

function trimInnerTail(samples: Vec2[], corner: Vec2, bisect: Vec2): Vec2[] {
  if (samples.length === 0) {
    return [];
  }
  const dots = samples.map((pt) => dot(sub(pt, corner), bisect));
  let keepCount = samples.length;
  while (keepCount > 0 && dots[keepCount - 1]! > 0) {
    keepCount--;
  }
  if (keepCount === samples.length) {
    return samples.slice();
  }
  if (keepCount === 0) {
    return samples.slice(0, 1);
  }
  const lastKept = samples[keepCount - 1]!;
  const firstDropped = samples[keepCount]!;
  const d0 = dots[keepCount - 1]!;
  const d1 = dots[keepCount]!;
  const out = samples.slice(0, keepCount);
  if (d1 - d0 > 1e-12) {
    const frac = clamp(-d0 / (d1 - d0), 0, 1);
    out.push(lerp(lastKept, firstDropped, frac));
  }
  return out;
}

function trimInnerHead(samples: Vec2[], corner: Vec2, bisect: Vec2): Vec2[] {
  if (samples.length === 0) {
    return [];
  }
  const dots = samples.map((pt) => dot(sub(pt, corner), bisect));
  let dropCount = 0;
  while (dropCount < samples.length && dots[dropCount]! < 0) {
    dropCount++;
  }
  if (dropCount === 0) {
    return samples.slice();
  }
  if (dropCount === samples.length) {
    return samples.slice(samples.length - 1);
  }
  const lastDropped = samples[dropCount - 1]!;
  const firstKept = samples[dropCount]!;
  const d0 = dots[dropCount - 1]!;
  const d1 = dots[dropCount]!;
  const out: Vec2[] = [];
  if (d1 - d0 > 1e-12) {
    const frac = clamp(-d0 / (d1 - d0), 0, 1);
    out.push(lerp(lastDropped, firstKept, frac));
  }
  for (let i = dropCount; i < samples.length; i++) {
    out.push(samples[i]!);
  }
  return out;
}

/** Offset a span sideways, pulling samples in where a tight bend would fold the offset back on itself. */
function offsetSpan(span: readonly CenterSample[], offset: number): Vec2[] {
  const scales = new Array<number>(span.length).fill(1);
  for (let k = 0; k < span.length - 1; k++) {
    const a = span[k]!;
    const b = span[k + 1]!;
    const chordVec = sub(b.pt, a.pt);
    const chord = len(chordVec);
    const normalShift = scale(sub(b.norm, a.norm), offset);
    const shift = len(normalShift);
    if (chord > 1e-12 && dot(chordVec, normalShift) < 0 && shift > 0.72 * chord) {
      const safeScale = clamp((0.72 * chord) / shift, MIN_OFFSET_SCALE, 1);
      scales[k] = Math.min(scales[k]!, safeScale);
      scales[k + 1] = Math.min(scales[k + 1]!, safeScale);
    }
  }
  return span.map((sample, k) => add(sample.pt, scale(sample.norm, offset * scales[k]!)));
}

/** Points that fill the gap between the offsets on the outside of a corner: one miter tip or an arc. */
function buildOuterCorner(
  corner: Vec2,
  before: CenterSample,
  after: CenterSample,
  offset: number,
  cornerJoin: CornerJoin,
  chordTolerance: number,
): Vec2[] {
  const cosTheta = clamp(dot(before.tan, after.tan), -1, 1);
  const turnAngle = Math.acos(cosTheta);
  const miterFactor = cosTheta > -1 + 1e-9 ? 1 / Math.cos(turnAngle * 0.5) : Infinity;
  if (cornerJoin === "miter" && miterFactor <= DEFAULT_MITER_LIMIT) {
    return [add(corner, scale(add(before.norm, after.norm), offset / (1 + cosTheta)))];
  }
  const radius = Math.abs(offset);
  const maxStepAngle =
    radius > 1e-9 ? 2 * Math.acos(clamp(1 - chordTolerance / radius, -1, 1)) : Math.PI / 6;
  const steps = clamp(Math.ceil(turnAngle / Math.max(0.05, maxStepAngle)), 2, 24);
  const spoke = scale(before.norm, offset);
  return Array.from({ length: steps - 1 }, (_, k) =>
    add(corner, rotate(spoke, -Math.sign(offset) * ((k + 1) / steps) * turnAngle)),
  );
}

/**
 * Cut the offsets on either side of an inner corner where they intersect, or return null when they never meet.
 * Trimming each one at the corner's bisector leaves a jog, because uneven sides cross the bisector at different points.
 */
function joinInnerCorner(
  tail: readonly Vec2[],
  head: readonly Vec2[],
  corner: Vec2,
  maxReach: number,
): { tail: Vec2[]; head: Vec2[] } | null {
  const inReach = (pt: Vec2): boolean => dist(pt, corner) < maxReach;
  for (let a = tail.length - 2; a >= 0 && inReach(tail[a + 1]!); a--) {
    for (let b = 0; b + 1 < head.length && inReach(head[b]!); b++) {
      const pt = segmentSegmentIntersection(tail[a]!, tail[a + 1]!, head[b]!, head[b + 1]!);
      if (pt) {
        return { tail: [...tail.slice(0, a + 1), pt], head: [pt, ...head.slice(b + 1)] };
      }
    }
  }
  return null;
}

function buildRailForStrandSide(
  strand: StrandCurve,
  strandIndex: number,
  side: RailSide,
  spans: readonly (readonly CenterSample[])[],
  railOffset: number,
  cornerJoin: CornerJoin,
  chordTolerance: number,
): BuiltRailData {
  const n = spans.length;
  if (n === 0) {
    return {
      strandId: strand.strandId,
      strandIndex,
      side,
      ...buildArcLengthLoop([]),
      junctionRailArcLens: [],
      subCrossings: [],
    };
  }

  const railSpans = spans.map((span) => offsetSpan(span, side * railOffset));
  const outerExtras: Vec2[][] = Array.from({ length: n }, () => []);
  const isSmoothJunction: boolean[] = new Array<boolean>(n).fill(true);

  for (let j = 0; j < n; j++) {
    const prevIdx = (j - 1 + n) % n;
    const prevCenter = spans[prevIdx]!;
    const currCenter = spans[j]!;
    const endIn = prevCenter[prevCenter.length - 1]!;
    const startOut = currCenter[0]!;
    const tIn = endIn.tan;
    const tOut = startOut.tan;
    const cosTheta = clamp(dot(tIn, tOut), -1, 1);

    if (cosTheta >= CORNER_COS_THRESHOLD) {
      continue;
    }

    isSmoothJunction[j] = false;
    const nIn = endIn.norm;
    const nOut = startOut.norm;
    const corner = startOut.pt;
    const turnCross = cross(tIn, tOut);

    let isOuter: boolean;
    if (Math.abs(turnCross) > 1e-6) {
      isOuter = side * turnCross < 0;
    } else {
      const beforePt = prevCenter[Math.max(0, prevCenter.length - 2)]!.pt;
      const afterPt = currCenter[Math.min(currCenter.length - 1, 1)]!.pt;
      isOuter = dot(sub(afterPt, beforePt), scale(nIn, side)) < 0;
    }

    if (isOuter) {
      outerExtras[j] = buildOuterCorner(
        corner,
        endIn,
        startOut,
        side * railOffset,
        cornerJoin,
        chordTolerance,
      );
    } else {
      const joined =
        prevIdx === j
          ? null
          : joinInnerCorner(
              railSpans[prevIdx]!,
              railSpans[j]!,
              corner,
              MAX_INNER_JOIN_REACH * railOffset,
            );
      if (joined) {
        railSpans[prevIdx] = joined.tail;
        railSpans[j] = joined.head;
        continue;
      }
      const tSum = add(tIn, tOut);
      const bisect =
        len(tSum) > 1e-6 ? normalize(tSum) : normalize(scale(sub(nIn, nOut), side));
      railSpans[prevIdx] = trimInnerTail(railSpans[prevIdx]!, corner, bisect);
      railSpans[j] = trimInnerHead(railSpans[j]!, corner, bisect);
    }
  }

  const points: Vec2[] = [];
  const junctionPointIndices: number[] = new Array<number>(n).fill(0);

  const pushPoint = (pt: Vec2): void => {
    const prev = points[points.length - 1];
    if (!prev || !isSamePoint(prev, pt)) {
      points.push(pt);
    }
  };

  for (let j = 0; j < n; j++) {
    if (j > 0) {
      for (const extra of outerExtras[j]!) {
        pushPoint(extra);
      }
      if (isSmoothJunction[j] && points.length > 0) {
        junctionPointIndices[j] = points.length - 1;
      } else {
        junctionPointIndices[j] = points.length;
      }
    } else {
      junctionPointIndices[0] = 0;
    }

    const span = railSpans[j]!;
    const startIdx = j > 0 && isSmoothJunction[j] ? 1 : 0;
    for (let k = startIdx; k < span.length; k++) {
      pushPoint(span[k]!);
    }
  }

  for (const extra of outerExtras[0]!) {
    pushPoint(extra);
  }

  while (points.length > 3 && dist(points[0]!, points[points.length - 1]!) <= POINT_DEDUP_EPS) {
    points.pop();
  }

  const loop = buildArcLengthLoop(points);
  return {
    strandId: strand.strandId,
    strandIndex,
    side,
    ...loop,
    junctionRailArcLens: junctionPointIndices.map((idx) => loop.arcLengths[idx] ?? 0),
    subCrossings: [],
  };
}

interface SubIntersectionHit {
  readonly point: Vec2;
  readonly arcLenA: number;
  readonly arcLenB: number;
  readonly sinCross: number;
}

function closestSampleOnPolyline(
  target: Vec2,
  poly: readonly ArcSample[],
): ArcSample & { readonly tan: Vec2 } {
  let bestDistSq = Infinity;
  let bestIdx = 0;
  let bestT = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i]!.pt;
    const b = poly[i + 1]!.pt;
    const t = nearestFraction(target.x, target.y, a.x, a.y, b.x, b.y);
    const dSq = distSq(target, lerp(a, b, t));
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
    }
  }

  const from = poly[bestIdx]!;
  const to = poly[bestIdx + 1] ?? from;
  return {
    pt: lerp(from.pt, to.pt, bestT),
    arcLen: from.arcLen + (to.arcLen - from.arcLen) * bestT,
    tan: normalize(sub(to.pt, from.pt)),
  };
}

function intersectRailWindows(
  winA: readonly ArcSample[],
  winB: readonly ArcSample[],
  analyticalPt: Vec2,
  fallbackSinCross: number,
): SubIntersectionHit {
  let bestHit: SubIntersectionHit | null = null;
  let bestDistToAnalytical = Infinity;

  for (let i = 0; i < winA.length - 1; i++) {
    const a0 = winA[i]!;
    const a1 = winA[i + 1]!;
    const segVecA = sub(a1.pt, a0.pt);
    const segLenA = len(segVecA);
    if (segLenA <= 1e-12) continue;
    const aMinX = Math.min(a0.pt.x, a1.pt.x) - DISJOINT_BOX_PAD;
    const aMaxX = Math.max(a0.pt.x, a1.pt.x) + DISJOINT_BOX_PAD;
    const aMinY = Math.min(a0.pt.y, a1.pt.y) - DISJOINT_BOX_PAD;
    const aMaxY = Math.max(a0.pt.y, a1.pt.y) + DISJOINT_BOX_PAD;

    for (let j = 0; j < winB.length - 1; j++) {
      const b0 = winB[j]!;
      const b1 = winB[j + 1]!;
      // Most segment pairs are disjoint, and this runs on every live edit.
      if (
        (b0.pt.x < aMinX && b1.pt.x < aMinX) ||
        (b0.pt.x > aMaxX && b1.pt.x > aMaxX) ||
        (b0.pt.y < aMinY && b1.pt.y < aMinY) ||
        (b0.pt.y > aMaxY && b1.pt.y > aMaxY)
      ) {
        continue;
      }
      const segVecB = sub(b1.pt, b0.pt);
      const segLenB = len(segVecB);
      if (segLenB <= 1e-12) continue;

      const hit = segmentSegmentIntersection(a0.pt, a1.pt, b0.pt, b1.pt, INTERSECTION_EPS);
      if (!hit) continue;

      const dAnalytic = dist(hit, analyticalPt);
      if (dAnalytic < bestDistToAnalytical) {
        bestDistToAnalytical = dAnalytic;
        const tA = clamp(dist(hit, a0.pt) / segLenA, 0, 1);
        const tB = clamp(dist(hit, b0.pt) / segLenB, 0, 1);
        const sinC = Math.abs(cross(scale(segVecA, 1 / segLenA), scale(segVecB, 1 / segLenB)));
        bestHit = {
          point: hit,
          arcLenA: a0.arcLen + (a1.arcLen - a0.arcLen) * tA,
          arcLenB: b0.arcLen + (b1.arcLen - b0.arcLen) * tB,
          sinCross: sinC > 1e-6 ? sinC : fallbackSinCross,
        };
      }
    }
  }

  if (bestHit) {
    return bestHit;
  }

  const projA = closestSampleOnPolyline(analyticalPt, winA);
  const projB = closestSampleOnPolyline(analyticalPt, winB);
  const sinC = Math.abs(cross(projA.tan, projB.tan));
  return {
    point: lerp(projA.pt, projB.pt, 0.5),
    arcLenA: projA.arcLen,
    arcLenB: projB.arcLen,
    sinCross: sinC > 1e-6 ? sinC : fallbackSinCross,
  };
}

function buildPassageWindows(
  passagesByStrand: ReadonlyMap<string, readonly Passage[]>,
  builtByStrandAndSide: ReadonlyMap<string, readonly [BuiltRailData, BuiltRailData]>,
  railOffset: number,
  ribbonWidth: number,
): Map<string, ArcSample[]> {
  const windows = new Map<string, ArcSample[]>();
  for (const [strandId, passages] of passagesByStrand) {
    for (const rail of builtByStrandAndSide.get(strandId) ?? []) {
      const sorted = passages
        .map((p) => ({ ...p, arcLen: rail.junctionRailArcLens[p.junctionIdx] ?? 0 }))
        .sort((a, b) => a.arcLen - b.arcLen);
      const count = sorted.length;
      sorted.forEach((curr, i) => {
        const prev = sorted[(i - 1 + count) % count]!;
        const next = sorted[(i + 1) % count]!;
        const sinC = Math.max(0.25, curr.sinCross);
        const baseReach = Math.max((4 * railOffset) / sinC, 2 * ribbonWidth);
        const backReach = Math.min(baseReach, 0.48 * arcAhead(rail, prev.arcLen, curr.arcLen));
        const fwdReach = Math.min(baseReach, 0.48 * arcAhead(rail, curr.arcLen, next.arcLen));
        windows.set(
          windowKey(rail, curr.junctionIdx),
          sampleArcRange(rail, curr.arcLen - backReach, curr.arcLen + fwdReach),
        );
      });
    }
  }
  return windows;
}

/** Arc length along the over-rail, each side of the crossing, that a halo needs to cut both edges of the under-rail. */
function measureCutReach(
  over: SubCrossingOnRail,
  under: SubCrossingOnRail,
  railHalfWidth: number,
  haloHalfWidth: number,
): { prev: number; next: number } {
  const span = 3 * haloHalfWidth;
  const overWindow = sampleArcRange(over.rail, over.arcLen - span, over.arcLen + span);
  const underWindow = sampleArcRange(under.rail, under.arcLen - span, under.arcLen + span);
  let prev = 0;
  let next = 0;

  const bandHalfWidth = 1.1 * haloHalfWidth;
  for (const step of RAIL_SIDES) {
    const outward = underWindow.filter((s) => step * (s.arcLen - under.arcLen) > 0);
    if (step === -1) outward.reverse();
    let from = under.point;
    for (const { pt } of outward) {
      const edge = scale(perp(normalize(sub(pt, from))), railHalfWidth);
      from = pt;
      let inBand = false;
      for (const side of RAIL_SIDES) {
        const edgePoint = add(pt, scale(edge, side));
        const hit = closestSampleOnPolyline(edgePoint, overWindow);
        if (dist(hit.pt, edgePoint) > bandHalfWidth) continue;
        inBand = true;
        next = Math.max(next, hit.arcLen - over.arcLen);
        prev = Math.max(prev, over.arcLen - hit.arcLen);
      }
      if (!inBand) break;
    }
  }
  return { prev, next };
}

function findAdjacentUnderSubCrossing(
  subs: readonly SubCrossingOnRail[],
  startIndex: number,
  step: 1 | -1,
): SubCrossingOnRail {
  const m = subs.length;
  for (let offset = 1; offset <= m; offset++) {
    const idx = (startIndex + step * offset + m) % m;
    if (subs[idx]!.parity === "under") {
      return subs[idx]!;
    }
  }
  return subs[startIndex]!;
}

export function buildInterlacedRailGeometry(
  geometry: KnotGeometry,
  options?: InterlacedRailOptions,
): InterlacedKnotGeometry {
  const stroke = resolveRibbonStrokeStyle({
    doubleGapRatio: options?.doubleGapRatio,
    cornerJoin: options?.cornerJoin,
  });
  const chordTolerance =
    options?.chordTolerance ?? Math.max(1e-4, Math.min(0.05, geometry.params.ribbonWidth * 0.02));
  if (
    typeof chordTolerance !== "number" ||
    !Number.isFinite(chordTolerance) ||
    chordTolerance <= 0
  ) {
    throw new Error(
      `chordTolerance must be a finite number > 0, received ${String(chordTolerance)}`,
    );
  }

  const metrics = computeRailMetrics(
    geometry.params.ribbonWidth,
    stroke.doubleGapRatio,
    geometry.params.crossingGap,
  );

  const builtByStrandAndSide = new Map<string, [BuiltRailData, BuiltRailData]>();
  const builtRails: BuiltRailData[] = [];

  for (let strandIdx = 0; strandIdx < geometry.strands.length; strandIdx++) {
    const strand = geometry.strands[strandIdx]!;
    const spans = flattenStrandSpans(strand, chordTolerance);
    const plusData = buildRailForStrandSide(
      strand,
      strandIdx,
      1,
      spans,
      metrics.railOffset,
      stroke.cornerJoin,
      chordTolerance,
    );
    const minusData = buildRailForStrandSide(
      strand,
      strandIdx,
      -1,
      spans,
      metrics.railOffset,
      stroke.cornerJoin,
      chordTolerance,
    );
    builtByStrandAndSide.set(strand.strandId, [plusData, minusData]);
    builtRails.push(plusData, minusData);
  }

  const resolvedCrossings = resolveBridgeSegmentIndices(geometry, options?.topology);
  const passagesByStrand = new Map<string, Passage[]>();
  const seenPassages = new Set<string>();
  const crossingMeta: {
    readonly edgeId: string;
    readonly crossingIndex: number;
    readonly crossingPoint: Vec2;
    readonly overStrandId: string;
    readonly overJunctionIdx: number;
    readonly underStrandId: string;
    readonly underJunctionIdx: number;
    readonly tA: Vec2;
    readonly nA: Vec2;
    readonly tB: Vec2;
    readonly nB: Vec2;
    readonly sinCross: number;
  }[] = [];

  const registerPassage = (strandId: string, junctionIdx: number, sinCross: number): void => {
    const key = passageKey(strandId, junctionIdx);
    if (seenPassages.has(key)) {
      return;
    }
    seenPassages.add(key);
    const list = passagesByStrand.get(strandId) ?? [];
    list.push({ junctionIdx, sinCross });
    passagesByStrand.set(strandId, list);
  };

  for (let cIdx = 0; cIdx < resolvedCrossings.length; cIdx++) {
    const entry = resolvedCrossings[cIdx]!;
    const { bridge, overStrand, underStrand, overSegmentIndex, underSegmentIndex } = entry;
    if (!overStrand || !underStrand || overSegmentIndex < 0 || underSegmentIndex < 0) {
      throw new Error(`Unable to resolve segment indices for crossing "${bridge.edgeId}"`);
    }

    const overJunctionIdx = (overSegmentIndex + 1) % overStrand.segments.length;
    const underJunctionIdx = (underSegmentIndex + 1) % underStrand.segments.length;
    const tA = cubicBezierTangent(overStrand.segments[overSegmentIndex]!, 1);
    const tB = cubicBezierTangent(underStrand.segments[underSegmentIndex]!, 1);
    const sinCross = Math.abs(cross(tA, tB));

    registerPassage(overStrand.strandId, overJunctionIdx, sinCross);
    registerPassage(underStrand.strandId, underJunctionIdx, sinCross);

    crossingMeta.push({
      edgeId: bridge.edgeId,
      crossingIndex: cIdx,
      crossingPoint: bridge.crossingPoint,
      overStrandId: overStrand.strandId,
      overJunctionIdx,
      underStrandId: underStrand.strandId,
      underJunctionIdx,
      tA,
      nA: perp(tA),
      tB,
      nB: perp(tB),
      sinCross,
    });
  }

  const passageWindows = buildPassageWindows(
    passagesByStrand,
    builtByStrandAndSide,
    metrics.railOffset,
    geometry.params.ribbonWidth,
  );

  const overUnderPairs: { over: SubCrossingOnRail; under: SubCrossingOnRail }[] = [];

  for (const meta of crossingMeta) {
    const pairA = builtByStrandAndSide.get(meta.overStrandId)!;
    const pairB = builtByStrandAndSide.get(meta.underStrandId)!;
    const crossAB = cross(meta.tA, meta.tB);

    for (const sA of RAIL_SIDES) {
      const railA = sA === 1 ? pairA[0] : pairA[1];
      const winA = passageWindows.get(windowKey(railA, meta.overJunctionIdx))!;
      const lineAPt = add(meta.crossingPoint, scale(meta.nA, sA * metrics.railOffset));

      for (const sB of RAIL_SIDES) {
        const railB = sB === 1 ? pairB[0] : pairB[1];
        const winB = passageWindows.get(windowKey(railB, meta.underJunctionIdx))!;
        const lineBPt = add(meta.crossingPoint, scale(meta.nB, sB * metrics.railOffset));
        const analyticalPt =
          lineLineIntersection(lineAPt, add(lineAPt, meta.tA), lineBPt, add(lineBPt, meta.tB)) ??
          meta.crossingPoint;

        const hit = intersectRailWindows(winA, winB, analyticalPt, meta.sinCross);

        const railAIsOver = Math.abs(crossAB) > 1e-9 ? sA * sB * crossAB > 0 : sA * sB > 0;
        const shared = {
          edgeId: meta.edgeId,
          crossingIndex: meta.crossingIndex,
          point: hit.point,
          sinCross: hit.sinCross,
          bridgeIndex: overUnderPairs.length,
        };
        const subA: SubCrossingOnRail = {
          ...shared,
          arcLen: wrapArcLen(hit.arcLenA, railA.loopLen),
          parity: railAIsOver ? "over" : "under",
          rail: railA,
        };
        const subB: SubCrossingOnRail = {
          ...shared,
          arcLen: wrapArcLen(hit.arcLenB, railB.loopLen),
          parity: railAIsOver ? "under" : "over",
          rail: railB,
        };
        railA.subCrossings.push(subA);
        railB.subCrossings.push(subB);
        overUnderPairs.push(
          railAIsOver ? { over: subA, under: subB } : { over: subB, under: subA },
        );
      }
    }
  }

  for (const rail of builtRails) {
    rail.subCrossings.sort((a, b) => a.arcLen - b.arcLen);
  }

  const bridges: InterlacedRailBridge[] = [];
  for (const { over, under } of overUnderPairs) {
    const overRail = over.rail;
    const subs = overRail.subCrossings;
    const overIndex = subs.indexOf(over);
    const prevUnder = findAdjacentUnderSubCrossing(subs, overIndex, -1);
    const nextUnder = findAdjacentUnderSubCrossing(subs, overIndex, 1);
    const distPrev = arcAhead(overRail, prevUnder.arcLen, over.arcLen);
    const distNext = arcAhead(overRail, over.arcLen, nextUnder.arcLen);

    const sinC = Math.max(0.25, over.sinCross);
    const minCover = metrics.railHalfWidth / sinC;
    const haloHalfWidth = metrics.railHalfWidth + metrics.effectiveGap;
    const cutReach = measureCutReach(over, under, metrics.railHalfWidth, haloHalfWidth);
    const safeReach = (d: number, neighborSinCross: number, cut: number): number => {
      const desiredReach = Math.max(haloHalfWidth / sinC, cut);
      const neighborHalo = haloHalfWidth / Math.max(0.25, neighborSinCross);
      const clearBeforeNeighborHalo = d - neighborHalo;
      const safeMax =
        clearBeforeNeighborHalo > minCover
          ? 0.5 * (minCover + clearBeforeNeighborHalo)
          : d * 0.5;
      return Math.min(desiredReach, safeMax);
    };

    const reachPrev = safeReach(distPrev, prevUnder.sinCross, cutReach.prev);
    const reachNext = safeReach(distNext, nextUnder.sinCross, cutReach.next);
    const bridgeSamples = sampleArcRange(
      overRail,
      over.arcLen - reachPrev,
      over.arcLen + reachNext,
    );

    bridges.push({
      edgeId: over.edgeId,
      crossingIndex: over.crossingIndex,
      overStrandId: overRail.strandId,
      overSide: overRail.side,
      underStrandId: under.rail.strandId,
      underSide: under.rail.side,
      crossingPoint: over.point,
      points: bridgeSamples.map((s) => s.pt),
    });
  }

  const rails: InterlacedRailCurve[] = builtRails.map(({ junctionRailArcLens: _, ...rail }) => ({
    ...rail,
    subCrossings: rail.subCrossings.map(({ rail: _rail, ...subCrossing }) => subCrossing),
  }));

  const railsByStrand = new Map<string, readonly [InterlacedRailCurve, InterlacedRailCurve]>();
  for (let i = 0; i < rails.length; i += 2) {
    const plus = rails[i]!;
    const minus = rails[i + 1]!;
    railsByStrand.set(plus.strandId, [plus, minus]);
  }

  return {
    metrics,
    rails,
    railsByStrand,
    bridges,
  };
}
