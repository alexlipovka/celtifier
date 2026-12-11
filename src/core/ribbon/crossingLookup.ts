import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { cubicBezierTangent, dist, dot } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { CrossingBridge, KnotGeometry } from "./types.ts";

export interface BridgeStepIndices {
  readonly bridge: CrossingBridge;
  readonly overStrand: StrandCurve | undefined;
  readonly underStrand: StrandCurve | undefined;
  readonly overStepIndex: number;
  readonly underStepIndex: number;
}

/** Index of the segment in `strand` that ends where strand step `stepIndex` ends. */
export function stepEndSegmentIndex(strand: StrandCurve, stepIndex: number): number {
  return strand.stepEndSegmentIndices?.[stepIndex] ?? stepIndex;
}

/**
 * Find the segment index in `strand` whose endpoint `p3` matches `crossingPoint` and whose
 * end tangent best matches `targetTangent` (aligned when `preferAligned`, orthogonal otherwise).
 */
export function findBestJunctionStepIndex(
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

/**
 * Resolve over/under segment indices (the segment ending at the crossing) for every crossing bridge in `geometry`,
 * using `topology.crossings` when aligned and falling back to geometric tangent matching.
 */
export function resolveBridgeStepIndices(
  geometry: KnotGeometry,
  topology?: KnotTopology,
): BridgeStepIndices[] {
  const strandById = new Map<string, StrandCurve>();
  for (const strand of geometry.strands) {
    strandById.set(strand.strandId, strand);
  }

  const topoMatches =
    topology !== undefined && topology.crossings.length === geometry.bridges.length;

  const resolved: BridgeStepIndices[] = [];
  for (let i = 0; i < geometry.bridges.length; i++) {
    const bridge = geometry.bridges[i]!;
    const overStrand = strandById.get(bridge.overStrandId);
    const underStrand = strandById.get(bridge.underStrandId);
    let overStepIndex = -1;
    let underStepIndex = -1;

    if (topoMatches) {
      const c = topology!.crossings[i]!;
      if (
        c.overStrandId === bridge.overStrandId &&
        c.underStrandId === bridge.underStrandId
      ) {
        overStepIndex = overStrand ? stepEndSegmentIndex(overStrand, c.overStepIndex) : c.overStepIndex;
        underStepIndex = underStrand
          ? stepEndSegmentIndex(underStrand, c.underStepIndex)
          : c.underStepIndex;
      }
    }

    if ((overStepIndex < 0 || underStepIndex < 0) && overStrand && underStrand) {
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
    }

    resolved.push({
      bridge,
      overStrand,
      underStrand,
      overStepIndex,
      underStepIndex,
    });
  }

  return resolved;
}
