import { resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams, StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  approxCubicBezierLength,
  cross,
  cubicBezierTangent,
  dot,
  evalCubicBezier,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { stepEndSegmentIndex } from "./crossingLookup.ts";
import type { CrossingBridge } from "./types.ts";

const MIN_BRIDGE_FRACTION = 1e-3;
const MAX_BRIDGE_FRACTION = 0.45;
const FALLBACK_BRIDGE_FRACTION = 0.35;
const CLEARING_STEPS = 64;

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

/** Share of `seg`, which starts at the crossing, after which a square-cut end clears the under-ribbon and its gap. */
function clearingFraction(seg: CubicBezier, underTangent: Vec2, params: RibbonParams): number {
  const overTangent = cubicBezierTangent(seg, 0);
  const clearance =
    params.ribbonWidth * 0.5 * (1 + Math.abs(dot(overTangent, underTangent))) +
    params.crossingGap * Math.abs(cross(overTangent, underTangent));
  let prevOffset = 0;
  for (let k = 1; k <= CLEARING_STEPS; k++) {
    const offset = Math.abs(cross(sub(evalCubicBezier(seg, k / CLEARING_STEPS), seg.p0), underTangent));
    if (offset >= clearance) {
      return (k - 1 + (clearance - prevOffset) / (offset - prevOffset)) / CLEARING_STEPS;
    }
    prevOffset = offset;
  }
  return 1;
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
      const underIn = underCurve?.segments[stepEndSegmentIndex(underCurve, crossing.underStepIndex)];
      if (underIn) {
        const underTangent = cubicBezierTangent(underIn, 1);
        const reversedIn = { p0: segIn.p3, p1: segIn.p2, p2: segIn.p1, p3: segIn.p0 };
        fracIn = Math.max(fracIn, clampFraction(clearingFraction(reversedIn, underTangent, resolved)));
        fracOut = Math.max(fracOut, clampFraction(clearingFraction(segOut, underTangent, resolved)));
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
