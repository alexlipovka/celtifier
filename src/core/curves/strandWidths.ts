import type { Strand, StrandStep } from "../knot/index.ts";
import { approxCubicBezierLength, clamp, dist } from "../math/index.ts";
import type { BezierOrdinates, CubicBezier } from "../math/index.ts";
import type { EdgeQuarter, HalfEdgeMesh } from "../mesh/index.ts";

/** One strand's way past an edge: the quarters of the edge it covers, or a single one at a free end. */
export interface StrandPass {
  readonly edgeId: string;
  readonly quarters: readonly EdgeQuarter[];
}

/** Width scales fixed along a strand, by anchor; undefined where the width runs on from its neighbours. Null when all are 1. */
export type AnchorKnots = readonly (number | undefined)[] | null;

function passAfter(mesh: HalfEdgeMesh, { targetHalfEdgeId, targetEdgeId, dir, transition }: StrandStep): StrandPass {
  const back = dir === 1 ? -1 : 1;
  const arrival = mesh.getEdgeQuarter(targetHalfEdgeId, back);
  if (mesh.isEdgeCut(targetEdgeId)) {
    return { edgeId: targetEdgeId, quarters: [arrival] };
  }
  const { twin } = mesh.requireHalfEdge(targetHalfEdgeId);
  const departure =
    transition === "cross"
      ? mesh.getEdgeQuarter(twin, back)
      : mesh.getEdgeQuarter(transition === "straight" ? twin : targetHalfEdgeId, dir);
  return { edgeId: targetEdgeId, quarters: [arrival, departure] };
}

/** The pass at the start of each step of `strand`, then for an open strand the one at its far end. */
export function getStrandPasses(mesh: HalfEdgeMesh, { steps, closed }: Strand): StrandPass[] {
  const passes = steps.map((step) => passAfter(mesh, step));
  const first = steps[0];
  if (!first) {
    return [];
  }
  if (closed) {
    return [passes.at(-1)!, ...passes.slice(0, -1)];
  }
  const edgeId = mesh.requireHalfEdge(first.halfEdgeId).edge;
  return [{ edgeId, quarters: [mesh.getEdgeQuarter(first.halfEdgeId, first.dir)] }, ...passes];
}

/** Give one strand the width `scale` where it passes the edge of `pass`; 1 is the global width. */
export function setPassWidthScale(mesh: HalfEdgeMesh, { edgeId, quarters }: StrandPass, scale: number): void {
  const [a, b, c, d] = mesh.getEdgeWidthScales(edgeId) ?? [1, 1, 1, 1];
  const scales: [number, number, number, number] = [a, b, c, d];
  for (const quarter of quarters) {
    scales[quarter] = scale;
  }
  mesh.setEdgeWidthScales(edgeId, scales);
}

/** Crossings always fix the width; walls, straight passes and free ends only when they have a scale of their own. */
export function getAnchorKnots(mesh: HalfEdgeMesh, strand: Strand): AnchorKnots {
  const { steps, closed } = strand;
  const n = steps.length;
  const knots = getStrandPasses(mesh, strand).map(({ edgeId, quarters }, i) => {
    const scales = mesh.getEdgeWidthScales(edgeId);
    const scale = scales ? quarters.reduce<number>((sum, q) => sum + scales[q], 0) / quarters.length : 1;
    const isCrossing = (closed || i > 0) && steps[(i - 1 + n) % n]!.transition === "cross";
    return isCrossing || scale !== 1 ? scale : undefined;
  });
  return knots.every((scale) => scale === undefined || scale === 1) ? null : knots;
}

interface WidthSpot {
  readonly scale: number;
  /** Change of the scale per unit of length. */
  readonly slope: number;
}

/** Scale at each length along a strand, easing from knot to knot and level at every one; `anchorAt` holds where the anchors are. */
function widthProfile(
  knots: readonly (number | undefined)[],
  anchorAt: readonly number[],
  total: number,
  closed: boolean,
): (s: number) => WidthSpot {
  const fixed = knots.flatMap((scale, i) => (scale === undefined ? [] : [{ s: anchorAt[i]!, scale }]));
  if (closed) {
    const first = fixed[0]!;
    const last = fixed.at(-1)!;
    fixed.unshift({ ...last, s: last.s - total });
    fixed.push({ ...first, s: first.s + total });
  }
  return (s) => {
    const after = fixed.findIndex((knot) => knot.s > s);
    if (after <= 0) {
      return { scale: (after === 0 ? fixed[0]! : fixed.at(-1)!).scale, slope: 0 };
    }
    const from = fixed[after - 1]!;
    const to = fixed[after]!;
    const length = to.s - from.s;
    const u = (s - from.s) / length;
    const rise = to.scale - from.scale;
    return { scale: from.scale + rise * u * u * (3 - 2 * u), slope: (rise * 6 * u * (1 - u)) / length };
  };
}

/** Width scales at the anchors of `strand`, judged by the edges it passes, since its curve is drawn around them. */
export function estimateAnchorScales(mesh: HalfEdgeMesh, strand: Strand, knots: AnchorKnots): number[] {
  const { steps, closed } = strand;
  if (knots === null) {
    return new Array<number>(steps.length + 1).fill(1);
  }
  const middles = getStrandPasses(mesh, strand).map(({ edgeId }) => mesh.getEdgeMidpoint(edgeId));
  let total = 0;
  const anchorAt = middles.map((p, i) => (total += i > 0 ? dist(middles[i - 1]!, p) : 0));
  if (closed) {
    total += dist(middles.at(-1)!, middles[0]!);
  }
  const profile = widthProfile(knots, anchorAt, total, closed);
  return anchorAt.map((s) => profile(s).scale);
}

/** `segments` with the width scales of `knots` eased along their length. */
export function taperSegments(
  segments: CubicBezier[],
  stepEndSegmentIndices: readonly number[],
  knots: AnchorKnots,
  closed: boolean,
): CubicBezier[] {
  if (knots === null) {
    return segments;
  }
  const starts: number[] = [];
  let total = 0;
  for (const segment of segments) {
    starts.push(total);
    total += approxCubicBezierLength(segment);
  }
  starts.push(total);
  const anchorAt = knots.map((_, i) => (i === 0 ? 0 : starts[stepEndSegmentIndices[i - 1]! + 1]!));
  const profile = widthProfile(knots, anchorAt, total, closed);
  return segments.map((segment, i) => {
    const from = profile(starts[i]!);
    const to = profile(starts[i + 1]!);
    const within = (w: number): number => clamp(w, Math.min(from.scale, to.scale), Math.max(from.scale, to.scale));
    const taper: BezierOrdinates = [
      from.scale,
      within(from.scale + from.slope * dist(segment.p0, segment.p1)),
      within(to.scale - to.slope * dist(segment.p2, segment.p3)),
      to.scale,
    ];
    return taper.every((w) => w === 1) ? segment : { ...segment, taper };
  });
}
