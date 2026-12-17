import type { Vec2 } from "../../math/index.ts";
import { dist, isConvexPolygon, signedArea } from "../../math/index.ts";

/** Cells as loops of point indices. */
export type Cell = readonly number[];

const undirected = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);

function sidesOf(cell: Cell): string[] {
  return cell.map((v, i) => undirected(v, cell[(i + 1) % cell.length]!));
}

/** Furthest a corner of a merged quad may be from a right angle, in radians. */
const MOST_SKEW = 1.05;

/** Merge triangles into quads, squarest first. */
export function pairIntoQuads(points: readonly Vec2[], triangles: readonly number[][]): number[][] {
  const bySide = new Map<string, { readonly a: number; readonly b: number; readonly triangles: number[] }>();
  triangles.forEach((triangle, t) =>
    triangle.forEach((v, i) => {
      const w = triangle[(i + 1) % 3]!;
      const key = undirected(v, w);
      const side = bySide.get(key);
      if (side) {
        side.triangles.push(t);
      } else {
        bySide.set(key, { a: Math.min(v, w), b: Math.max(v, w), triangles: [t] });
      }
    }),
  );
  const options: { readonly first: number; readonly second: number; readonly quad: number[]; readonly skew: number }[] = [];
  for (const { a, b, triangles: [first, second] } of bySide.values()) {
    if (first === undefined || second === undefined) {
      continue;
    }
    const tip = (t: number): number => triangles[t]!.find((v) => v !== a && v !== b)!;
    const quad = [a, tip(first), b, tip(second)];
    const corners = quad.map((v) => points[v]!);
    const skew = Math.max(
      ...corners.map((q, i) => {
        const p = corners[(i + 3) % 4]!;
        const r = corners[(i + 1) % 4]!;
        const cos = ((p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y)) / (dist(p, q) * dist(r, q));
        return Math.abs(Math.acos(cos) - Math.PI / 2);
      }),
    );
    if (skew < MOST_SKEW && isConvexPolygon(corners)) {
      options.push({ first, second, quad, skew });
    }
  }
  const used = new Set<number>();
  const cells: number[][] = [];
  for (const { first, second, quad } of options.sort((p, q) => p.skew - q.skew)) {
    if (!used.has(first) && !used.has(second)) {
      used.add(first).add(second);
      cells.push(quad);
    }
  }
  return [...cells, ...triangles.filter((_, t) => !used.has(t))];
}

/** Loops all turning the same way as the positive direction of `signedArea`. */
export function orientCells(points: readonly Vec2[], cells: readonly number[][]): number[][] {
  return cells.map((cell) => (signedArea(cell.map((v) => points[v]!)) > 0 ? cell : [...cell].reverse()));
}

/** The two cells that a merged one was made of, in case it cannot be made convex. */
export type MergedFrom = Map<Cell, readonly [number[], number[]]>;

const MAX_SIDES = 6;

/**
 * Join triangles with a neighbour, as three strands round a triangle leave no room. The result may be slightly hollow,
 * for relaxing to round out. Points before `rim` are on the outline.
 */
export function mergeTriangles(points: readonly Vec2[], given: readonly number[][], parts: MergedFrom, rim: number): number[][] {
  const cells = orientCells(points, given);
  cells.forEach((cell, k) => {
    const made = parts.get(given[k]!);
    if (made) {
      parts.set(cell, made);
    }
  });
  const bySide = new Map<string, number>();
  const cellsAround = new Map<number, number>();
  cells.forEach((cell, k) =>
    cell.forEach((v, i) => {
      bySide.set(`${v},${cell[(i + 1) % cell.length]!}`, k);
      cellsAround.set(v, (cellsAround.get(v) ?? 0) + 1);
    }),
  );

  interface Option {
    readonly triangle: number;
    readonly other: number;
    readonly side: readonly [number, number];
    readonly joined: number[];
    readonly cost: number;
  }
  const options: Option[] = [];
  cells.forEach((cell, triangle) => {
    if (cell.length !== 3) {
      return;
    }
    cell.forEach((a, i) => {
      const b = cell[(i + 1) % 3]!;
      const tip = cell[(i + 2) % 3]!;
      const other = bySide.get(`${b},${a}`);
      if (other === undefined) {
        return;
      }
      const neighbour = cells[other]!;
      if (neighbour.length >= MAX_SIDES || neighbour.includes(tip)) {
        return;
      }
      const at = neighbour.indexOf(b);
      const joined = [...neighbour.slice(0, at + 1), tip, ...neighbour.slice(at + 1)];
      const corner = worstCorner(joined.map((v) => points[v]!));
      if (corner > -0.2) {
        options.push({ triangle, other, side: [a, b], joined, cost: 0.12 * joined.length - Math.min(corner, 0.8) });
      }
    });
  });

  const out: (number[] | null)[] = [...cells];
  for (const { triangle, other, side, joined } of options.sort((p, q) => p.cost - q.cost)) {
    if (out[triangle] !== cells[triangle] || out[other] !== cells[other]) {
      continue;
    }
    // An inner point needs three cells round it, or two of them cannot both be convex there.
    if (side.some((v) => cellsAround.get(v)! < (v < rim ? 2 : 4))) {
      continue;
    }
    for (const v of side) {
      cellsAround.set(v, cellsAround.get(v)! - 1);
    }
    parts.set(joined, [cells[triangle]!, cells[other]!]);
    out[triangle] = joined;
    out[other] = null;
  }
  return out.filter((cell) => cell !== null);
}

