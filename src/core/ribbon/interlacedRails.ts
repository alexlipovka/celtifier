import type { StrandCurve } from "../curves/index.ts";
import type { CrossingParity, KnotTopology } from "../knot/index.ts";
import {
  add,
  cross,
  cubicBezierMaxDeviationSq,
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  len,
  lerp,
  lineLineIntersection,
  normalize,
  perp,
  rotate,
  scale,
  segmentSegmentIntersection,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { DEFAULT_MITER_LIMIT, resolveRibbonStrokeStyle } from "../style/index.ts";
import type { CornerJoin } from "../style/index.ts";
import { resolveBridgeSegmentIndices } from "./crossingLookup.ts";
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
  readonly centerArcLen: number;
  readonly parity: CrossingParity;
  readonly sinCross: number;
  readonly bridgeIndex?: number;
  readonly otherBridgeIndex?: number;
}

export interface InterlacedRailCurve {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly side: RailSide;
  readonly points: readonly Vec2[];
  readonly arcLengths: readonly number[];
  readonly centerArcLengths: readonly number[];
  readonly subCrossings: readonly InterlacedRailSubCrossing[];
}

export interface InterlacedRailBridge {
  readonly edgeId: string;
  readonly crossingIndex: number;
  readonly overStrandId: string;
  readonly overStrandIndex: number;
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
  readonly centerArcLen: number;
}

interface RailSample {
  readonly pt: Vec2;
  readonly centerArcLen: number;
}

interface BuiltRailData {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly side: RailSide;
  readonly points: readonly Vec2[];
  readonly arcLengths: readonly number[];
  readonly centerArcLengths: readonly number[];
  readonly loopLen: number;
  readonly totalCenterArcLen: number;
  readonly junctionRailArcLens: readonly number[];
  readonly subCrossings: MutableSubCrossing[];
}

interface MutableSubCrossing {
  readonly edgeId: string;
  readonly crossingIndex: number;
  readonly point: Vec2;
  readonly arcLen: number;
  readonly centerArcLen: number;
  readonly parity: CrossingParity;
  readonly sinCross: number;
  readonly rail: BuiltRailData;
  partner?: MutableSubCrossing;
  indexInRail: number;
  bridgeIndex?: number;
  otherBridgeIndex?: number;
}

interface WrappedSample {
  readonly pt: Vec2;
  readonly unwrappedArcLen: number;
  readonly unwrappedCenterArcLen: number;
}

interface CrossingPassage {
  readonly junctionIdx: number;
  readonly crossingIndex: number;
  readonly railArcLen: number;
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

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function isSamePoint(a: Vec2, b: Vec2): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy <= POINT_DEDUP_EPS * POINT_DEDUP_EPS;
}

function wrapMod(value: number, modulus: number): number {
  if (modulus <= 0) return 0;
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
}

function passageKey(strandId: string, junctionIdx: number): string {
  return `${strandId}:${junctionIdx}`;
}

/**
 * Compute geometric metrics for interlaced border rails from `ribbonWidth`, `doubleGapRatio`, and `crossingGap`.
 */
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

function collectAdaptiveT(
  sub: CubicBezier,
  t0: number,
  t1: number,
  tolSq: number,
  depth: number,
  outT: number[],
): void {
  if (depth >= MAX_FLATTEN_DEPTH || cubicBezierMaxDeviationSq(sub) <= tolSq) {
    outT.push(t1);
    return;
  }
  const { left, right } = splitCubicBezier(sub, 0.5);
  const tMid = 0.5 * (t0 + t1);
  collectAdaptiveT(left, t0, tMid, tolSq, depth + 1, outT);
  collectAdaptiveT(right, tMid, t1, tolSq, depth + 1, outT);
}

