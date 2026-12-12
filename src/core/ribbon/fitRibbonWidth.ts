import { MAX_RIBBON_WIDTH, MIN_RIBBON_WIDTH, buildStrandCurves, getReachedVertices, resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { closestPointOnSegment, dist } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh, Vertex } from "../mesh/index.ts";
import { flattenCenterlines } from "./flattenCenterlines.ts";
import type { FlatCenterlines, ReachedVertices } from "./flattenCenterlines.ts";
import { buildPieceGrid } from "./pieceGrid.ts";
import type { PieceGrid } from "./pieceGrid.ts";

/** Widths are multiples of 1 / this, as precise as the width readout. */
const WIDTHS_PER_UNIT = 10;
/** Assumed change of clearance per unit of width until two widths have been measured. */
const INITIAL_CLEARANCE_RATE = 3;
/** Opposite outlines each move by half the width, so clearance normally follows it at up to this rate. */
const MIN_CLEARANCE_RATE = 1;
/** Extra caution on the measured rate, so that stepping down does not skip a width that fits. */
const RATE_SAFETY_FACTOR = 2;
const CLEARANCE_TOLERANCE = 1e-6;
const APPROACH_EPS = 1e-6;

/** Where the next wider ribbon would touch something. */
export interface RibbonPinch {
  /** What the ribbon runs into: a mesh vertex, or a strand (another one or itself). */
  readonly kind: "vertex" | "strands";
  readonly point: Vec2;
  /** The strand centreline, and the vertex or centreline it comes too close to. */
  readonly between: readonly [Vec2, Vec2];
}

export interface FitRibbonWidthOptions {
  readonly minWidth?: number;
  readonly maxWidth?: number;
}

export interface FitRibbonWidthResult {
  /** The widest ribbon that fits, or null when even the narrowest does not or there are no strands. */
  readonly ribbonWidth: number | null;
  /** What stops a wider ribbon; null when only the width limit does. */
  readonly pinch: RibbonPinch | null;
}

interface WidthLimit {
  readonly width: number;
  readonly pinch: RibbonPinch | null;
}

interface Scope {
  readonly vertices: readonly Vertex[];
  readonly pieces: Iterable<number>;
  readonly spans: FlatCenterlines["spans"];
}

