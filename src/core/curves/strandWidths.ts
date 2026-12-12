import type { Strand, StrandStep } from "../knot/index.ts";
import { approxCubicBezierLength, clamp, dist } from "../math/index.ts";
import type { BezierOrdinates, CubicBezier } from "../math/index.ts";
import type { EdgeQuarter, HalfEdgeMesh } from "../mesh/index.ts";

export interface PassQuarter {
  readonly edgeId: string;
  readonly quarter: EdgeQuarter;
}

/**
 * One strand's way past an edge: the quarters it arrives in and leaves by. A free end has only one, and those of a
 * strand link are on two edges.
 */
export type StrandPass = readonly PassQuarter[];

/** A strand's passes, and the width scales they fix. */
export interface StrandWidths {
  /** The pass at the start of each step, then for an open strand the one at its far end. */
  readonly passes: readonly StrandPass[];
  /** By pass; undefined where the width runs on from the neighbours. */
  readonly scales: readonly (number | undefined)[];
}

function quarterOf(mesh: HalfEdgeMesh, halfEdgeId: string, dir: 1 | -1): PassQuarter {
  return { edgeId: mesh.requireHalfEdge(halfEdgeId).edge, quarter: mesh.getEdgeQuarter(halfEdgeId, dir) };
}

function passAfter(mesh: HalfEdgeMesh, step: StrandStep): StrandPass {
  const { targetHalfEdgeId, linkedHalfEdgeId, targetEdgeId, dir, transition } = step;
  const back = dir === 1 ? -1 : 1;
  const arrival = quarterOf(mesh, targetHalfEdgeId, back);
  if (linkedHalfEdgeId !== undefined) {
    return [arrival, quarterOf(mesh, linkedHalfEdgeId, dir)];
  }
  if (mesh.isEdgeCut(targetEdgeId)) {
    return [arrival];
  }
  const { twin } = mesh.requireHalfEdge(targetHalfEdgeId);
  switch (transition) {
    case "cross":
      return [arrival, quarterOf(mesh, twin, back)];
    case "straight":
      return [arrival, quarterOf(mesh, twin, dir)];
    case "wall":
      return [arrival, quarterOf(mesh, targetHalfEdgeId, dir)];
  }
}

/** The pass at the start of each step of `strand`, then for an open strand the one at its far end. */
export function getStrandPasses(mesh: HalfEdgeMesh, { steps, closed }: Strand): StrandPass[] {
  const passes = steps.map((step) => passAfter(mesh, step));
  const first = steps[0];
  if (!first) {
    return [];
  }
  return closed
    ? [passes.at(-1)!, ...passes.slice(0, -1)]
    : [[quarterOf(mesh, first.halfEdgeId, first.dir)], ...passes];
}

/** Give one strand the width `scale` at `pass`; 1 is the global width. */
export function setPassWidthScale(mesh: HalfEdgeMesh, pass: StrandPass, scale: number): void {
  for (const { edgeId, quarter } of pass) {
    const scales: [number, number, number, number] = [...(mesh.getEdgeWidthScales(edgeId) ?? ([1, 1, 1, 1] as const))];
    scales[quarter] = scale;
    mesh.setEdgeWidthScales(edgeId, scales);
  }
}

/** Width scale painted at `pass`, 1 when none is. */
export function getPassWidthScale(mesh: HalfEdgeMesh, pass: StrandPass): number {
  return pass.reduce((sum, { edgeId, quarter }) => sum + (mesh.getEdgeWidthScales(edgeId)?.[quarter] ?? 1), 0) / pass.length;
}

/**
 * Crossings always fix the width; walls, straight passes, links and free ends only when they have a scale of their
 * own. Null when the whole strand has the global width.
 */
export function getStrandWidths(mesh: HalfEdgeMesh, strand: Strand): StrandWidths | null {
  const { steps, closed } = strand;
  const n = steps.length;
  const passes = getStrandPasses(mesh, strand);
  const scales = passes.map((pass, i) => {
    const scale = getPassWidthScale(mesh, pass);
    const isCrossing = (closed || i > 0) && steps[(i - 1 + n) % n]!.transition === "cross";
    return isCrossing || scale !== 1 ? scale : undefined;
  });
  return scales.every((scale) => scale === undefined || scale === 1) ? null : { passes, scales };
}

interface WidthSpot {
  readonly scale: number;
  /** Change of the scale per unit of length. */
  readonly slope: number;
}

/** Where a pass begins and ends along a strand; the two differ at a link, whose thread lies between them. */
interface PassSpan {
  readonly start: number;
  readonly end: number;
}

/** Scale at each length along a strand, easing from each pass that fixes it to the next and level at all of them. */
function widthProfile(
  scales: readonly (number | undefined)[],
  spans: readonly PassSpan[],
  total: number,
  closed: boolean,
): (s: number) => WidthSpot {
  const fixed = scales.flatMap((scale, i) => {
    if (scale === undefined) {
      return [];
    }
    const { start, end } = spans[i]!;
    return start === end ? [{ s: end, scale }] : [{ s: start, scale }, { s: end, scale }];
  });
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

/** Width scale at each pass of `strand`, judged by the distances between its edges, as its curve is drawn to suit. */
export function estimatePassScales(mesh: HalfEdgeMesh, strand: Strand, widths: StrandWidths | null): number[] {
  if (widths === null) {
    return new Array<number>(strand.steps.length + 1).fill(1);
  }
  const { passes, scales } = widths;
  const middles = passes.map((pass) => pass.map(({ edgeId }) => mesh.getEdgeMidpoint(edgeId)));
  let total = 0;
  const spans = middles.map((points, i): PassSpan => {
    const thread = dist(points[0]!, points.at(-1)!);
    if (i === 0) {
      return { start: -thread, end: 0 };
    }
    const start = total + dist(middles[i - 1]!.at(-1)!, points[0]!);
    total = start + thread;
    return { start, end: total };
  });
  if (strand.closed) {
    total += dist(middles.at(-1)!.at(-1)!, middles[0]![0]!) + dist(middles[0]![0]!, middles[0]!.at(-1)!);
  }
  const profile = widthProfile(scales, spans, total, strand.closed);
  return spans.map(({ end }) => profile(end).scale);
}

/** `segments` with the width scales of `widths` eased along their length. */
export function taperSegments(
  segments: CubicBezier[],
  strand: Strand,
  stepEndSegmentIndices: readonly number[],
  widths: StrandWidths | null,
): CubicBezier[] {
  if (widths === null) {
    return segments;
  }
  const { steps, closed } = strand;
  const starts: number[] = [];
  let total = 0;
  for (const segment of segments) {
    starts.push(total);
    total += approxCubicBezierLength(segment);
  }
  starts.push(total);
  const spans = widths.scales.map((_, i): PassSpan => {
    const stepBefore = i > 0 ? i - 1 : closed ? steps.length - 1 : null;
    if (stepBefore === null) {
      return { start: 0, end: 0 };
    }
    const lastSegment = stepEndSegmentIndices[stepBefore]!;
    const lap = i === 0 ? total : 0;
    const end = starts[lastSegment + 1]! - lap;
    return { start: steps[stepBefore]!.linkedHalfEdgeId === undefined ? end : starts[lastSegment]! - lap, end };
  });
  const profile = widthProfile(widths.scales, spans, total, closed);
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