function flattenStrandSpans(
  strand: StrandCurve,
  chordTolerance: number,
): {
  spans: CenterSample[][];
  totalCenterArcLen: number;
} {
  const n = strand.segments.length;
  const tolSq = chordTolerance * chordTolerance;
  const spans: CenterSample[][] = new Array<CenterSample[]>(n);

  let accLen = 0;
  let lastValidTan: Vec2 = { x: 1, y: 0 };

  for (let i = 0; i < n; i++) {
    const seg = strand.segments[i]!;
    const tValues: number[] = [0];
    collectAdaptiveT(seg, 0, 1, tolSq, 0, tValues);

    const segSamples: CenterSample[] = new Array<CenterSample>(tValues.length);
    let prevPt = evalCubicBezier(seg, 0);
    for (let k = 0; k < tValues.length; k++) {
      const t = tValues[k]!;
      const pt = k === 0 ? prevPt : evalCubicBezier(seg, t);
      if (k > 0) {
        accLen += dist(prevPt, pt);
      }
      let tan = cubicBezierTangent(seg, t);
      if (len(tan) <= 1e-12) {
        tan = lastValidTan;
      } else {
        lastValidTan = tan;
      }
      segSamples[k] = {
        pt,
        tan,
        norm: perp(tan),
        centerArcLen: accLen,
      };
      prevPt = pt;
    }
    spans[i] = segSamples;
  }

  return { spans, totalCenterArcLen: accLen };
}

function trimInnerTail(samples: RailSample[], corner: Vec2, bisect: Vec2): RailSample[] {
  if (samples.length === 0) {
    return [];
  }
  const dots = samples.map((s) => dot(sub(s.pt, corner), bisect));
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
    out.push({
      pt: lerp(lastKept.pt, firstDropped.pt, frac),
      centerArcLen: lerpScalar(lastKept.centerArcLen, firstDropped.centerArcLen, frac),
    });
  }
  return out;
}

function trimInnerHead(samples: RailSample[], corner: Vec2, bisect: Vec2): RailSample[] {
  if (samples.length === 0) {
    return [];
  }
  const dots = samples.map((s) => dot(sub(s.pt, corner), bisect));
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
  const out: RailSample[] = [];
  if (d1 - d0 > 1e-12) {
    const frac = clamp(-d0 / (d1 - d0), 0, 1);
    out.push({
      pt: lerp(lastDropped.pt, firstKept.pt, frac),
      centerArcLen: lerpScalar(lastDropped.centerArcLen, firstKept.centerArcLen, frac),
    });
  }
  for (let i = dropCount; i < samples.length; i++) {
    out.push(samples[i]!);
  }
  return out;
}

/**
 * Cut the offsets on either side of an inner corner where they intersect, or return null when they never meet.
 * Trimming each one at the corner's bisector leaves a jog, because uneven sides cross the bisector at different points.
 */