function pointAt({ x, y }: FlatCenterlines, i: number): Vec2 {
  return { x: x[i]!, y: y[i]! };
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function limitByVertices(
  vertices: readonly Vertex[],
  lines: FlatCenterlines,
  grid: PieceGrid,
  limit: WidthLimit,
): WidthLimit {
  let best = limit;
  for (const vertex of vertices) {
    const reach = best.width / 2;
    grid.forEachIn(vertex.x - reach, vertex.y - reach, vertex.x + reach, vertex.y + reach, (i) => {
      if (lines.reachedVertex[i] === vertex.id) {
        return;
      }
      const closest = closestPointOnSegment(vertex, pointAt(lines, i), pointAt(lines, lines.next[i]!));
      const width = 2 * dist(vertex, closest);
      if (width < best.width) {
        const point = { x: vertex.x, y: vertex.y };
        best = { width, pinch: { kind: "vertex", point, between: [closest, point] } };
      }
    });
  }
  return best;
}

/** Closest points of two pieces as fractions along each; reused between calls, as this runs for millions of pairs. */
interface Approach {
  distSq: number;
  along: number;
  alongOther: number;
}

function closestFraction(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
}

/** Fill `out` with the closest points of pieces `i` and `j`; false when they are at least `reach` apart. */
function findApproach({ x, y, next }: FlatCenterlines, i: number, j: number, reach: number, out: Approach): boolean {
  const ax = x[i]!;
  const ay = y[i]!;
  const bx = x[next[i]!]!;
  const by = y[next[i]!]!;
  const cx = x[j]!;
  const cy = y[j]!;
  const dx = x[next[j]!]!;
  const dy = y[next[j]!]!;
  const gapX = Math.max(Math.min(cx, dx) - Math.max(ax, bx), Math.min(ax, bx) - Math.max(cx, dx));
  const gapY = Math.max(Math.min(cy, dy) - Math.max(ay, by), Math.min(ay, by) - Math.max(cy, dy));
  if (gapX >= reach || gapY >= reach || (gapX > 0 && gapY > 0 && gapX * gapX + gapY * gapY >= reach * reach)) {
    return false;
  }
  out.distSq = reach * reach;
  // Pieces that do not intersect are closest at an end of one of them.
  const consider = (along: number, alongOther: number): void => {
    const ex = cx + alongOther * (dx - cx) - ax - along * (bx - ax);
    const ey = cy + alongOther * (dy - cy) - ay - along * (by - ay);
    const distSq = ex * ex + ey * ey;
    if (distSq < out.distSq) {
      out.distSq = distSq;
      out.along = along;
      out.alongOther = alongOther;
    }
  };
  consider(0, closestFraction(ax, ay, cx, cy, dx, dy));
  consider(1, closestFraction(bx, by, cx, cy, dx, dy));
  consider(closestFraction(cx, cy, ax, ay, bx, by), 0);
  consider(closestFraction(dx, dy, ax, ay, bx, by), 1);
  if (gapX <= 0 && gapY <= 0) {
    const denominator = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
    const along = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / denominator;
    const alongOther = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / denominator;
    if (along >= 0 && along <= 1 && alongOther >= 0 && alongOther <= 1) {
      consider(along, alongOther);
    }
  }
  return out.distSq < reach * reach;
}

function pointAlong({ x, y, next }: FlatCenterlines, i: number, along: number): Vec2 {
  return { x: x[i]! + along * (x[next[i]!]! - x[i]!), y: y[i]! + along * (y[next[i]!]! - y[i]!) };
}

/** Whether following the strand past the end of piece `i` at `along` (0 or 1) gets closer to `target`. */
function approachesPastEnd({ x, y, next, prev }: FlatCenterlines, i: number, along: number, target: Vec2): boolean {
  if (along !== 0 && along !== 1) {
    return false;
  }
  const end = along === 0 ? i : next[i]!;
  const beyond = along === 0 ? prev[i]! : next[end]!;
  const stepX = x[beyond]! - x[end]!;
  const stepY = y[beyond]! - y[end]!;
  const gapX = target.x - x[end]!;
  const gapY = target.y - y[end]!;
  return stepX * gapX + stepY * gapY > APPROACH_EPS * Math.hypot(stepX, stepY) * Math.hypot(gapX, gapY);
}

/**
 * Whether all of piece `j` lies beyond one end of piece `i` and the strand goes on towards it, so that
 * they cannot be locally closest. Decides most pairs without finding their closest points.
 */
function leadsTowards({ x, y, next, prev }: FlatCenterlines, i: number, j: number, reach: number): boolean {
  const other = next[j]!;
  const leadsPast = (end: number, start: number, beyond: number): boolean => {
    const pieceX = x[end]! - x[start]!;
    const pieceY = y[end]! - y[start]!;
    const stepX = x[beyond]! - x[end]!;
    const stepY = y[beyond]! - y[end]!;
    const threshold = APPROACH_EPS * (Math.abs(stepX) + Math.abs(stepY)) * 2 * reach;
    const ax = x[j]! - x[end]!;
    const ay = y[j]! - y[end]!;
    const bx = x[other]! - x[end]!;
    const by = y[other]! - y[end]!;
    return (
      ax * pieceX + ay * pieceY >= 0 &&
      bx * pieceX + by * pieceY >= 0 &&
      ax * stepX + ay * stepY > threshold &&
      bx * stepX + by * stepY > threshold
    );
  };
  return leadsPast(next[i]!, i, next[next[i]!]!) || leadsPast(i, next[i]!, prev[i]!);
}

function piecesMeet({ next, crossing }: FlatCenterlines, i: number, j: number): boolean {
  if (next[i] === j || next[j] === i) {
    return true;
  }
  const touches = (c: number): boolean => c >= 0 && (c === crossing[j] || c === crossing[next[j]!]);
  return touches(crossing[i]!) || touches(crossing[next[i]!]!);
}

/**
 * Only places where two stretches of centreline are locally closest count. Stretches that keep getting
 * closer lead to a crossing or round a bend, where their ribbons are meant to meet.
 */
function limitByNeighbours(lines: FlatCenterlines, grid: PieceGrid, pieces: Iterable<number>, limit: WidthLimit): WidthLimit {
  const { x, y, next, reachedVertex } = lines;
  const approach: Approach = { distSq: 0, along: 0, alongOther: 0 };
  let best = limit;
  for (const i of pieces) {
    const nextX = x[next[i]!]!;
    const nextY = y[next[i]!]!;
    const reach = best.width;
    grid.forEachIn(
      Math.min(x[i]!, nextX) - reach,
      Math.min(y[i]!, nextY) - reach,
      Math.max(x[i]!, nextX) + reach,
      Math.max(y[i]!, nextY) + reach,
      (j) => {
        if (
          j <= i ||
          leadsTowards(lines, i, j, reach) ||
          leadsTowards(lines, j, i, reach) ||
          !findApproach(lines, i, j, best.width, approach) ||
          piecesMeet(lines, i, j)
        ) {
          return;
        }
        const a = pointAlong(lines, i, approach.along);
        const b = pointAlong(lines, j, approach.alongOther);
        if (
          approachesPastEnd(lines, i, approach.along, b) ||
          approachesPastEnd(lines, j, approach.alongOther, a) ||
          (reachedVertex[i] !== null && reachedVertex[i] === reachedVertex[j])
        ) {
          return;
        }
        best = { width: dist(a, b), pinch: { kind: "strands", point: midpoint(a, b), between: [a, b] } };
      },
    );
  }
  return best;
}

/**
 * Diameter of the circle that touches the centreline at the origin, with its centre along the unit
 * normal `n`, and just reaches the piece `p -> p + d`; also where on the piece it does.
 */
function touchingDiameter(px: number, py: number, dx: number, dy: number, nx: number, ny: number): { diameter: number; t: number } {
  const dd = dx * dx + dy * dy;
  const pd = px * dx + py * dy;
  const pp = px * px + py * py;
  const pn = px * nx + py * ny;
  const dn = dx * nx + dy * ny;
  let diameter = Infinity;
  let at = 0;
  const consider = (t: number): void => {
    const height = pn + t * dn;
    if (t >= 0 && t <= 1 && height > 1e-12) {
      const candidate = (pp + 2 * t * pd + t * t * dd) / height;
      if (candidate < diameter) {
        diameter = candidate;
        at = t;
      }
    }
  };
  consider(0);
  consider(1);
  // Stationary points of |p + td|^2 / n.(p + td).
  const a = dd * dn;
  const b = 2 * dd * pn;
  const c = 2 * pd * pn - pp * dn;
  if (Math.abs(a) <= 1e-12 * Math.abs(b)) {
    consider(-c / b);
  } else {
    const root = Math.sqrt(Math.max(0, b * b - 4 * a * c));
    consider((-b + root) / (2 * a));
    consider((-b - root) / (2 * a));
  }
  return { diameter, t: at };
}

/**
 * Ribbons overlap around a crossing, but each outline has to come clear of every other ribbon somewhere
 * before the next crossing, otherwise the hole beside it has closed.
 */
function limitByHoles(
  lines: FlatCenterlines,
  grid: PieceGrid,
  spans: FlatCenterlines["spans"],
  limit: WidthLimit,
): WidthLimit {
  const { x, y, next, prev, normalX, normalY } = lines;
  let best = limit;

  const widestAt = (i: number, side: 1 | -1): WidthLimit => {
    const nx = side * normalX[i]!;
    const ny = side * normalY[i]!;
    const ox = x[i]!;
    const oy = y[i]!;
    const centerX = ox + (nx * best.width) / 2;
    const centerY = oy + (ny * best.width) / 2;
    const reach = best.width / 2;
    let width = best.width;
    let touch: Vec2 | null = null;
    grid.forEachIn(centerX - reach, centerY - reach, centerX + reach, centerY + reach, (j) => {
      if (j === i || j === prev[i]) {
        return;
      }
      const dx = x[next[j]!]! - x[j]!;
      const dy = y[next[j]!]! - y[j]!;
      const { diameter, t } = touchingDiameter(x[j]! - ox, y[j]! - oy, dx, dy, nx, ny);
      if (diameter < width) {
        width = diameter;
        touch = { x: x[j]! + t * dx, y: y[j]! + t * dy };
      }
    });
    if (touch === null) {
      return best;
    }
    const point = { x: ox + (nx * width) / 2, y: oy + (ny * width) / 2 };
    return { width, pinch: { kind: "strands", point, between: [{ x: ox, y: oy }, touch] } };
  };

  for (const span of spans) {
    const candidates = span.filter((i) => normalX[i] !== 0 || normalY[i] !== 0);
    // The middle is usually the most open, so trying it first mostly settles the span at once.
    const middle = candidates.length >> 1;
    const order = candidates.map((_, k) => candidates[k % 2 === 0 ? middle + k / 2 : middle - (k + 1) / 2]!);
    for (const side of [1, -1] as const) {
      let widest: WidthLimit | null = null;
      for (const i of order) {
        const here = widestAt(i, side);
        if (widest === null || here.width > widest.width) {
          widest = here;
        }
        if (widest.width >= best.width) {
          break;
        }
      }
      if (widest !== null && widest.width < best.width) {
        best = widest;
      }
    }
  }
  return best;
}

/**
 * The widest ribbon, up to `params.ribbonWidth`, that the curves built at that width have room for.
 * With `near`, only the surroundings of that point are measured.
 */
function measureWidthLimit(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  params: RibbonParams,
  reachedVertices: ReachedVertices,
  near: Vec2 | null,
): WidthLimit {
  const width = params.ribbonWidth;
  const lines = flattenCenterlines(topology, buildStrandCurves(mesh, topology, params), reachedVertices);
  const grid = buildPieceGrid(lines);
  const open: WidthLimit = { width: width * (1 - CLEARANCE_TOLERANCE), pinch: null };
  // One pinch is enough to rule a width out, so the costly neighbour pass only runs when the others find none.
  const measure = ({ vertices, spans, pieces }: Scope): WidthLimit => {
    const limit = limitByHoles(lines, grid, spans, limitByVertices(vertices, lines, grid, open));
    return limit.pinch === null ? limitByNeighbours(lines, grid, pieces, limit) : limit;
  };

  if (near !== null) {
    const pieces = new Set<number>();
    grid.forEachIn(near.x - width, near.y - width, near.x + width, near.y + width, (i) => pieces.add(i));
    const local = measure({
      vertices: mesh.getVertices().filter((v) => dist(v, near) <= width),
      pieces,
      spans: lines.spans.filter((span) => span.some((i) => pieces.has(i))),
    });
    if (local.pinch !== null) {
      return local;
    }
  }
  return measure({ vertices: mesh.getVertices(), pieces: lines.x.keys(), spans: lines.spans });
}

/**
 * Find the widest ribbon that clears mesh vertices and neighbouring strands, judging each candidate on curves
 * rebuilt at that width. Corners styled to reach for a vertex may touch it, and each other there.
 */
export function fitRibbonWidth(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  params?: Partial<RibbonParams>,
  { minWidth = MIN_RIBBON_WIDTH, maxWidth = MAX_RIBBON_WIDTH }: FitRibbonWidthOptions = {},
): FitRibbonWidthResult {
  const resolved = resolveRibbonParams(params);
  if (!(minWidth > 0 && minWidth <= maxWidth && Number.isFinite(maxWidth))) {
    throw new Error(`Width range must satisfy 0 < minWidth <= maxWidth, received [${minWidth}, ${maxWidth}]`);
  }
  if (topology.strands.length === 0) {
    return { ribbonWidth: null, pinch: null };
  }

  const reachedVertices = topology.strands.map((strand) => getReachedVertices(mesh, strand, resolved));
  let width = maxWidth;
  let blocked: { readonly atWidth: number; readonly limit: WidthLimit } | null = null;
  for (;;) {
    const pinch: RibbonPinch | null = blocked?.limit.pinch ?? null;
    const limit = measureWidthLimit(mesh, topology, { ...resolved, ribbonWidth: width }, reachedVertices, pinch?.point ?? null);
    if (limit.pinch === null) {
      return { ribbonWidth: width, pinch };
    }
    if (width === minWidth) {
      return { ribbonWidth: null, pinch: limit.pinch };
    }
    const rate: number = blocked
      ? Math.abs((blocked.limit.width - limit.width) / (blocked.atWidth - width))
      : INITIAL_CLEARANCE_RATE;
    const target = width - (width - limit.width) / (1 + Math.max(MIN_CLEARANCE_RATE, RATE_SAFETY_FACTOR * rate));
    blocked = { atWidth: width, limit };
    const nextNarrower = Math.ceil(width * WIDTHS_PER_UNIT - 1e-9) - 1;
    width = Math.max(minWidth, Math.min(nextNarrower, Math.ceil(target * WIDTHS_PER_UNIT)) / WIDTHS_PER_UNIT);
  }
}
