import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { cubicBezierMaxDeviationSq, cubicBezierTangent, dist, evalCubicBezier, widthScaleAt } from "../math/index.ts";
import type { CubicBezier } from "../math/index.ts";
import type { Vertex } from "../mesh/index.ts";
import { stepEndSegmentIndex } from "./crossingLookup.ts";

const MIN_PIECES = 4;
const MAX_PIECES = 16;
/** Allowed gap between a curve and its polyline, relative to the curve's chord. */
const FLATNESS_RATIO = 0.0005;
const MIN_PIECE_LENGTH = 1e-9;

/**
 * Every strand centreline as a closed polyline, in flat arrays. Piece `i` runs from point `i` to
 * point `next[i]`.
 */
export interface FlatCenterlines {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly next: Int32Array;
  readonly prev: Int32Array;
  /** Unit left normal of the curve at each point; zero where two curve segments join, and at the ends of an open strand. */
  readonly normalX: Float64Array;
  readonly normalY: Float64Array;
  /** Width scale of the ribbon at each point. */
  readonly widthScale: Float64Array;
  /** Index of the crossing at each point, or -1. */
  readonly crossing: Int32Array;
  /** Indices of the strand, and the step in it, that each piece belongs to. */
  readonly strand: Int32Array;
  readonly step: Int32Array;
  /** The vertex each piece's corner is styled to reach for, or null. */
  readonly reachedVertex: readonly (Vertex | null)[];
  /** Points strictly between two consecutive crossings, or a whole strand that has none. */
  readonly spans: readonly (readonly number[])[];
}

/** An even count, so that the middle of the curve is always a point. */
function pieceCount(curve: CubicBezier): number {
  const chord = dist(curve.p0, curve.p3);
  if (chord <= MIN_PIECE_LENGTH) {
    return MIN_PIECES;
  }
  const pieces = Math.sqrt(Math.sqrt(cubicBezierMaxDeviationSq(curve)) / (FLATNESS_RATIO * chord));
  return Math.min(MAX_PIECES, Math.max(MIN_PIECES, 2 * Math.ceil(pieces / 2)));
}

function splitAtCrossings(points: readonly number[], crossing: readonly number[], closed: boolean): number[][] {
  if (!closed) {
    const spans: number[][] = [];
    let span: number[] = [];
    for (const p of points) {
      if (crossing[p]! < 0) {
        span.push(p);
      } else {
        if (span.length > 0) {
          spans.push(span);
          span = [];
        }
      }
    }
    if (span.length > 0) {
      spans.push(span);
    }
    return spans;
  }
  const first = points.findIndex((p) => crossing[p]! >= 0);
  if (first < 0) {
    return [[...points]];
  }
  const spans: number[][] = [];
  let span: number[] = [];
  for (let k = 1; k <= points.length; k++) {
    const p = points[(first + k) % points.length]!;
    if (crossing[p]! < 0) {
      span.push(p);
    } else {
      spans.push(span);
      span = [];
    }
  }
  return spans;
}

/** For every strand, the vertex each of its steps is styled to reach for (see `getReachedVertices`). */
export type ReachedVertices = readonly (readonly (Vertex | null)[])[];

export function flattenCenterlines(
  topology: KnotTopology,
  curves: readonly StrandCurve[],
  reachedVertices: ReachedVertices,
): FlatCenterlines {
  const x: number[] = [];
  const y: number[] = [];
  const next: number[] = [];
  const prev: number[] = [];
  const normalX: number[] = [];
  const normalY: number[] = [];
  const widthScale: number[] = [];
  const crossing: number[] = [];
  const strand: number[] = [];
  const step: number[] = [];
  const reachedVertex: (Vertex | null)[] = [];
  const spans: number[][] = [];
  const crossingIndexByEdge = new Map(topology.crossings.map((c, i) => [c.edgeId, i]));

  topology.strands.forEach(({ steps, closed }, strandIndex) => {
    const curve = curves[strandIndex]!;
    const first = x.length;
    let segmentIndex = 0;
    steps.forEach((_, stepIndex) => {
      const arrival = !closed && stepIndex === 0 ? null : steps[(stepIndex - 1 + steps.length) % steps.length]!;
      let crossingHere =
        arrival && arrival.transition === "cross" ? (crossingIndexByEdge.get(arrival.targetEdgeId) ?? -1) : -1;
      const lastSegment = stepEndSegmentIndex(curve, stepIndex);
      for (; segmentIndex <= lastSegment; segmentIndex++) {
        const segment = curve.segments[segmentIndex]!;
        const pieces = pieceCount(segment);
        for (let k = 0; k < pieces; k++) {
          const p = evalCubicBezier(segment, k / pieces);
          const last = x.length - 1;
          if (last >= first && Math.abs(p.x - x[last]!) + Math.abs(p.y - y[last]!) <= MIN_PIECE_LENGTH) {
            continue;
          }
          const tangent = k === 0 ? { x: 0, y: 0 } : cubicBezierTangent(segment, k / pieces);
          x.push(p.x);
          y.push(p.y);
          normalX.push(-tangent.y);
          normalY.push(tangent.x);
          widthScale.push(widthScaleAt(segment, k / pieces));
          crossing.push(crossingHere);
          crossingHere = -1;
          strand.push(strandIndex);
          step.push(stepIndex);
          reachedVertex.push(reachedVertices[strandIndex]![stepIndex]!);
        }
      }
    });
    if (!closed && curve.segments.length > 0) {
      const lastSeg = curve.segments[curve.segments.length - 1]!;
      const p = evalCubicBezier(lastSeg, 1);
      const last = x.length - 1;
      if (last < first || Math.abs(p.x - x[last]!) + Math.abs(p.y - y[last]!) > MIN_PIECE_LENGTH) {
        x.push(p.x);
        y.push(p.y);
        normalX.push(0);
        normalY.push(0);
        widthScale.push(widthScaleAt(lastSeg, 1));
        crossing.push(-1);
        strand.push(strandIndex);
        step.push(Math.max(0, steps.length - 1));
        reachedVertex.push(reachedVertices[strandIndex]![Math.max(0, steps.length - 1)] ?? null);
      }
    }
    const count = x.length - first;
    for (let k = 0; k < count; k++) {
      if (closed) {
        next.push(first + ((k + 1) % count));
        prev.push(first + ((k - 1 + count) % count));
      } else {
        next.push(k + 1 < count ? first + k + 1 : -1);
        prev.push(k > 0 ? first + k - 1 : -1);
      }
    }
    if (count > 0) {
      const points = Array.from({ length: count }, (_, k) => first + k);
      for (const span of splitAtCrossings(points, crossing, closed)) {
        spans.push(span);
      }
    }
  });

  return {
    x: Float64Array.from(x),
    y: Float64Array.from(y),
    next: Int32Array.from(next),
    prev: Int32Array.from(prev),
    normalX: Float64Array.from(normalX),
    normalY: Float64Array.from(normalY),
    widthScale: Float64Array.from(widthScale),
    crossing: Int32Array.from(crossing),
    strand: Int32Array.from(strand),
    step: Int32Array.from(step),
    reachedVertex,
    spans,
  };
}