function joinInnerCorner(
  tail: readonly RailSample[],
  head: readonly RailSample[],
  corner: Vec2,
  maxReach: number,
): { tail: RailSample[]; head: RailSample[] } | null {
  const inReach = (s: RailSample): boolean => dist(s.pt, corner) < maxReach;
  for (let a = tail.length - 2; a >= 0 && inReach(tail[a + 1]!); a--) {
    for (let b = 0; b + 1 < head.length && inReach(head[b]!); b++) {
      const pt = segmentSegmentIntersection(tail[a]!.pt, tail[a + 1]!.pt, head[b]!.pt, head[b + 1]!.pt);
      if (pt) {
        return {
          tail: [...tail.slice(0, a + 1), { pt, centerArcLen: tail[a + 1]!.centerArcLen }],
          head: [{ pt, centerArcLen: head[b]!.centerArcLen }, ...head.slice(b + 1)],
        };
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
  totalCenterArcLen: number,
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
      points: [],
      arcLengths: [],
      centerArcLengths: [],
      loopLen: 0,
      totalCenterArcLen,
      junctionRailArcLens: [],
      subCrossings: [],
    };
  }

  // Build offset samples per span with curvature foldback clamping on concave turns
  const railSpans: RailSample[][] = new Array<RailSample[]>(n);
  for (let i = 0; i < n; i++) {
    const s = spans[i]!;
    const scales = new Array<number>(s.length).fill(1);
    for (let k = 0; k < s.length - 1; k++) {
      const a = s[k]!;
      const b = s[k + 1]!;
      const chordVec = sub(b.pt, a.pt);
      const chord = len(chordVec);
      const dNVec = sub(b.norm, a.norm);
      const dN = len(dNVec);
      if (chord > 1e-12 && dN > 1e-6 && dot(chordVec, scale(dNVec, side)) < 0) {
        if (railOffset * dN > 0.72 * chord) {
          const safeScale = clamp((0.72 * chord) / (railOffset * dN), MIN_OFFSET_SCALE, 1);
          if (safeScale < scales[k]!) scales[k] = safeScale;
          if (safeScale < scales[k + 1]!) scales[k + 1] = safeScale;
        }
      }
    }
    railSpans[i] = s.map((sample, k) => ({
      pt: add(sample.pt, scale(sample.norm, side * railOffset * scales[k]!)),
      centerArcLen: sample.centerArcLen,
    }));
  }

  // Classify junctions and emit outer corner fills / trim inner corners
  const outerExtras: RailSample[][] = Array.from({ length: n }, () => []);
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
    const cArc = j === 0 ? totalCenterArcLen : startOut.centerArcLen;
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
      const turnAngle = Math.acos(cosTheta);
      const miterFactor = cosTheta > -1 + 1e-9 ? 1 / Math.cos(turnAngle * 0.5) : Infinity;
      if (cornerJoin === "miter" && miterFactor <= DEFAULT_MITER_LIMIT) {
        const miterPt = add(corner, scale(add(nIn, nOut), (side * railOffset) / (1 + cosTheta)));
        outerExtras[j] = [{ pt: miterPt, centerArcLen: cArc }];
      } else {
        const vIn = scale(nIn, side);
        const sweepSign = -side;
        const maxStepAngle =
          railOffset > 1e-9
            ? 2 * Math.acos(clamp(1 - chordTolerance / railOffset, -1, 1))
            : Math.PI / 6;
        const steps = clamp(Math.ceil(turnAngle / Math.max(0.05, maxStepAngle)), 2, 24);
        const arcPts: RailSample[] = [];
        for (let k = 1; k < steps; k++) {
          const angle = sweepSign * (k / steps) * turnAngle;
          arcPts.push({
            pt: add(corner, scale(rotate(vIn, angle), railOffset)),
            centerArcLen: cArc,
          });
        }
        outerExtras[j] = arcPts;
      }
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

  // Assemble closed rail polyline and track exact point indices of smooth junctions
  const points: Vec2[] = [];
  const centerArcLengths: number[] = [];
  const junctionPointIndices: number[] = new Array<number>(n).fill(0);

  const pushSample = (sample: RailSample): void => {
    const prev = points[points.length - 1];
    if (prev && isSamePoint(prev, sample.pt)) {
      return;
    }
    points.push(sample.pt);
    centerArcLengths.push(sample.centerArcLen);
  };

  for (let j = 0; j < n; j++) {
    if (j > 0) {
      for (const extra of outerExtras[j]!) {
        pushSample(extra);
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
      pushSample(span[k]!);
    }
  }

  for (const extra of outerExtras[0]!) {
    pushSample(extra);
  }

  while (points.length > 3 && dist(points[0]!, points[points.length - 1]!) <= POINT_DEDUP_EPS) {
    points.pop();
    centerArcLengths.pop();
  }

  const arcLengths: number[] = new Array<number>(points.length);
  if (points.length > 0) {
    arcLengths[0] = 0;
    for (let i = 1; i < points.length; i++) {
      arcLengths[i] = arcLengths[i - 1]! + dist(points[i - 1]!, points[i]!);
    }
  }
  const loopLen =
    points.length > 1 ? arcLengths[points.length - 1]! + dist(points[points.length - 1]!, points[0]!) : 0;

  const junctionRailArcLens = junctionPointIndices.map((idx) =>
    idx < arcLengths.length ? arcLengths[idx]! : 0,
  );

  return {
    strandId: strand.strandId,
    strandIndex,
    side,
    points,
    arcLengths,
    centerArcLengths,
    loopLen,
    totalCenterArcLen,
    junctionRailArcLens,
    subCrossings: [],
  };
}

function findSegmentIndexAtArcLen(arcLengths: readonly number[], s: number): number {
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

function extractWrappedSamples(
  rail: BuiltRailData,
  startS: number,
  endS: number,
): WrappedSample[] {
  const m = rail.points.length;
  const loopLen = rail.loopLen;
  if (m < 2 || loopLen <= 1e-12) {
    return m === 1
      ? [
          {
            pt: rail.points[0]!,
            unwrappedArcLen: startS,
            unwrappedCenterArcLen: rail.centerArcLengths[0] ?? 0,
          },
        ]
      : [];
  }

  const totalSpan = clamp(endS - startS, 0, loopLen * 0.999999);
  const s0 = wrapMod(startS, loopLen);
  let currIdx = findSegmentIndexAtArcLen(rail.arcLengths, s0);
  const totalC = rail.totalCenterArcLen;
  const cWrapEnd = totalC + (rail.centerArcLengths[0] ?? 0);

  const segmentEndArc = (idx: number): number =>
    idx + 1 < m ? rail.arcLengths[idx + 1]! : loopLen;
  const segmentEndCenter = (idx: number): number =>
    idx + 1 < m ? rail.centerArcLengths[idx + 1]! : cWrapEnd;

  const out: WrappedSample[] = [];
  const pushWrapped = (pt: Vec2, unwrappedArcLen: number, unwrappedCenterArcLen: number): void => {
    const prev = out[out.length - 1];
    if (prev && isSamePoint(prev.pt, pt)) {
      return;
    }
    out.push({ pt, unwrappedArcLen, unwrappedCenterArcLen });
  };

  let a0 = rail.arcLengths[currIdx]!;
  let a1 = segmentEndArc(currIdx);
  let c0 = rail.centerArcLengths[currIdx]!;
  let c1 = segmentEndCenter(currIdx);
  let segLen = a1 - a0;
  const frac0 = segLen > 1e-12 ? clamp((s0 - a0) / segLen, 0, 1) : 0;

  let centerWrapOffset = 0;
  pushWrapped(
    lerp(rail.points[currIdx]!, rail.points[(currIdx + 1) % m]!, frac0),
    startS,
    lerpScalar(c0, c1, frac0),
  );

  if (totalSpan <= 1e-12) {
    return out;
  }

  const remFirst = a1 - s0;
  if (totalSpan <= remFirst + 1e-12) {
    const frac1 = segLen > 1e-12 ? clamp((s0 + totalSpan - a0) / segLen, 0, 1) : 0;
    pushWrapped(
      lerp(rail.points[currIdx]!, rail.points[(currIdx + 1) % m]!, frac1),
      startS + totalSpan,
      lerpScalar(c0, c1, frac1),
    );
    return out;
  }

  let accumulated = remFirst;
  if (currIdx === m - 1) {
    centerWrapOffset += totalC;
  }
  currIdx = (currIdx + 1) % m;
  pushWrapped(
    rail.points[currIdx]!,
    startS + accumulated,
    centerWrapOffset + rail.centerArcLengths[currIdx]!,
  );

  while (accumulated < totalSpan - 1e-12) {
    a0 = rail.arcLengths[currIdx]!;
    a1 = segmentEndArc(currIdx);
    c0 = centerWrapOffset + rail.centerArcLengths[currIdx]!;
    c1 = centerWrapOffset + segmentEndCenter(currIdx);
    segLen = a1 - a0;
    const nextIdx = (currIdx + 1) % m;

    if (accumulated + segLen >= totalSpan - 1e-12) {
      const rem = Math.max(0, totalSpan - accumulated);
      const frac = segLen > 1e-12 ? clamp(rem / segLen, 0, 1) : 0;
      pushWrapped(
        lerp(rail.points[currIdx]!, rail.points[nextIdx]!, frac),
        startS + totalSpan,
        lerpScalar(c0, c1, frac),
      );
      break;
    }

    accumulated += segLen;
    if (currIdx === m - 1) {
      centerWrapOffset += totalC;
    }
    currIdx = nextIdx;
    pushWrapped(
      rail.points[currIdx]!,
      startS + accumulated,
      centerWrapOffset + rail.centerArcLengths[currIdx]!,
    );
  }

  return out;
}

interface SubIntersectionHit {
  readonly point: Vec2;
  readonly arcLenA: number;
  readonly centerArcLenA: number;
  readonly arcLenB: number;
  readonly centerArcLenB: number;
  readonly sinCross: number;
}

function closestSampleOnPolyline(
  target: Vec2,
  poly: readonly WrappedSample[],
  loopLen: number,
  totalCenterArcLen: number,
): { point: Vec2; arcLen: number; centerArcLen: number; tan: Vec2 } {
  let bestDistSq = Infinity;
  let bestIdx = 0;
  let bestT = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i]!.pt;
    const b = poly[i + 1]!.pt;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const apx = target.x - a.x;
    const apy = target.y - a.y;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq > 1e-24 ? clamp((apx * abx + apy * aby) / lenSq, 0, 1) : 0;
    const dx = apx - abx * t;
    const dy = apy - aby * t;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
    }
  }

  const s0 = poly[bestIdx]!;
  const s1 = poly[bestIdx + 1] ?? s0;
  const segVec = sub(s1.pt, s0.pt);
  const segLen = len(segVec);
  return {
    point: lerp(s0.pt, s1.pt, bestT),
    arcLen: wrapMod(lerpScalar(s0.unwrappedArcLen, s1.unwrappedArcLen, bestT), loopLen),
    centerArcLen: wrapMod(
      lerpScalar(s0.unwrappedCenterArcLen, s1.unwrappedCenterArcLen, bestT),
      totalCenterArcLen,
    ),
    tan: segLen > 1e-12 ? scale(segVec, 1 / segLen) : { x: 1, y: 0 },
  };
}

