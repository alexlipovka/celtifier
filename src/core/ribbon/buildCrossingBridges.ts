import { resolveRibbonParams } from "../curves/index.ts";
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
  scale,
  segmentSegmentIntersection,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { stepEndSegmentIndex } from "./crossingLookup.ts";
import type { CrossingBridge } from "./types.ts";

const MIN_BRIDGE_FRACTION = 1e-3;
const MAX_BRIDGE_FRACTION = 0.45;
const FALLBACK_BRIDGE_FRACTION = 0.35;
const CLEARING_STEPS = 16;
const UNDER_SAMPLES = 32;

function clampFraction(value: number): number {
  return Math.min(MAX_BRIDGE_FRACTION, Math.max(MIN_BRIDGE_FRACTION, value));
}

function computeBridgeHalfLength(params: RibbonParams): number {
  const thetaRad = (params.weaveAngleDeg * Math.PI) / 180;
  const sinCross = Math.max(0.25, Math.abs(Math.sin(2 * thetaRad)));
  return Math.max(
    params.ribbonWidth + params.crossingGap,
    (params.ribbonWidth * 0.5) / sinCross + params.crossingGap,
  );
}

function reverseCubic({ p0, p1, p2, p3 }: CubicBezier): CubicBezier {
  return { p0: p3, p1: p2, p2: p1, p3: p0 };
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

/** Share of `over`, at least `minFraction`, whose square-cut halo end is off the under-ribbon; both curves start at the crossing. */
function clearingFraction(
  over: CubicBezier,
  under: CubicBezier,
  minFraction: number,
  params: RibbonParams,
): number {
  const underHalfWidth = params.ribbonWidth / 2;
  const haloHalfWidth = underHalfWidth + params.crossingGap;
  const underPoints = Array.from({ length: UNDER_SAMPLES + 1 }, (_, k) => evalCubicBezier(under, k / UNDER_SAMPLES));
  for (let k = 0; k < CLEARING_STEPS; k++) {
    const fraction = minFraction + ((MAX_BRIDGE_FRACTION - minFraction) * k) / CLEARING_STEPS;
    const end = evalCubicBezier(over, fraction);
    const toCorner = scale(perp(cubicBezierTangent(over, fraction)), haloHalfWidth);
    const cornerA = add(end, toCorner);
    const cornerB = sub(end, toCorner);
    const overlaps = underPoints.some((p, i) => {
      const prev = underPoints[i - 1] ?? p;
      const isNear = dist(end, p) < haloHalfWidth + underHalfWidth + dist(prev, p);
      return isNear && segmentsWithin(cornerA, cornerB, prev, p, underHalfWidth);
    });
    if (!overlaps) {
      return fraction;
    }
  }
  return MAX_BRIDGE_FRACTION;
}

/**
 * Extract one short over-pass bridge (`inSegment` + `outSegment`) per crossing
 * by splitting the over-strand's incoming and outgoing cubic Beziers via de Casteljau.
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

  const desiredHalfLen = computeBridgeHalfLength(resolved);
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

    const segIn = overCurve.segments[segIdx]!;
    const segOut = overCurve.segments[(segIdx + 1) % segCount]!;

    const inLen = approxCubicBezierLength(segIn);
    const outLen = approxCubicBezierLength(segOut);

    let fracIn =
      inLen > 1e-12 ? clampFraction(desiredHalfLen / inLen) : FALLBACK_BRIDGE_FRACTION;
    let fracOut =
      outLen > 1e-12 ? clampFraction(desiredHalfLen / outLen) : FALLBACK_BRIDGE_FRACTION;

    // Smoothing can make a crossing shallower than the weave angle these lengths assume.
    if (resolved.smoothing > 0) {
      const underCurve = curveById.get(crossing.underStrandId);
      const underIdx = underCurve ? stepEndSegmentIndex(underCurve, crossing.underStepIndex) : -1;
      const underSegIn = underCurve?.segments[underIdx];
      if (underCurve && underSegIn) {
        const underIn = reverseCubic(underSegIn);
        const underOut = underCurve.segments[(underIdx + 1) % underCurve.segments.length]!;
        const runsAlong = dot(cubicBezierTangent(segOut, 0), cubicBezierTangent(underOut, 0)) >= 0;
        const [besideIn, besideOut] = runsAlong ? [underIn, underOut] : [underOut, underIn];
        fracIn = clearingFraction(reverseCubic(segIn), besideIn, fracIn, resolved);
        fracOut = clearingFraction(segOut, besideOut, fracOut, resolved);
      }
    }

    const inSegment = splitCubicBezier(segIn, 1 - fracIn).right;
    const outSegment = splitCubicBezier(segOut, fracOut).left;

    bridges.push({
      edgeId: crossing.edgeId,
      crossingPoint: crossing.midpoint,
      overStrandId: crossing.overStrandId,
      underStrandId: crossing.underStrandId,
      inSegment,
      outSegment,
    });
  }

  return bridges;
}