/** Undo merges that relaxing did not make convex. */
export function splitHollowCells(points: readonly Vec2[], cells: readonly number[][], parts: MergedFrom): number[][] {
  return cells.flatMap((cell) => {
    const made = parts.get(cell);
    return made && worstCorner(cell.map((v) => points[v]!)) < 0.05 ? splitHollowCells(points, made, parts) : [cell];
  });
}

/** Sine of the flattest or sharpest corner, below 0 when the cell is not convex. */
function worstCorner(corners: readonly Vec2[]): number {
  const n = corners.length;
  let area = 0;
  const sines = corners.map((q, i) => {
    const p = corners[(i + n - 1) % n]!;
    const r = corners[(i + 1) % n]!;
    area += q.x * r.y - q.y * r.x;
    return ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)) / (dist(p, q) * dist(q, r) || 1);
  });
  const worst = Math.min(1, ...sines.map((sine) => sine * Math.sign(area)));
  return worst > 0 && !isConvexPolygon(corners) ? -0.01 : worst;
}

function countSides(cells: readonly Cell[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const side of cells.flatMap(sidesOf)) {
    count.set(side, (count.get(side) ?? 0) + 1);
  }
  return count;
}

/** Sine of the sharpest corner below a right angle, or 1 without any. */
function sharpestCorner(corners: readonly Vec2[]): number {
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

/** Least sine that a corner of a cell on the outline may have. */
const LEAST_CORNER = 0.3;
const LEAST_TRIANGLE_CORNER = 0.42;

/** `cell` without nearly straight corners that no other cell has, which a pointed end is better off without. */
function straightenEnd(points: readonly Vec2[], cell: number[], cellsAround: ReadonlyMap<number, number>): number[] {
  let kept = cell;
  for (const v of cell) {
    const i = kept.indexOf(v);
    const q = points[v]!;
    const p = points[kept[(i + kept.length - 1) % kept.length]!]!;
    const r = points[kept[(i + 1) % kept.length]!]!;
    const isFlat =
      (p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y) < 0 &&
      Math.abs((p.x - q.x) * (r.y - q.y) - (p.y - q.y) * (r.x - q.x)) < LEAST_CORNER * dist(p, q) * dist(r, q);
    if (isFlat && kept.length > 3 && cellsAround.get(v) === 1) {
      kept = kept.filter((w) => w !== v);
    }
  }
  return kept;
}

/**
 * Drop slivers on the outline, where strands would be squeezed together, and cells left alone, which are stray rings.
 * A corner that is nearly straight squeezes nothing, so it does not cost a cell that others hang on to.
 */
export function trimOutline(points: readonly Vec2[], cells: readonly number[][]): number[][] {
  let kept = [...cells];
  for (;;) {
    const cellsAround = new Map<number, number>();
    for (const v of kept.flat()) {
      cellsAround.set(v, (cellsAround.get(v) ?? 0) + 1);
    }
    const sides = countSides(kept);
    kept = kept.map((cell) =>
      sidesOf(cell).filter((side) => sides.get(side) === 2).length === 1 ? straightenEnd(points, cell, cellsAround) : cell,
    );
    const count = countSides(kept);
    const next = kept.filter((cell) => {
      const shared = sidesOf(cell).filter((side) => count.get(side) === 2).length;
      if (shared === cell.length) {
        return true;
      }
      const corners = cell.map((v) => points[v]!);
      const worst = worstCorner(corners);
      if (cell.length === 3) {
        return worst > LEAST_TRIANGLE_CORNER;
      }
      return worst > LEAST_CORNER || (shared > 1 && worst > 0 && sharpestCorner(corners) > LEAST_CORNER);
    });
    if (next.length === kept.length) {
      return kept.filter((cell) => sidesOf(cell).some((side) => count.get(side)! > 1));
    }
    kept = next;
  }
}