function intersectRailWindows(
  railA: BuiltRailData,
  railB: BuiltRailData,
  winA: readonly WrappedSample[],
  winB: readonly WrappedSample[],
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
          arcLenA: wrapMod(lerpScalar(a0.unwrappedArcLen, a1.unwrappedArcLen, tA), railA.loopLen),
          centerArcLenA: wrapMod(
            lerpScalar(a0.unwrappedCenterArcLen, a1.unwrappedCenterArcLen, tA),
            railA.totalCenterArcLen,
          ),
          arcLenB: wrapMod(lerpScalar(b0.unwrappedArcLen, b1.unwrappedArcLen, tB), railB.loopLen),
          centerArcLenB: wrapMod(
            lerpScalar(b0.unwrappedCenterArcLen, b1.unwrappedCenterArcLen, tB),
            railB.totalCenterArcLen,
          ),
          sinCross: sinC > 1e-6 ? sinC : fallbackSinCross,
        };
      }
    }
  }

  if (bestHit) {
    return bestHit;
  }

  const projA = closestSampleOnPolyline(
    analyticalPt,
    winA,
    railA.loopLen,
    railA.totalCenterArcLen,
  );
  const projB = closestSampleOnPolyline(
    analyticalPt,
    winB,
    railB.loopLen,
    railB.totalCenterArcLen,
  );
  const sinC = Math.abs(cross(projA.tan, projB.tan));
  return {
    point: lerp(projA.point, projB.point, 0.5),
    arcLenA: projA.arcLen,
    centerArcLenA: projA.centerArcLen,
    arcLenB: projB.arcLen,
    centerArcLenB: projB.centerArcLen,
    sinCross: sinC > 1e-6 ? sinC : fallbackSinCross,
  };
}

