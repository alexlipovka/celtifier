import type { Vec2 } from "../../math/index.ts";
import { dist, isConvexPolygon, signedArea } from "../../math/index.ts";
import type { Cell } from "./cells.ts";
import type { Ring } from "./outline.ts";

/** How strongly cells are pulled to a regular shape, and to the area their place asks for. */
export interface Pull {
  readonly shape: number;
  readonly area: number;
}

/** Where a point lies on the outline. Pinned ones do not move, others slide along it. */
export interface RimPlace {
  readonly ring: Ring;
  readonly pinned: boolean;
}

/** The sharpest and flattest corners that relaxing may make, in degrees. Evening out area alone makes thin wedges. */
const SHARPEST = 60;
const FLATTEST = 165;
const COS_SHARPEST = Math.cos((SHARPEST * Math.PI) / 180);
const COS_FLATTEST = Math.cos((FLATTEST * Math.PI) / 180);

/** Sides shorter than this, over the side of a square as big as the cell, leave no room for a strand to cross them. */
const SHORTEST_SIDE = 0.5;

/** A point that moves by less than this share of a cell in a round has come to rest. */
const STILL = 0.002;

/** A regular polygon with the area of a square of side 1. */
function regularShape(sides: number): Vec2[] {
  const r = Math.sqrt(2 / (sides * Math.sin((2 * Math.PI) / sides)));
  return Array.from({ length: sides }, (_, i) => ({
    x: r * Math.cos((2 * Math.PI * i) / sides),
    y: r * Math.sin((2 * Math.PI * i) / sides),
  }));
}

export interface RelaxOptions {
  rimOf(v: number): RimPlace | null;
  /** Wanted cell size at a point. */
  sizeAt(p: Vec2): number;
  readonly rounds: number;
  readonly pull: Pull;
}

