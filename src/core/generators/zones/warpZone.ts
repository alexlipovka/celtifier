import type { Vec2 } from "../../math/index.ts";
import { dist, isConvexPolygon, signedArea } from "../../math/index.ts";
import type { ZoneArea } from "./drawnZone.ts";
import type { ZoneCells } from "./weaveZone.ts";

/** Most that a cell may grow or shrink in area before weaving anew looks better. */
const MOST_STRETCH = 1.8;
/** Least that the sharpest corner of a cell may keep of its sine, and a sine that is always enough. */
const LEAST_KEPT = 0.65;
const AMPLE_SINE = 0.75;

interface Corner {
  readonly from: Vec2;
  readonly by: Vec2;
}

const loopsOf = (areas: readonly ZoneArea[]): (readonly Vec2[])[] => areas.flatMap(({ outer, holes }) => [outer, ...holes]);

/** How each corner of `before` moved, or null when the outlines do not have the same corners. */
function matchCorners(before: readonly ZoneArea[], after: readonly ZoneArea[]): Corner[][] | null {
  const rest = loopsOf(after);
  const out: Corner[][] = [];
  for (const loop of loopsOf(before)) {
    let best: { readonly at: number; readonly shift: number; readonly cost: number } | null = null;
    for (const [at, other] of rest.entries()) {
      if (other.length !== loop.length || signedArea(other) > 0 !== signedArea(loop) > 0) {
        continue;
      }
      for (let shift = 0; shift < loop.length; shift++) {
        const cost = loop.reduce((sum, p, i) => sum + dist(p, other[(i + shift) % loop.length]!), 0);
        if (best === null || cost < best.cost) {
          best = { at, shift, cost };
        }
      }
    }
    if (best === null) {
      return null;
    }
    const { at, shift } = best;
    const [other] = rest.splice(at, 1);
    out.push(
      loop.map((from, i) => {
        const to = other![(i + shift) % loop.length]!;
        return { from, by: { x: to.x - from.x, y: to.y - from.y } };
      }),
    );
  }
  return rest.length === 0 ? out : null;
}

/** Where `p` goes when the corners move, by mean value coordinates: sides stay straight, the inside follows smoothly. */
function movePoint(p: Vec2, loops: readonly (readonly Corner[])[]): Vec2 {
  let sum = 0;
  let x = 0;
  let y = 0;
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length]!;
      const ax = a.from.x - p.x;
      const ay = a.from.y - p.y;
      const bx = b.from.x - p.x;
      const by = b.from.y - p.y;
      const ra = Math.hypot(ax, ay) || 1e-9;
      const rb = Math.hypot(bx, by) || 1e-9;
      const cross = ax * by - ay * bx;
      const tangent = (ra * rb - (ax * bx + ay * by)) / (Math.abs(cross) < 1e-9 ? 1e-9 : cross);
      sum += tangent / ra + tangent / rb;
      x += (tangent / ra) * a.by.x + (tangent / rb) * b.by.x;
      y += (tangent / ra) * a.by.y + (tangent / rb) * b.by.y;
    });
  }
  return { x: p.x + x / sum, y: p.y + y / sum };
}

function leastSine(corners: readonly Vec2[]): number {
  const n = corners.length;
  return Math.min(
    ...corners.map((q, i) => {
      const a = corners[(i + n - 1) % n]!;
      const b = corners[(i + 1) % n]!;
      const dot = (a.x - q.x) * (b.x - q.x) + (a.y - q.y) * (b.y - q.y);
      const cross = (a.x - q.x) * (b.y - q.y) - (a.y - q.y) * (b.x - q.x);
      return dot > 0 ? Math.abs(cross) / (dist(a, q) * dist(b, q) || 1) : 1;
    }),
  );
}

function keepsShape(before: readonly Vec2[], after: readonly Vec2[]): boolean {
  const growth = signedArea(after) / signedArea(before);
  const isRoomy = growth < MOST_STRETCH && growth > 1 / MOST_STRETCH;
  return isRoomy && isConvexPolygon(after) && leastSine(after) >= Math.min(AMPLE_SINE, LEAST_KEPT * leastSine(before));
}

/**
 * Bend cells woven for the areas `before` to fit `after`, so that a small change keeps the weave as it is. `unit` is the
 * length of 1 in `woven`, in the units of the areas. Returns null when that would spoil a cell.
 */
export function warpZone(
  woven: readonly ZoneCells[],
  before: readonly ZoneArea[],
  after: readonly ZoneArea[],
  unit: number,
): ZoneCells[] | null {
  const loops = matchCorners(before, after);
  if (loops === null) {
    return null;
  }
  const out: ZoneCells[] = [];
  for (const { points, cells } of woven) {
    const moved = points.map((p) => {
      const { x, y } = movePoint({ x: p.x * unit, y: p.y * unit }, loops);
      return { x: x / unit, y: y / unit };
    });
    if (!cells.every((cell) => keepsShape(cell.map((v) => points[v]!), cell.map((v) => moved[v]!)))) {
      return null;
    }
    out.push({ points: moved, cells });
  }
  return out;
}