function buildPassageWindows(
  passagesByStrand: ReadonlyMap<string, readonly { junctionIdx: number; crossingIndex: number }[]>,
  builtByStrandAndSide: ReadonlyMap<string, readonly [BuiltRailData, BuiltRailData]>,
  railOffset: number,
  ribbonWidth: number,
  minSinCrossByCrossing: readonly number[],
): Map<string, { backReach: number; fwdReach: number; railArcLen: number }> {
  const windows = new Map<string, { backReach: number; fwdReach: number; railArcLen: number }>();

  for (const [strandId, passages] of passagesByStrand) {
    const railPair = builtByStrandAndSide.get(strandId);
    if (!railPair || passages.length === 0) continue;

    for (const rail of railPair) {
      const sorted: CrossingPassage[] = passages
        .map((p) => ({
          junctionIdx: p.junctionIdx,
          crossingIndex: p.crossingIndex,
          railArcLen: rail.junctionRailArcLens[p.junctionIdx] ?? 0,
        }))
        .sort((a, b) => a.railArcLen - b.railArcLen);

      const count = sorted.length;
      for (let i = 0; i < count; i++) {
        const curr = sorted[i]!;
        const prev = sorted[(i - 1 + count) % count]!;
        const next = sorted[(i + 1) % count]!;
        let prevDist = wrapMod(curr.railArcLen - prev.railArcLen, rail.loopLen);
        let nextDist = wrapMod(next.railArcLen - curr.railArcLen, rail.loopLen);
        if (prevDist <= 1e-9) prevDist = rail.loopLen;
        if (nextDist <= 1e-9) nextDist = rail.loopLen;

        const sinC = Math.max(0.25, minSinCrossByCrossing[curr.crossingIndex] ?? 0.5);
        const baseReach = Math.max((4 * railOffset) / sinC, 2 * ribbonWidth);
        windows.set(`${strandId}:${rail.side}:${curr.junctionIdx}`, {
          backReach: Math.min(baseReach, 0.48 * prevDist),
          fwdReach: Math.min(baseReach, 0.48 * nextDist),
          railArcLen: curr.railArcLen,
        });
      }
    }
  }

  return windows;
}