/** Move `points` so that cells get more regular or more equal in area, never making a bad corner worse. */
export function relaxCells(points: Vec2[], cells: readonly Cell[], { rimOf, sizeAt, rounds, pull }: RelaxOptions): void {
  const x = Float64Array.from(points, (p) => p.x);
  const y = Float64Array.from(points, (p) => p.y);
  /** Corners of all cells in one row: those of cell `k` are entries `start[k]` up to `start[k + 1]`. */
  const loop = Int32Array.from(cells.flat());
  const start = new Int32Array(cells.length + 1);
  const cellsOf: number[][] = points.map(() => []);
  const cornersOf: number[][] = points.map(() => []);
  cells.forEach((cell, k) => {
    start[k + 1] = start[k]! + cell.length;
    cell.forEach((v, i) => {
      cellsOf[v]!.push(k);
      cornersOf[v]!.push(start[k]! + i);
    });
  });
  const rims = points.map((_, v) => rimOf(v));

  /** The regular shape each cell is pulled towards, run the same way round as the cell. */
  const shapeX = new Float64Array(loop.length);
  const shapeY = new Float64Array(loop.length);
  const turns = cells.map((cell, k) => {
    let area = 0;
    cell.forEach((v, i) => {
      const w = cell[(i + 1) % cell.length]!;
      area += x[v]! * y[w]! - x[w]! * y[v]!;
    });
    const turn = area > 0 ? 1 : -1;
    regularShape(cell.length).forEach((p, i) => {
      shapeX[start[k]! + i] = p.x;
      shapeY[start[k]! + i] = turn * p.y;
    });
    return turn;
  });

  /** Where each cell wants each of its corners. */
  const wishX = new Float64Array(loop.length);
  const wishY = new Float64Array(loop.length);
  const mostSides = cells.reduce((most, cell) => Math.max(most, cell.length), 0);
  const pushX = new Float64Array(mostSides);
  const pushY = new Float64Array(mostSides);
  const pullCell = (k: number): void => {
    const from = start[k]!;
    const n = start[k + 1]! - from;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i++) {
      cx += x[loop[from + i]!]!;
      cy += y[loop[from + i]!]!;
    }
    cx /= n;
    cy /= n;
    const wanted = sizeAt({ x: cx, y: cy });

    // The turn and scale that bring the shape closest to the cell, and the shortest move that gives it its area: each
    // corner goes square to the line between its neighbours.
    let a = 0;
    let b = 0;
    let norm = 0;
    let area = 0;
    let steep = 0;
    for (let i = 0; i < n; i++) {
      const v = loop[from + i]!;
      const before = loop[from + (i === 0 ? n - 1 : i - 1)]!;
      const after = loop[from + (i === n - 1 ? 0 : i + 1)]!;
      const dx = x[v]! - cx;
      const dy = y[v]! - cy;
      const tx = shapeX[from + i]!;
      const ty = shapeY[from + i]!;
      a += tx * dx + ty * dy;
      b += tx * dy - ty * dx;
      norm += tx * tx + ty * ty;
      area += (x[v]! * y[after]! - x[after]! * y[v]!) / 2;
      pushX[i] = (y[after]! - y[before]!) / 2;
      pushY[i] = (x[before]! - x[after]!) / 2;
      steep += pushX[i]! ** 2 + pushY[i]! ** 2;
    }
    const scale = Math.hypot(a, b) / norm || 1e-9;
    const to = (scale + 0.5 * (wanted - scale)) / scale / norm;
    const off = (((turns[k]! * wanted ** 2 - area) / steep) * n) / 2;
    const total = pull.shape + pull.area;
    for (let i = 0; i < n; i++) {
      const v = loop[from + i]!;
      const tx = shapeX[from + i]!;
      const ty = shapeY[from + i]!;
      wishX[from + i] = (pull.shape * (cx + to * (a * tx - b * ty)) + pull.area * (x[v]! + off * pushX[i]!)) / total;
      wishY[from + i] = (pull.shape * (cy + to * (b * tx + a * ty)) + pull.area * (y[v]! + off * pushY[i]!)) / total;
    }
  };

  const along: (number | undefined)[] = [];
  const rooms = cells.map((_, k) => cellRoom(x, y, loop, start[k]!, start[k + 1]!));
  const changed: number[] = [];
  // Only cells with a corner that moved in the round before want anything new.
  const awake = new Uint8Array(cells.length).fill(1);
  const next = new Uint8Array(cells.length);

  /** Move one point to where its cells want it, unless that spoils a corner. Returns whether it is still on its way. */
  const movePoint = (v: number, rim: RimPlace | null): boolean => {
    const corners = cornersOf[v]!;
    let sumX = 0;
    let sumY = 0;
    for (const corner of corners) {
      sumX += wishX[corner]!;
      sumY += wishY[corner]!;
    }
    const old = { x: x[v]!, y: y[v]! };
    let to = {
      x: old.x + 0.6 * (sumX / corners.length - old.x),
      y: old.y + 0.6 * (sumY / corners.length - old.y),
    };
    const size = sizeAt(old);
    if (rim) {
      along[v] ??= rim.ring.project(old).t;
      along[v] = rim.ring.project(to, along[v], size).t;
      to = rim.ring.at(along[v]);
    }
    const beside = cellsOf[v]!;
    let before = 1;
    let after = 1;
    x[v] = to.x;
    y[v] = to.y;
    beside.forEach((k, i) => {
      changed[i] = cellRoom(x, y, loop, start[k]!, start[k + 1]!);
      before = Math.min(before, rooms[k]!);
      after = Math.min(after, changed[i]!);
    });
    const moved = dist(to, old);
    if (moved > 0.4 * size || after < before) {
      x[v] = old.x;
      y[v] = old.y;
      along[v] = undefined;
      return false;
    }
    beside.forEach((k, i) => {
      rooms[k] = changed[i]!;
    });
    return moved > STILL * size;
  };

  for (let round = 0; round < rounds; round++) {
    for (let k = 0; k < cells.length; k++) {
      if (awake[k]) {
        pullCell(k);
      }
    }
    next.fill(0);
    let isMoving = false;
    for (let v = 0; v < points.length; v++) {
      const rim = rims[v]!;
      if (rim?.pinned || !cellsOf[v]!.some((k) => awake[k])) {
        continue;
      }
      if (movePoint(v, rim)) {
        isMoving = true;
        for (const k of cellsOf[v]!) {
          next[k] = 1;
        }
      }
    }
    if (!isMoving) {
      break;
    }
    awake.set(next);
  }
  for (let v = 0; v < points.length; v++) {
    points[v] = { x: x[v]!, y: y[v]! };
  }
}

