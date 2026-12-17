import {
  MAX_RIBBON_WIDTH,
  MIN_RIBBON_WIDTH,
  buildStrandCurves,
  getApproachedVertices,
  getReachedVertices,
  resolveRibbonParams,
} from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import { closestPointOnSegment, dist, intersectionFraction, midpoint, nearestFraction } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh, Vertex } from "../mesh/index.ts";
import { cropTopology } from "./cropTopology.ts";
import type { TopologyCrop } from "./cropTopology.ts";
import { flattenCenterlines } from "./flattenCenterlines.ts";
import type { FlatCenterlines, ReachedVertices } from "./flattenCenterlines.ts";
import { buildPieceGrid } from "./pieceGrid.ts";
import type { PieceGrid } from "./pieceGrid.ts";

/** Widths are multiples of 1 / this, as precise as the width readout. */
const WIDTHS_PER_UNIT = 10;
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

/** A measured limit: the global width at which a ribbon along given centrelines, scaled as they are, touches something. */
interface WidthLimit {
  readonly width: number;
  readonly pinch: RibbonPinch;
}

interface Centerlines {
  readonly lines: FlatCenterlines;
  readonly pieces: readonly number[];
  readonly spans: FlatCenterlines["spans"];
  readonly grid: PieceGrid;
  readonly maxScale: number;
  /** By strand and step, the vertices a moved turn there has come nearer to; null when there are none. */
  readonly approached: readonly (readonly (readonly Vertex[])[])[] | null;
  /** By strand and step, which part of the mesh it runs through. */
  readonly partOfStep: readonly (readonly (string | undefined)[])[];
}

/** A name for the connected part of the mesh that each vertex and face belongs to. */
interface MeshParts {
  readonly ofVertex: ReadonlyMap<string, string>;
  readonly ofFace: ReadonlyMap<string, string>;
}

function nameMeshParts(mesh: HalfEdgeMesh): MeshParts {
  const parent = new Map<string, string>();
  const rootOf = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined) {
      root = parent.get(root)!;
    }
    if (root !== id) {
      parent.set(id, root);
    }
    return root;
  };
  const faces = mesh.getFaces().map(({ id }) => ({ id, corners: mesh.getFaceVertices(id) }));
  for (const { corners } of faces) {
    const root = rootOf(corners[0]!.id);
    for (const { id } of corners) {
      if (rootOf(id) !== root) {
        parent.set(rootOf(id), root);
      }
    }
  }
  return {
    ofVertex: new Map(mesh.getVertices().map(({ id }) => [id, rootOf(id)])),
    ofFace: new Map(faces.map(({ id, corners }) => [id, rootOf(corners[0]!.id)])),
  };
}

/** What to measure: a whole knot, or a crop of it with the vertices nearby. */
interface Subject {
  readonly topology: KnotTopology;
  readonly reachedVertices: ReachedVertices;
  readonly vertices: readonly Vertex[];
  readonly meshParts: MeshParts;
  /** Null to measure all steps. */
  readonly exactSteps: TopologyCrop["exactSteps"] | null;
}

function pointAt({ x, y }: FlatCenterlines, i: number): Vec2 {
  return { x: x[i]!, y: y[i]! };
}

/** Width scale at `along` piece `i`, from 0 to 1. */
function scaleAlong({ widthScale, next }: FlatCenterlines, i: number, along: number): number {
  return widthScale[i]! + along * (widthScale[next[i]!]! - widthScale[i]!);
}