/** Arc length along the over-rail, each side of the crossing, that a halo needs to cut both edges of the under-rail. */
function measureCutReach(
  over: MutableSubCrossing,
  under: MutableSubCrossing,
  railHalfWidth: number,
  haloHalfWidth: number,
): { prev: number; next: number } {
  const span = 3 * haloHalfWidth;
  const { loopLen, totalCenterArcLen } = over.rail;
  const overWindow = extractWrappedSamples(over.rail, over.arcLen - span, over.arcLen + span);
  const underWindow = extractWrappedSamples(under.rail, under.arcLen - span, under.arcLen + span);
  let prev = 0;
  let next = 0;

  const bandHalfWidth = 1.1 * haloHalfWidth;
  for (const step of RAIL_SIDES) {
    const outward = underWindow.filter((s) => step * (s.unwrappedArcLen - under.arcLen) > 0);
    if (step === -1) outward.reverse();
    let from = under.point;
    for (const { pt } of outward) {
      const edge = scale(perp(normalize(sub(pt, from))), railHalfWidth);
      from = pt;
      let inBand = false;
      for (const side of RAIL_SIDES) {
        const edgePoint = add(pt, scale(edge, side));
        const hit = closestSampleOnPolyline(edgePoint, overWindow, loopLen, totalCenterArcLen);
        if (dist(hit.point, edgePoint) > bandHalfWidth) continue;
        inBand = true;
        const after = wrapMod(hit.arcLen - over.arcLen, loopLen);
        if (after <= loopLen / 2) {
          next = Math.max(next, after);
        } else {
          prev = Math.max(prev, loopLen - after);
        }
      }
      if (!inBand) break;
    }
  }
  return { prev, next };
}

