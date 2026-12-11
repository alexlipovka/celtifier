import { resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams, StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { approxCubicBezierLength, splitCubicBezier } from "../math/index.ts";
import { stepEndSegmentIndex } from "./crossingLookup.ts";
import type { CrossingBridge } from "./types.ts";

const MIN_BRIDGE_FRACTION = 1e-3;
const MAX_BRIDGE_FRACTION = 0.45;
const FALLBACK_BRIDGE_FRACTION = 0.35;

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

    const fracIn =
      inLen > 1e-12 ? clampFraction(desiredHalfLen / inLen) : FALLBACK_BRIDGE_FRACTION;
    const fracOut =
      outLen > 1e-12 ? clampFraction(desiredHalfLen / outLen) : FALLBACK_BRIDGE_FRACTION;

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