/** The vertex that leaves the least room, if less than for a ribbon `below` wide. */
function limitByVertices(
  { lines, grid, maxScale, approached, partOfStep }: Centerlines,
  { vertices, meshParts }: Subject,
  below: number,
): WidthLimit | null {
  let best: WidthLimit | null = null;
  let room = below;
  for (const vertex of vertices) {
    const reach = (room / 2) * maxScale;
    grid.forEachIn(vertex.x - reach, vertex.y - reach, vertex.x + reach, vertex.y + reach, (i) => {
      if (
        // Corners of a separate part of the mesh mean nothing to this strand; only the ribbons there do.
        partOfStep[lines.strand[i]!]![lines.step[i]!] !== meshParts.ofVertex.get(vertex.id) ||
        lines.reachedVertex[i]?.id === vertex.id ||
        approached?.[lines.strand[i]!]![lines.step[i]!]!.some(({ id }) => id === vertex.id)
      ) {
        return;
      }
      const start = pointAt(lines, i);
      const end = pointAt(lines, lines.next[i]!);
      const closest = closestPointOnSegment(vertex, start, end);
      const width = (2 * dist(vertex, closest)) / scaleAlong(lines, i, dist(start, closest) / dist(start, end));
      if (width < room) {
        const point = { x: vertex.x, y: vertex.y };
        room = width;
        best = { width, pinch: { kind: "vertex", point, between: [closest, point] } };
      }
    });
  }
  return best;
}

