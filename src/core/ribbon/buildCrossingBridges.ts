import { hasAutoCrossingAngles, resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams, StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  add,
  approxCubicBezierLength,
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  perp,
  pointToSegmentDistance,
  reverseCubicBezier,
  scale,
  segmentSegmentIntersection,
  splitCubicBezier,
  sub,
  widthScaleAt,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { stepCount, stepEndSegmentIndex, stepSegments } from "./crossingLookup.ts";
import type { CrossingBridge } from "./types.ts";

const MIN_BRIDGE_FRACTION = 1e-3;
const MAX_BRIDGE_FRACTION = 0.45;
/** Automatic crossing angles can be shallow on short steps, where a bridge needs nearly all of its half to clear. */
const MAX_AUTO_BRIDGE_FRACTION = 0.49;
const FALLBACK_BRIDGE_FRACTION = 0.35;
const CLEARING_STEPS = 16;
const UNDER_SAMPLES = 32;
/** A cut this close past a bend, relative to the run before it, is made at the bend. */
const BEND_SNAP_RATIO = 1e-6;

function clampFraction(value: number): number {
  return Math.min(MAX_BRIDGE_FRACTION, Math.max(MIN_BRIDGE_FRACTION, value));
}

interface BridgePolicy {
  /** Bridge length on each side of a crossing, before any clearing. */
  readonly halfLength: number;
  readonly clearsUnder: boolean;
  readonly maxClearingFraction: number;
  /** Clear the under-strand on both sides of the crossing, not only on the side each half runs along. */
  readonly clearsBothSides: boolean;
}

function resolveBridgePolicy(params: RibbonParams, overScale: number, underScale: number): BridgePolicy {
  const underWidth = params.ribbonWidth * underScale;
  const squareHalfLength = (params.ribbonWidth * (overScale + underScale)) / 2 + params.crossingGap;
  if (hasAutoCrossingAngles(params)) {
    return {
      halfLength: squareHalfLength,
      clearsUnder: true,
      maxClearingFraction: MAX_AUTO_BRIDGE_FRACTION,
      // An automatic direction can turn the curve to a wall back across the crossing, beside either half.
      clearsBothSides: true,
    };
  }
  const thetaRad = (params.weaveAngleDeg * Math.PI) / 180;
  const sinCross = Math.max(0.25, Math.abs(Math.sin(2 * thetaRad)));
  return {
    halfLength: Math.max(squareHalfLength, (underWidth * 0.5) / sinCross + params.crossingGap),
    // Smoothing can make a crossing shallower than the weave angle the half length assumes, and straight strands
    // do not curve away from each other. Neither does the half length know how the widths change along them.
    clearsUnder:
      params.smoothing > 0 || params.strandStyle === "straight" || overScale !== 1 || underScale !== 1,
    maxClearingFraction: MAX_BRIDGE_FRACTION,
    clearsBothSides: false,
  };
}

/** A strand step's segments; more than one when the step bends. */
type StepPath = readonly CubicBezier[];

function reversePath(path: StepPath): StepPath {
  return path.map(reverseCubicBezier).reverse();
}

function pathLength(path: StepPath): number {
  return path.reduce((total, segment) => total + approxCubicBezierLength(segment), 0);
}

/** Segment and parameter at `fraction` of `path`: by parameter along a single segment, by length across a bend. */
function locateOnPath(path: StepPath, fraction: number): { index: number; t: number } {
  const last = path.length - 1;
  if (last === 0) {
    return { index: 0, t: fraction };
  }
  let remaining = fraction * pathLength(path);
  for (let index = 0; index < last; index++) {
    const segmentLength = approxCubicBezierLength(path[index]!);
    if (remaining <= segmentLength * (1 + BEND_SNAP_RATIO)) {
      return { index, t: Math.min(1, remaining / segmentLength) };
    }
    remaining -= segmentLength;
  }
  return { index: last, t: Math.min(1, remaining / approxCubicBezierLength(path[last]!)) };
}

function takePathStart(path: StepPath, fraction: number): StepPath {
  const { index, t } = locateOnPath(path, fraction);
  return [...path.slice(0, index), splitCubicBezier(path[index]!, t).left];
}

function takePathEnd(path: StepPath, fraction: number): StepPath {
  const fromEnd = locateOnPath(reversePath(path), fraction);
  const index = path.length - 1 - fromEnd.index;
  return [splitCubicBezier(path[index]!, 1 - fromEnd.t).right, ...path.slice(index + 1)];
}

function segmentsWithin(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2, distance: number): boolean {
  return (
    pointToSegmentDistance(a0, b0, b1) < distance ||
    pointToSegmentDistance(a1, b0, b1) < distance ||
    pointToSegmentDistance(b0, a0, a1) < distance ||
    pointToSegmentDistance(b1, a0, a1) < distance ||
    segmentSegmentIntersection(a0, a1, b0, b1) !== null
  );
}

/** Share of `over`, at least `minFraction`, whose square-cut halo end is off the under-ribbon; both paths start at the crossing. */
function clearingFraction(
  over: StepPath,
  under: StepPath,
  minFraction: number,
  maxFraction: number,
  params: RibbonParams,
): number {
  const halfWidth = params.ribbonWidth / 2;
  const underPoints = under.flatMap((segment) =>
    Array.from({ length: UNDER_SAMPLES + 1 }, (_, k) => {
      const t = k / UNDER_SAMPLES;
      return { p: evalCubicBezier(segment, t), underHalfWidth: halfWidth * widthScaleAt(segment, t) };
    }),
  );
  for (let k = 0; k < CLEARING_STEPS; k++) {
    const fraction = minFraction + ((maxFraction - minFraction) * k) / CLEARING_STEPS;
    const { index, t } = locateOnPath(over, fraction);
    const end = evalCubicBezier(over[index]!, t);
    const haloHalfWidth = halfWidth * widthScaleAt(over[index]!, t) + params.crossingGap;
    const toCorner = scale(perp(cubicBezierTangent(over[index]!, t)), haloHalfWidth);
    const cornerA = add(end, toCorner);
    const cornerB = sub(end, toCorner);
    const overlaps = underPoints.some(({ p, underHalfWidth }, i) => {
      const prev = underPoints[i - 1]?.p ?? p;
      const isNear = dist(end, p) < haloHalfWidth + underHalfWidth + dist(prev, p);
      return isNear && segmentsWithin(cornerA, cornerB, prev, p, underHalfWidth);
    });
    if (!overlaps) {
      return fraction;
    }
  }
  return maxFraction;
}

/** The steps of `strand` that end and start at the crossing closing step `stepIndex`. */
function stepsAround(strand: StrandCurve, stepIndex: number): readonly [StepPath, StepPath] {
  const nextIdx = strand.closed ? (stepIndex + 1) % stepCount(strand) : stepIndex + 1;
  return [stepSegments(strand, stepIndex), stepSegments(strand, nextIdx)];
}

/**
 * Extract one short over-pass bridge (`inSegment` + `outSegment`) per crossing
 * by splitting the over-strand's incoming and outgoing steps via de Casteljau.
 */
export function buildCrossingBridges(
  topology: KnotTopology,
  strandCurves: readonly StrandCurve[],
  params?: Partial<RibbonParams>,
): CrossingBridge[] {
  const resolved = resolveRibbonParams(params);
  if (topology.crossings.length === 0) {
    return [];
  }

  const curveById = new Map<string, StrandCurve>();
  for (const curve of strandCurves) {
    curveById.set(curve.strandId, curve);
  }

  const bridges: CrossingBridge[] = [];

  for (const crossing of topology.crossings) {
    const overCurve = curveById.get(crossing.overStrandId);
    if (!overCurve || overCurve.segments.length === 0) {
      throw new Error(`Missing strand curve for over-strand "${crossing.overStrandId}"`);
    }

    const segCount = overCurve.segments.length;
    const segIdx = stepEndSegmentIndex(overCurve, crossing.overStepIndex);
    if (segIdx < 0 || segIdx >= segCount) {
      throw new Error(
        `Invalid overStepIndex ${crossing.overStepIndex} for strand "${crossing.overStrandId}"`,
      );
    }

    const [overIn, overOut] = stepsAround(overCurve, crossing.overStepIndex);
    const underCurve = curveById.get(crossing.underStrandId);
    const underIdx = underCurve ? stepEndSegmentIndex(underCurve, crossing.underStepIndex) : -1;
    const underSegment = underCurve?.segments[underIdx];
    const policy = resolveBridgePolicy(
      resolved,
      widthScaleAt(overCurve.segments[segIdx]!, 1),
      underSegment ? widthScaleAt(underSegment, 1) : 1,
    );
    const inLen = pathLength(overIn);
    const outLen = pathLength(overOut);

    let fracIn =
      inLen > 1e-12 ? clampFraction(policy.halfLength / inLen) : FALLBACK_BRIDGE_FRACTION;
    let fracOut =
      outLen > 1e-12 ? clampFraction(policy.halfLength / outLen) : FALLBACK_BRIDGE_FRACTION;

    if (policy.clearsUnder) {
      if (underCurve && underSegment) {
        const [underInTravelling, underOut] = stepsAround(underCurve, crossing.underStepIndex);
        const underIn = reversePath(underInTravelling);
        const runsAlong = dot(cubicBezierTangent(overOut[0]!, 0), cubicBezierTangent(underOut[0]!, 0)) >= 0;
        const [besideIn, besideOut] = policy.clearsBothSides
          ? [[...underIn, ...underOut], [...underOut, ...underIn]]
          : runsAlong
            ? [underIn, underOut]
            : [underOut, underIn];
        fracIn = clearingFraction(reversePath(overIn), besideIn, fracIn, policy.maxClearingFraction, resolved);
        fracOut = clearingFraction(overOut, besideOut, fracOut, policy.maxClearingFraction, resolved);
      }
    }

    const [inSegment, leadSegment] = takePathEnd(overIn, fracIn).toReversed();
    const [outSegment, trailSegment] = takePathStart(overOut, fracOut);

    bridges.push({
      edgeId: crossing.edgeId,
      crossingPoint: crossing.midpoint,
      overStrandId: crossing.overStrandId,
      underStrandId: crossing.underStrandId,
      inSegment: inSegment!,
      outSegment: outSegment!,
      ...(leadSegment ? { leadSegment } : {}),
      ...(trailSegment ? { trailSegment } : {}),
    });
  }

  return bridges;
}