/** 1 when every corner is between `SHARPEST` and `FLATTEST` and no side is below `SHORTEST_SIDE`, less the further off. */
function cellRoom(x: Float64Array, y: Float64Array, loop: Int32Array, from: number, end: number): number {
  let area = 0;
  for (let i = from; i < end; i++) {
    const p = loop[i]!;
    const q = loop[i + 1 === end ? from : i + 1]!;
    area += x[p]! * y[q]! - x[q]! * y[p]!;
  }
  const side = Math.sign(area);
  const shortest = SHORTEST_SIDE * Math.sqrt(Math.abs(area) / 2);
  let least = 1;
  let p = loop[end - 1]!;
  let q = loop[from]!;
  for (let i = from; i < end; i++) {
    const r = loop[i + 1 === end ? from : i + 1]!;
    const ax = x[q]! - x[p]!;
    const ay = y[q]! - y[p]!;
    const bx = x[r]! - x[q]!;
    const by = y[r]! - y[q]!;
    least = Math.min(least, Math.sqrt(bx * bx + by * by) / shortest);
    const cross = (ax * by - ay * bx) * side;
    const dot = ax * bx + ay * by;
    const cos = -dot / Math.sqrt((ax * ax + ay * ay) * (bx * bx + by * by));
    if (!(cross > 0 && cos <= COS_SHARPEST && cos >= COS_FLATTEST)) {
      const angle = 180 - (Math.atan2(cross, dot) * 180) / Math.PI;
      least = Math.min(least, angle / SHARPEST, (180 - angle) / (180 - FLATTEST));
    }
    p = q;
    q = r;
  }
  return least;
}

/** Length of the shortest side over that of a square as big as the cell. */
function findShortestSide(corners: readonly Vec2[]): number {
  const sides = corners.map((p, i) => dist(p, corners[(i + 1) % corners.length]!));
  return Math.min(...sides) / Math.sqrt(Math.abs(signedArea(corners)));
}

/** Sides may reach this far outside, in cells of the picture's grid, before they are worth moving. */
const LEAST_OVERHANG = 0.02;

/** The place of a side furthest outside the outline, and the move that brings it back. */
function findOverhang(a: Vec2, b: Vec2, rings: readonly Ring[], isInside: (p: Vec2) => boolean): { readonly reach: number; readonly move: Vec2 } {
  let reach = 0;
  let move = { x: 0, y: 0 };
  for (const k of [0.25, 0.5, 0.75]) {
    const p = { x: a.x + k * (b.x - a.x), y: a.y + k * (b.y - a.y) };
    if (isInside(p)) {
      continue;
    }
    const places = rings.map((ring) => ({ ring, ...ring.project(p) }));
    const { ring, t, d } = places.reduce((near, other) => (other.d < near.d ? other : near));
    if (d > reach) {
      const q = ring.at(t);
      reach = d;
      move = { x: q.x - p.x, y: q.y - p.y };
    }
  }
  return { reach, move };
}

/** Leave out cells with a side more than `most` outside the outline, where they would lie on another zone. */
export function dropOverhangs(
  points: readonly Vec2[],
  cells: readonly number[][],
  rings: readonly Ring[],
  isInside: (p: Vec2) => boolean,
  most: number,
): number[][] {
  return cells.filter((cell) =>
    cell.every((a, i) => findOverhang(points[a]!, points[cell[(i + 1) % cell.length]!]!, rings, isInside).reach <= most),
  );
}

/** A long straight side can cut across a hollow in the outline, into the next zone. Move such sides back inside. */
export function pullSidesInside(
  points: Vec2[],
  cells: readonly Cell[],
  isRim: (v: number) => boolean,
  rings: readonly Ring[],
  isInside: (p: Vec2) => boolean,
): void {
  const cellsOf: number[][] = points.map(() => []);
  cells.forEach((cell, k) => cell.forEach((v) => cellsOf[v]!.push(k)));

  const shortestAround = (v: number): number =>
    Math.min(...cellsOf[v]!.map((k) => findShortestSide(cells[k]!.map((u) => points[u]!))));

  const tryMove = (v: number, by: Vec2): boolean => {
    const old = points[v]!;
    const before = shortestAround(v);
    points[v] = { x: old.x + by.x, y: old.y + by.y };
    const isSound =
      cellsOf[v]!.every((k) => isConvexPolygon(cells[k]!.map((u) => points[u]!), 1e-3)) &&
      shortestAround(v) >= Math.min(before, SHORTEST_SIDE);
    if (!isSound) {
      points[v] = old;
    }
    return isSound;
  };

  for (let round = 0; round < 4; round++) {
    for (const cell of cells) {
      cell.forEach((a, i) => {
        const b = cell[(i + 1) % cell.length]!;
        if (!isRim(a) || !isRim(b)) {
          return;
        }
        const { reach, move } = findOverhang(points[a]!, points[b]!, rings, isInside);
        if (reach < LEAST_OVERHANG) {
          return;
        }
        for (const v of [a, b]) {
          // As far as the cells there allow.
          [1, 0.5, 0.25].some((share) => tryMove(v, { x: share * move.x, y: share * move.y }));
        }
      });
    }
  }
}