/** Closest points of two pieces as fractions along each. */
interface Approach {
  distSq: number;
  along: number;
  alongOther: number;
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
  consider(0, nearestFraction(ax, ay, cx, cy, dx, dy));
  consider(1, nearestFraction(bx, by, cx, cy, dx, dy));
  consider(nearestFraction(cx, cy, ax, ay, bx, by), 0);
  consider(nearestFraction(dx, dy, ax, ay, bx, by), 1);
  if (gapX <= 0 && gapY <= 0) {
    const along = intersectionFraction(ax, ay, bx, by, cx, cy, dx, dy);
    const alongOther = intersectionFraction(cx, cy, dx, dy, ax, ay, bx, by);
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
  if (beyond < 0) {
    return false;
  }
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
    if (beyond < 0) {
      return false;
    }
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
 * Whether `i` and `j` are styled to meet at `point`: two legs of one corner, or over a vertex both reach for.
 * Without the latter, cusps on either side of a wall would hold the ribbon down to the crossing gap.
 */
function isStyledToMeet(
  { strand, step, reachedVertex }: FlatCenterlines,
  i: number,
  j: number,
  point: Vec2,
  ribbonWidth: number,
): boolean {
  const vertex = reachedVertex[i]!;
  if (vertex === null || vertex.id !== reachedVertex[j]?.id) {
    return false;
  }
  return (strand[i] === strand[j] && step[i] === step[j]) || dist(vertex, point) <= ribbonWidth / 2;
}

/**
 * Only places where two stretches of centreline are locally closest count. Stretches that keep getting
 * closer lead to a crossing or round a bend, where their ribbons are meant to meet.
 */
function limitByNeighbours({ lines, pieces, grid, maxScale }: Centerlines, below: number): WidthLimit | null {
  const { x, y, next } = lines;
  const approach: Approach = { distSq: 0, along: 0, alongOther: 0 };
  let best: WidthLimit | null = null;
  let room = below;
  for (const i of pieces) {
    const nextX = x[next[i]!]!;
    const nextY = y[next[i]!]!;
    const reach = room * maxScale;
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
          !findApproach(lines, i, j, room * maxScale, approach) ||
          piecesMeet(lines, i, j)
        ) {
          return;
        }
        const a = pointAlong(lines, i, approach.along);
        const b = pointAlong(lines, j, approach.alongOther);
        const meanScale = (scaleAlong(lines, i, approach.along) + scaleAlong(lines, j, approach.alongOther)) / 2;
        const width = dist(a, b) / meanScale;
        if (
          width >= room ||
          approachesPastEnd(lines, i, approach.along, b) ||
          approachesPastEnd(lines, j, approach.alongOther, a) ||
          isStyledToMeet(lines, i, j, midpoint(a, b), below * meanScale)
        ) {
          return;
        }
        room = width;
        best = { width: room, pinch: { kind: "strands", point: midpoint(a, b), between: [a, b] } };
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

const TAPER_SAMPLES = 4;

/**
 * Global width at which an outline point of the origin's ribbon, `scale` times as wide, just reaches the ribbon along
 * the piece `p -> p + d`, whose scale runs from `scaleStart` to `scaleEnd`; also where on the piece it does.
 */
function touchingWidth(
  px: number,
  py: number,
  dx: number,
  dy: number,
  nx: number,
  ny: number,
  scale: number,
  scaleStart: number,
  scaleEnd: number,
): { diameter: number; t: number } {
  if (scaleStart === scale && scaleEnd === scale) {
    const { diameter, t } = touchingDiameter(px, py, dx, dy, nx, ny);
    return { diameter: diameter / scale, t };
  }
  let diameter = Infinity;
  let at = 0;
  for (let k = 0; k <= TAPER_SAMPLES; k++) {
    const t = k / TAPER_SAMPLES;
    const [x, y] = [px + t * dx, py + t * dy];
    const other = scaleStart + t * (scaleEnd - scaleStart);
    // Half the width, h, solves |q - h scale n| = h other, with q the point of the piece.
    const a = scale * scale - other * other;
    const b = scale * (x * nx + y * ny);
    const c = x * x + y * y;
    const discriminant = b * b - a * c;
    const denominator = b + Math.sqrt(Math.max(0, discriminant));
    if (discriminant >= 0 && denominator > 1e-12 && (2 * c) / denominator < diameter) {
      diameter = (2 * c) / denominator;
      at = t;
    }
  }
  return { diameter, t: at };
}

/**
 * Ribbons overlap around a crossing, but each outline has to come clear of every other ribbon somewhere
 * before the next crossing, otherwise the hole beside it has closed.
 */
function limitByHoles({ lines, spans, grid, maxScale }: Centerlines, below: number): WidthLimit | null {
  const { x, y, next, prev, normalX, normalY, widthScale } = lines;
  const spanOf = new Int32Array(x.length).fill(-1);
  spans.forEach((span, s) => span.forEach((i) => (spanOf[i] = s)));
  let best: WidthLimit | null = null;
  let room = below;

  /** What stops the outline at point `i`, or null when it is open at `room`. */
  const limitAt = (i: number, side: 1 | -1): WidthLimit | null => {
    const nx = side * normalX[i]!;
    const ny = side * normalY[i]!;
    const ox = x[i]!;
    const oy = y[i]!;
    const scale = widthScale[i]!;
    const centerX = ox + (nx * room * scale) / 2;
    const centerY = oy + (ny * room * scale) / 2;
    const reach = (room / 2) * maxScale;
    let width = room;
    let touch: Vec2 | null = null;
    grid.forEachIn(centerX - reach, centerY - reach, centerX + reach, centerY + reach, (j) => {
      if (j === i || j === prev[i]) {
        return;
      }
      const dx = x[next[j]!]! - x[j]!;
      const dy = y[next[j]!]! - y[j]!;
      // Right beside itself a widening ribbon covers its own outline, which closes no hole.
      const isOwn = spanOf[j] === spanOf[i] || spanOf[next[j]!] === spanOf[i];
      const scaleOf = (point: number): number => (isOwn ? Math.min(scale, widthScale[point]!) : widthScale[point]!);
      const { diameter, t } = touchingWidth(x[j]! - ox, y[j]! - oy, dx, dy, nx, ny, scale, scaleOf(j), scaleOf(next[j]!));
      if (diameter < width) {
        width = diameter;
        touch = { x: x[j]! + t * dx, y: y[j]! + t * dy };
      }
    });
    if (touch === null) {
      return null;
    }
    const point = { x: ox + (nx * width * scale) / 2, y: oy + (ny * width * scale) / 2 };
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
        const here = limitAt(i, side);
        if (here === null) {
          widest = null;
          break;
        }
        if (widest === null || here.width > widest.width) {
          widest = here;
        }
      }
      if (widest !== null) {
        best = widest;
        room = widest.width;
      }
    }
  }
  return best;
}

function buildCenterlines(mesh: HalfEdgeMesh, subject: Subject, params: RibbonParams): Centerlines {
  const { topology, reachedVertices, exactSteps, meshParts } = subject;
  const lines = flattenCenterlines(topology, buildStrandCurves(mesh, topology, params), reachedVertices);
  const isMeasured = (i: number): boolean =>
    exactSteps === null || exactSteps[lines.strand[i]!]!.has(lines.step[i]!);
  const pieces = [...lines.x.keys()].filter((i) => lines.next[i]! >= 0 && isMeasured(i));
  const approached = topology.strands.map((strand) => getApproachedVertices(mesh, strand, params));
  return {
    lines,
    pieces,
    spans: lines.spans.filter((span) => span.every(isMeasured)),
    grid: buildPieceGrid(lines, pieces),
    maxScale: lines.widthScale.reduce((max, scale) => Math.max(max, scale), 0),
    approached: approached.some((steps) => steps.some((vertices) => vertices.length > 0)) ? approached : null,
    partOfStep: topology.strands.map(({ steps }) => steps.map(({ faceId }) => meshParts.ofFace.get(faceId))),
  };
}

/** Where centrelines built for `width` lack room for it; the costly neighbour pass only runs if nothing else does. */
function findWidthLimit(centerlines: Centerlines, subject: Subject, width: number): WidthLimit | null {
  const below = width * (1 - CLEARANCE_TOLERANCE);
  const byVertices = limitByVertices(centerlines, subject, below);
  return (
    limitByHoles(centerlines, byVertices?.width ?? below) ?? byVertices ?? limitByNeighbours(centerlines, below)
  );
}

/** The part of the knot around `limit`, whole spans at a time, as a hole can only be judged on all of its span. */
function cropAroundLimit(
  knot: Subject,
  { lines, spans, grid, maxScale }: Centerlines,
  { width, pinch: { point } }: WidthLimit,
): Subject {
  const reach = width * maxScale;
  const pieces = new Set<number>();
  grid.forEachIn(point.x - reach, point.y - reach, point.x + reach, point.y + reach, (i) => pieces.add(i));
  for (const span of spans) {
    if (span.some((i) => pieces.has(i))) {
      span.forEach((i) => pieces.add(i));
    }
  }
  const steps = [...pieces].map((i) => ({ strand: lines.strand[i]!, step: lines.step[i]! }));
  return {
    ...cropTopology(knot.topology, knot.reachedVertices, steps),
    vertices: knot.vertices.filter((v) => dist(v, point) <= reach),
    meshParts: knot.meshParts,
  };
}

/**
 * Find the widest global width at which all strands, at their own scales of it, clear mesh vertices and each other,
 * judging each candidate on curves rebuilt at that width. Corners styled to reach for a vertex may touch it, and each
 * other there; a moved turn may touch an end of its edge that it was moved towards.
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

  const knot: Subject = {
    topology,
    reachedVertices: topology.strands.map((strand) => getReachedVertices(mesh, strand, resolved)),
    vertices: mesh.getVertices(),
    meshParts: nameMeshParts(mesh),
    exactSteps: null,
  };
  // A width can fit above others that do not, so none is skipped. Most are ruled out by the same spot as
  // the one before, which takes rebuilding only the strands there.
  let spot: Subject | null = null;
  let pinch: RibbonPinch | null = null;
  let width = maxWidth;
  for (;;) {
    const params = { ...resolved, ribbonWidth: width };
    let limit = spot && findWidthLimit(buildCenterlines(mesh, spot, params), spot, width);
    if (limit === null) {
      const centerlines = buildCenterlines(mesh, knot, params);
      limit = findWidthLimit(centerlines, knot, width);
      if (limit === null) {
        return { ribbonWidth: width, pinch };
      }
      if (width > minWidth) {
        spot = cropAroundLimit(knot, centerlines, limit);
      }
    }
    pinch = limit.pinch;
    if (width === minWidth) {
      return { ribbonWidth: null, pinch };
    }
    width = Math.max(minWidth, (Math.ceil(width * WIDTHS_PER_UNIT - 1e-9) - 1) / WIDTHS_PER_UNIT);
  }
}
