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
  widthScaleAt,
} from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { computeRailMetrics, DEFAULT_MITER_LIMIT, resolveRibbonStrokeStyle } from "../style/index.ts";
import type { CornerJoin, RailMetrics } from "../style/index.ts";
import { buildEarLine, hasEar, sampleEar } from "./catsEar.ts";
import type { EarSegment } from "./catsEar.ts";
import { resolveBridgeSegmentIndices } from "./crossingLookup.ts";
import { cutFolds } from "./cutFolds.ts";
import { buildArcLengthLoop, sampleArcRange, wrapArcLen } from "./railSampling.ts";
import type { ArcLengthLoop, ArcSample } from "./railSampling.ts";
import { ribbonPoint } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";
import { trimInnerLegs } from "./trimInnerLegs.ts";
import type { InnerEnd } from "./trimInnerLegs.ts";
import type { KnotGeometry } from "./types.ts";

export type RailSide = 1 | -1;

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
  readonly points: readonly RibbonPoint[];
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
  readonly widthScale?: number;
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
  readonly widthScale: number;
  /** Width scale of the rail it crosses. */
  readonly otherWidthScale: number;
}

interface Passage {
  readonly junctionIdx: number;
  readonly sinCross: number;
  /** The larger width scale of the two strands that cross here. */
  readonly widthScale: number;
}

const MAX_FLATTEN_DEPTH = 14;
const CORNER_COS_THRESHOLD = 1 - 1e-4;
const POINT_DEDUP_EPS = 1e-9;
const INTERSECTION_EPS = 1e-6;
const DISJOINT_BOX_PAD = 1e-3;
/** How far from a fold in a rail its two sides may meet, in multiples of the rail offset. */
const MAX_FOLD_REACH = 12;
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

/** Distance forward along the rail from one arc length to another; a whole lap when they coincide on closed rails. */
function arcAhead(rail: ArcLengthLoop, from: number, to: number): number {
  if (!rail.closed) {
    return Math.max(0, to - from);
  }
  const ahead = wrapArcLen(to - from, rail.loopLen);
  return ahead <= 1e-9 ? rail.loopLen : ahead;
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
      const sample = { pt: evalCubicBezier(seg, t), tan: lastValidTan, norm: perp(lastValidTan) };
      return seg.taper ? { ...sample, widthScale: widthScaleAt(seg, t) } : sample;
    });
  });
}