function findAdjacentUnderSubCrossing(
  subs: readonly MutableSubCrossing[],
  startIndex: number,
  step: 1 | -1,
): MutableSubCrossing {
  const m = subs.length;
  for (let offset = 1; offset <= m; offset++) {
    const idx = (startIndex + step * offset + m) % m;
    if (subs[idx]!.parity === "under") {
      return subs[idx]!;
    }
  }
  return subs[startIndex]!;
}

/**
 * Build interlaced left/right border rail geometry, sub-crossings, and over-bridges for `geometry`.
 */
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
    const { spans, totalCenterArcLen } = flattenStrandSpans(strand, chordTolerance);
    const plusData = buildRailForStrandSide(
      strand,
      strandIdx,
      1,
      spans,
      totalCenterArcLen,
      metrics.railOffset,
      stroke.cornerJoin,
      chordTolerance,
    );
    const minusData = buildRailForStrandSide(
      strand,
      strandIdx,
      -1,
      spans,
      totalCenterArcLen,
      metrics.railOffset,
      stroke.cornerJoin,
      chordTolerance,
    );
    builtByStrandAndSide.set(strand.strandId, [plusData, minusData]);
    builtRails.push(plusData, minusData);
  }

  const resolvedCrossings = resolveBridgeSegmentIndices(geometry, options?.topology);
  const passagesByStrand = new Map<string, { junctionIdx: number; crossingIndex: number }[]>();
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
  const minSinCrossByCrossing: number[] = [];

  const registerPassage = (strandId: string, junctionIdx: number, crossingIndex: number): void => {
    const key = passageKey(strandId, junctionIdx);
    if (seenPassages.has(key)) {
      return;
    }
    seenPassages.add(key);
    const list = passagesByStrand.get(strandId) ?? [];
    list.push({ junctionIdx, crossingIndex });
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

    registerPassage(overStrand.strandId, overJunctionIdx, cIdx);
    registerPassage(underStrand.strandId, underJunctionIdx, cIdx);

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
    minSinCrossByCrossing.push(sinCross);
  }

  const passageWindows = buildPassageWindows(
    passagesByStrand,
    builtByStrandAndSide,
    metrics.railOffset,
    geometry.params.ribbonWidth,
    minSinCrossByCrossing,
  );

  // Extract wrapped local rail windows once per (strand, side, junctionIdx)
  const cachedWindows = new Map<string, WrappedSample[]>();
  const getWindow = (rail: BuiltRailData, junctionIdx: number): WrappedSample[] => {
    const key = `${rail.strandId}:${rail.side}:${junctionIdx}`;
    let win = cachedWindows.get(key);
    if (!win) {
      const bounds = passageWindows.get(key)!;
      win = extractWrappedSamples(
        rail,
        bounds.railArcLen - bounds.backReach,
        bounds.railArcLen + bounds.fwdReach,
      );
      cachedWindows.set(key, win);
    }
    return win;
  };

  const overUnderPairs: { over: MutableSubCrossing; under: MutableSubCrossing }[] = [];

  for (const meta of crossingMeta) {
    const pairA = builtByStrandAndSide.get(meta.overStrandId)!;
    const pairB = builtByStrandAndSide.get(meta.underStrandId)!;
    const crossAB = cross(meta.tA, meta.tB);

    for (const sA of RAIL_SIDES) {
      const railA = sA === 1 ? pairA[0] : pairA[1];
      const winA = getWindow(railA, meta.overJunctionIdx);
      const lineAPt = add(meta.crossingPoint, scale(meta.nA, sA * metrics.railOffset));

      for (const sB of RAIL_SIDES) {
        const railB = sB === 1 ? pairB[0] : pairB[1];
        const winB = getWindow(railB, meta.underJunctionIdx);
        const lineBPt = add(meta.crossingPoint, scale(meta.nB, sB * metrics.railOffset));
        const analyticalPt =
          lineLineIntersection(lineAPt, add(lineAPt, meta.tA), lineBPt, add(lineBPt, meta.tB)) ??
          meta.crossingPoint;

        const hit = intersectRailWindows(
          railA,
          railB,
          winA,
          winB,
          analyticalPt,
          meta.sinCross,
        );

        const railAIsOver = Math.abs(crossAB) > 1e-9 ? sA * sB * crossAB > 0 : sA * sB > 0;
        const subA: MutableSubCrossing = {
          edgeId: meta.edgeId,
          crossingIndex: meta.crossingIndex,
          point: hit.point,
          arcLen: hit.arcLenA,
          centerArcLen: hit.centerArcLenA,
          parity: railAIsOver ? "over" : "under",
          sinCross: hit.sinCross,
          rail: railA,
          indexInRail: 0,
        };
        const subB: MutableSubCrossing = {
          edgeId: meta.edgeId,
          crossingIndex: meta.crossingIndex,
          point: hit.point,
          arcLen: hit.arcLenB,
          centerArcLen: hit.centerArcLenB,
          parity: railAIsOver ? "under" : "over",
          sinCross: hit.sinCross,
          rail: railB,
          indexInRail: 0,
        };
        subA.partner = subB;
        subB.partner = subA;
        railA.subCrossings.push(subA);
        railB.subCrossings.push(subB);
        overUnderPairs.push(
          railAIsOver ? { over: subA, under: subB } : { over: subB, under: subA },
        );
      }
    }
  }

  // Sort sub-crossings along every rail before computing cyclic neighbor distances for bridges
  for (const rail of builtRails) {
    rail.subCrossings.sort((a, b) => a.arcLen - b.arcLen);
    for (let i = 0; i < rail.subCrossings.length; i++) {
      rail.subCrossings[i]!.indexInRail = i;
    }
  }

  const bridges: InterlacedRailBridge[] = [];
  for (const { over, under } of overUnderPairs) {
    const overRail = over.rail;
    const subs = overRail.subCrossings;
    const prevUnder = findAdjacentUnderSubCrossing(subs, over.indexInRail, -1);
    const nextUnder = findAdjacentUnderSubCrossing(subs, over.indexInRail, 1);

    let distPrev = wrapMod(over.arcLen - prevUnder.arcLen, overRail.loopLen);
    let distNext = wrapMod(nextUnder.arcLen - over.arcLen, overRail.loopLen);
    if (distPrev <= 1e-9) distPrev = overRail.loopLen;
    if (distNext <= 1e-9) distNext = overRail.loopLen;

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
    const bridgeSamples = extractWrappedSamples(
      overRail,
      over.arcLen - reachPrev,
      over.arcLen + reachNext,
    );

    const bridgeIdx = bridges.length;
      over.bridgeIndex = bridgeIdx;
      under.otherBridgeIndex = bridgeIdx;

    bridges.push({
      edgeId: over.edgeId,
      crossingIndex: over.crossingIndex,
      overStrandId: overRail.strandId,
      overStrandIndex: overRail.strandIndex,
      overSide: overRail.side,
      underStrandId: under.rail.strandId,
      underSide: under.rail.side,
      crossingPoint: over.point,
      points: bridgeSamples.map((s) => s.pt),
    });
  }

  const rails: InterlacedRailCurve[] = builtRails.map((r) => ({
    strandId: r.strandId,
    strandIndex: r.strandIndex,
    side: r.side,
    points: r.points,
    arcLengths: r.arcLengths,
    centerArcLengths: r.centerArcLengths,
    subCrossings: r.subCrossings.map((s) => {
      const base: InterlacedRailSubCrossing = {
        edgeId: s.edgeId,
        crossingIndex: s.crossingIndex,
        point: s.point,
        arcLen: s.arcLen,
        centerArcLen: s.centerArcLen,
        parity: s.parity,
        sinCross: s.sinCross,
        ...(s.bridgeIndex !== undefined ? { bridgeIndex: s.bridgeIndex } : {}),
        ...(s.otherBridgeIndex !== undefined ? { otherBridgeIndex: s.otherBridgeIndex } : {}),
      };
      return base;
    }),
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
