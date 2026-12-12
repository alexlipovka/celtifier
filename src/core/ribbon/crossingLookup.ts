import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { cubicBezierTangent, dist, dot } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { CrossingBridge, KnotGeometry } from "./types.ts";

export interface BridgeSegmentIndices {
  readonly bridge: CrossingBridge;
  readonly overStrand: StrandCurve | undefined;
  readonly underStrand: StrandCurve | undefined;
  readonly overSegmentIndex: number;
  readonly underSegmentIndex: number;
}

/** Index of the segment in `strand` that ends where strand step `stepIndex` ends. */
export function stepEndSegmentIndex(strand: StrandCurve, stepIndex: number): number {
  return strand.stepEndSegmentIndices?.[stepIndex] ?? stepIndex;
}

export function stepCount(strand: StrandCurve): number {
  return strand.stepEndSegmentIndices?.length ?? strand.segments.length;
}

export function stepSegmentRange(strand: StrandCurve, stepIndex: number): readonly [first: number, last: number] {
  const first = stepIndex === 0 ? 0 : stepEndSegmentIndex(strand, stepIndex - 1) + 1;
  return [first, stepEndSegmentIndex(strand, stepIndex)];
}

/** Segments of `strand` that make up strand step `stepIndex`, in travel order. */
export function stepSegments(strand: StrandCurve, stepIndex: number): readonly CubicBezier[] {
  const [first, last] = stepSegmentRange(strand, stepIndex);
  return strand.segments.slice(first, last + 1);
}

/** The whole path of `bridge`, in travel order of the over-strand. */
export function bridgeSegments(bridge: CrossingBridge): readonly CubicBezier[] {
  const { leadSegment, inSegment, outSegment, trailSegment } = bridge;
  return [
    ...(leadSegment ? [leadSegment] : []),
    inSegment,
    outSegment,
    ...(trailSegment ? [trailSegment] : []),
  ];
}

/**
 * Find the segment index in `strand` whose endpoint `p3` matches `crossingPoint` and whose
 * end tangent best matches `targetTangent` (aligned when `preferAligned`, orthogonal otherwise).
 */
export function findBestJunctionSegmentIndex(
  strand: StrandCurve,
  crossingPoint: Vec2,
  targetTangent: Vec2,
  preferAligned: boolean,
  excludeSegmentIndex?: number,
): number {
  const segs = strand.segments;
  let bestIdx = -1;
  let bestDist = Infinity;
  let bestScore = -Infinity;

  for (let i = 0; i < segs.length; i++) {
    if (i === excludeSegmentIndex) {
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
 * Resolve the over/under segments ending at each crossing bridge in `geometry`, using
 * `topology.crossings` when aligned and falling back to geometric tangent matching.
 */
export function resolveBridgeSegmentIndices(
  geometry: KnotGeometry,
  topology?: KnotTopology,
): BridgeSegmentIndices[] {
  const strandById = new Map<string, StrandCurve>();
  for (const strand of geometry.strands) {
    strandById.set(strand.strandId, strand);
  }

  const topoMatches =
    topology !== undefined && topology.crossings.length === geometry.bridges.length;

  const resolved: BridgeSegmentIndices[] = [];
  for (let i = 0; i < geometry.bridges.length; i++) {
    const bridge = geometry.bridges[i]!;
    const overStrand = strandById.get(bridge.overStrandId);
    const underStrand = strandById.get(bridge.underStrandId);
    let overSegmentIndex = -1;
    let underSegmentIndex = -1;

    if (topoMatches) {
      const c = topology!.crossings[i]!;
      if (
        c.overStrandId === bridge.overStrandId &&
        c.underStrandId === bridge.underStrandId
      ) {
        overSegmentIndex = overStrand ? stepEndSegmentIndex(overStrand, c.overStepIndex) : c.overStepIndex;
        underSegmentIndex = underStrand
          ? stepEndSegmentIndex(underStrand, c.underStepIndex)
          : c.underStepIndex;
      }
    }

    if ((overSegmentIndex < 0 || underSegmentIndex < 0) && overStrand && underStrand) {
      const inTan = cubicBezierTangent(bridge.inSegment, 1);
      overSegmentIndex = findBestJunctionSegmentIndex(
        overStrand,
        bridge.crossingPoint,
        inTan,
        true,
      );
      underSegmentIndex = findBestJunctionSegmentIndex(
        underStrand,
        bridge.crossingPoint,
        inTan,
        false,
        bridge.underStrandId === bridge.overStrandId ? overSegmentIndex : undefined,
      );
    }

    resolved.push({
      bridge,
      overStrand,
      underStrand,
      overSegmentIndex,
      underSegmentIndex,
    });
  }

  return resolved;
}