/** Points that fill the gap between the offsets on the outside of a corner: one miter tip or an arc. */
export function buildOuterCorner(
  corner: Vec2,
  before: Pick<CenterSample, "tan" | "norm">,
  after: Pick<CenterSample, "tan" | "norm">,
  offset: number,
  cornerJoin: CornerJoin,
  chordTolerance: number,
  miterLimit: number = DEFAULT_MITER_LIMIT,
): Vec2[] {
  const cosTheta = clamp(dot(before.tan, after.tan), -1, 1);
  const turnAngle = Math.acos(cosTheta);
  const miterFactor = cosTheta > -1 + 1e-9 ? 1 / Math.cos(turnAngle * 0.5) : Infinity;
  if (cornerJoin === "miter" && miterFactor <= miterLimit) {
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

function isInnerSide(
  side: RailSide,
  spanIn: readonly CenterSample[],
  spanOut: readonly CenterSample[],
): boolean {
  const endIn = spanIn[spanIn.length - 1]!;
  const turn = cross(endIn.tan, spanOut[0]!.tan);
  if (Math.abs(turn) > 1e-6) {
    return side * turn > 0;
  }
  const across = sub(spanOut[1]!.pt, spanIn[spanIn.length - 2]!.pt);
  return dot(across, scale(endIn.norm, side)) >= 0;
}

/** The rail whose outer edge is the sharpened outline along `segment`. */
function buildEarRail(segment: EarSegment, railOffset: number, railHalfWidth: number, chordTolerance: number): RibbonPoint[] {
  const halfWidth = railOffset + railHalfWidth;
  const params = sampleEar(segment, halfWidth, chordTolerance);
  const line = buildEarLine(segment, params, halfWidth, (widthScale) => railHalfWidth * widthScale);
  const tip = line.indexOf[line.tipSample]!;
  return line.points.map((pt, i) => {
    const sample = i === tip ? line.tipSample : line.indexOf.indexOf(i);
    const point = ribbonPoint(pt, segment.taper && widthScaleAt(segment, params[sample]!));
    return i === tip ? { ...point, isTip: true } : point;
  });
}

function buildRailForStrandSide(
  strand: StrandCurve,
  strandIndex: number,
  side: RailSide,
  spans: readonly (readonly CenterSample[])[],
  { railOffset, railHalfWidth }: RailMetrics,
  cornerJoin: CornerJoin,
  chordTolerance: number,
): BuiltRailData {
  const offsetAt = ({ widthScale = 1 }: CenterSample): number => side * railOffset * widthScale;
  const points: RibbonPoint[] = [];
  // The plain offset runs backward inside bends tighter than the offset, and across the inside of corners.
  const folds: boolean[] = [];
  const pushPoint = (pt: RibbonPoint, isFold = false): void => {
    const last = points.length - 1;
    if (last >= 0 && isSamePoint(points[last]!, pt)) return;
    if (last >= 0) folds[last] = isFold;
    points.push(pt);
    folds.push(false);
  };
  const offsetPoint = (sample: CenterSample): RibbonPoint =>
    ribbonPoint(add(sample.pt, scale(sample.norm, offsetAt(sample))), sample.widthScale);

  const corners = spans.map((span, j) => {
    if (j === 0 && !strand.closed) return null;
    const spanIn = spans[(j - 1 + spans.length) % spans.length]!;
    const before = spanIn[spanIn.length - 1]!;
    const after = span[0]!;
    if (dot(before.tan, after.tan) >= CORNER_COS_THRESHOLD) return null;
    const isInner = isInnerSide(side, spanIn, span);
    return {
      isInner,
      fill: isInner
        ? []
        : buildOuterCorner(after.pt, before, after, offsetAt(after), cornerJoin, chordTolerance).map((pt) =>
            ribbonPoint(pt, after.widthScale),
          ),
    };
  });
  const junctionPoints = spans.map((span, j) => {
    const corner = corners[j] ?? null;
    if (j === 0 || corner) {
      if (j > 0) corner?.fill.forEach((pt) => pushPoint(pt));
      pushPoint(offsetPoint(span[0]!), corner?.isInner);
    }
    const junction = points.length - 1;
    const segment = strand.segments[j]!;
    if (hasEar(segment) && segment.ear.side === side) {
      buildEarRail(segment, railOffset, railHalfWidth, chordTolerance).forEach((pt) => pushPoint(pt));
      return junction;
    }
    for (let k = 1; k < span.length; k++) {
      const railChord = sub(offsetPoint(span[k]!), offsetPoint(span[k - 1]!));
      pushPoint(offsetPoint(span[k]!), dot(railChord, sub(span[k]!.pt, span[k - 1]!.pt)) < 0);
    }
    return junction;
  });
  corners[0]?.fill.forEach((pt) => pushPoint(pt));
  if (strand.closed && points.length > 3 && isSamePoint(points[0]!, points[points.length - 1]!)) {
    points.pop();
    folds.pop();
  } else if (corners[0]?.isInner) {
    folds[folds.length - 1] = true;
  }

  const widest = points.reduce((max, { widthScale = 1 }) => Math.max(max, widthScale), 1);
  const maxReach = MAX_FOLD_REACH * railOffset * widest;

  const innerEnd = (j: number, sample: CenterSample): InnerEnd | null => {
    const fold = (junctionPoints[j] ?? 0) - 1;
    if (strand.closed || !corners[j]?.isInner || !folds[fold]) return null;
    return { fold, toInnerEdge: scale(sample.norm, side * railHalfWidth * (sample.widthScale ?? 1)) };
  };
  const trimmed = trimInnerLegs(
    { points, folds, closed: strand.closed },
    innerEnd(1, spans[0]![0]!),
    innerEnd(spans.length - 1, spans[spans.length - 1]!.at(-1)!),
    maxReach,
  );
  const cut = cutFolds(trimmed, maxReach);
  const loop = buildArcLengthLoop(cut.points, strand.closed);
  return {
    strandId: strand.strandId,
    strandIndex,
    side,
    ...loop,
    junctionRailArcLens: junctionPoints.map((i) => loop.arcLengths[cut.indexOf[trimmed.indexOf[i % points.length]!]!]!),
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
        const sinC = Math.max(0.25, curr.sinCross);
        const baseReach = Math.max((4 * railOffset) / sinC, 2 * ribbonWidth) * curr.widthScale;
        let backReach: number;
        let fwdReach: number;
        if (rail.closed) {
          const prev = sorted[(i - 1 + count) % count]!;
          const next = sorted[(i + 1) % count]!;
          backReach = Math.min(baseReach, 0.48 * arcAhead(rail, prev.arcLen, curr.arcLen));
          fwdReach = Math.min(baseReach, 0.48 * arcAhead(rail, curr.arcLen, next.arcLen));
        } else {
          const backLimit = i > 0 ? 0.48 * (curr.arcLen - sorted[i - 1]!.arcLen) : curr.arcLen;
          const fwdLimit = i + 1 < count ? 0.48 * (sorted[i + 1]!.arcLen - curr.arcLen) : rail.loopLen - curr.arcLen;
          backReach = Math.min(baseReach, backLimit);
          fwdReach = Math.min(baseReach, fwdLimit);
        }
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
  const span = 3 * haloHalfWidth * Math.max(1, under.widthScale / over.widthScale);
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
      const edge = scale(perp(normalize(sub(pt, from))), railHalfWidth * (pt.widthScale ?? 1));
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
  closed: boolean,
): SubCrossingOnRail | null {
  const m = subs.length;
  if (!closed) {
    for (let idx = startIndex + step; idx >= 0 && idx < m; idx += step) {
      if (subs[idx]!.parity === "under") {
        return subs[idx]!;
      }
    }
    return null;
  }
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

  const metricsAt = (widthScale: number): RailMetrics =>
    computeRailMetrics(geometry.params.ribbonWidth * widthScale, stroke.doubleGapRatio, geometry.params.crossingGap);
  const metrics = metricsAt(1);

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
      metrics,
      stroke.cornerJoin,
      chordTolerance,
    );
    const minusData = buildRailForStrandSide(
      strand,
      strandIdx,
      -1,
      spans,
      metrics,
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
    readonly overScale: number;
    readonly underScale: number;
  }[] = [];

  const registerPassage = (strandId: string, junctionIdx: number, sinCross: number, widthScale: number): void => {
    const key = passageKey(strandId, junctionIdx);
    if (seenPassages.has(key)) {
      return;
    }
    seenPassages.add(key);
    const list = passagesByStrand.get(strandId) ?? [];
    list.push({ junctionIdx, sinCross, widthScale });
    passagesByStrand.set(strandId, list);
  };

  for (let cIdx = 0; cIdx < resolvedCrossings.length; cIdx++) {
    const entry = resolvedCrossings[cIdx]!;
    const { bridge, overStrand, underStrand, overSegmentIndex, underSegmentIndex } = entry;
    if (!overStrand || !underStrand || overSegmentIndex < 0 || underSegmentIndex < 0) {
      throw new Error(`Unable to resolve segment indices for crossing "${bridge.edgeId}"`);
    }

    const overJunctionIdx = overStrand.closed
      ? (overSegmentIndex + 1) % overStrand.segments.length
      : overSegmentIndex + 1;
    const underJunctionIdx = underStrand.closed
      ? (underSegmentIndex + 1) % underStrand.segments.length
      : underSegmentIndex + 1;
    const tA = cubicBezierTangent(overStrand.segments[overSegmentIndex]!, 1);
    const tB = cubicBezierTangent(underStrand.segments[underSegmentIndex]!, 1);
    const sinCross = Math.abs(cross(tA, tB));

    const overScale = widthScaleAt(overStrand.segments[overSegmentIndex]!, 1);
    const underScale = widthScaleAt(underStrand.segments[underSegmentIndex]!, 1);
    const largerScale = Math.max(overScale, underScale);

    registerPassage(overStrand.strandId, overJunctionIdx, sinCross, largerScale);
    registerPassage(underStrand.strandId, underJunctionIdx, sinCross, largerScale);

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
      overScale,
      underScale,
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
      const lineAPt = add(meta.crossingPoint, scale(meta.nA, sA * metrics.railOffset * meta.overScale));

      for (const sB of RAIL_SIDES) {
        const railB = sB === 1 ? pairB[0] : pairB[1];
        const winB = passageWindows.get(windowKey(railB, meta.underJunctionIdx))!;
        const lineBPt = add(meta.crossingPoint, scale(meta.nB, sB * metrics.railOffset * meta.underScale));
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
          arcLen: railA.closed ? wrapArcLen(hit.arcLenA, railA.loopLen) : clamp(hit.arcLenA, 0, railA.loopLen),
          parity: railAIsOver ? "over" : "under",
          rail: railA,
          widthScale: meta.overScale,
          otherWidthScale: meta.underScale,
        };
        const subB: SubCrossingOnRail = {
          ...shared,
          arcLen: railB.closed ? wrapArcLen(hit.arcLenB, railB.loopLen) : clamp(hit.arcLenB, 0, railB.loopLen),
          parity: railAIsOver ? "under" : "over",
          rail: railB,
          widthScale: meta.underScale,
          otherWidthScale: meta.overScale,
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
    const prevUnder = findAdjacentUnderSubCrossing(subs, overIndex, -1, overRail.closed);
    const nextUnder = findAdjacentUnderSubCrossing(subs, overIndex, 1, overRail.closed);

    const sinC = Math.max(0.25, over.sinCross);
    const minCover = (metrics.railHalfWidth * under.widthScale) / sinC;
    const haloHalfWidthAt = (widthScale: number): number => {
      const { railHalfWidth, effectiveGap } = metricsAt(widthScale);
      return railHalfWidth + effectiveGap;
    };
    const haloHalfWidth = haloHalfWidthAt(over.widthScale);
    const cutReach = measureCutReach(over, under, metrics.railHalfWidth, haloHalfWidth);
    const coverReach = Math.max(haloHalfWidth, haloHalfWidthAt(under.widthScale)) / sinC;
    const safeReach = (d: number, neighbor: SubCrossingOnRail, cut: number): number => {
      const desiredReach = Math.max(coverReach, cut);
      const neighborHalo = haloHalfWidthAt(neighbor.otherWidthScale) / Math.max(0.25, neighbor.sinCross);
      const clearBeforeNeighborHalo = d - neighborHalo;
      const safeMax =
        clearBeforeNeighborHalo > minCover
          ? 0.5 * (minCover + clearBeforeNeighborHalo)
          : d * 0.5;
      return Math.min(desiredReach, safeMax);
    };

    const reachPrev = prevUnder
      ? safeReach(arcAhead(overRail, prevUnder.arcLen, over.arcLen), prevUnder, cutReach.prev)
      : Math.min(Math.max(coverReach, cutReach.prev), over.arcLen);
    const reachNext = nextUnder
      ? safeReach(arcAhead(overRail, over.arcLen, nextUnder.arcLen), nextUnder, cutReach.next)
      : Math.min(Math.max(coverReach, cutReach.next), overRail.loopLen - over.arcLen);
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
    subCrossings: rail.subCrossings.map(
      ({ rail: _rail, widthScale: _scale, otherWidthScale: _otherScale, ...subCrossing }) => subCrossing,
    ),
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
