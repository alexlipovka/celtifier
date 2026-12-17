/**
 * Moves the places where a row of the weave ends: an inner point with three sides, on a side of a cell with five. Drawing
 * a line from it across that cell moves it one cell on, erasing the line that leads to it moves it one back. It is gone
 * once it gets to the outline or meets another end.
 */
import type { Vec2 } from "../../math/index.ts";
import { dist, midpoint, signedArea } from "../../math/index.ts";
import type { Cell } from "./cells.ts";

export interface RowMesh {
  readonly points: Vec2[];
  /** Loops that all turn the positive way. */
  cells: number[][];
  /** By point: the outline it lies on, undefined inside. */
  readonly ringOf: (number | undefined)[];
  /** Outline points that must stay. */
  readonly pinned: readonly boolean[];
}

export interface MoveCost {
  /** Price of an irregular spot at a point: higher where it shows more. */
  spot(p: Vec2): number;
  /** Wanted cell size at a point. */
  size(p: Vec2): number;
  /** Price of each cell a row is drawn or erased through, when cells there have the wanted size. */
  readonly perCell: number;
}

/** Price of a row through cells that are already off the wanted size in that direction, beyond some slack. */
const CROWDING = 10;
const SLACK = 0.05;
/** Width across a row, in cells, below which one more does not fit well. */
const NARROW = 1;
const LEAST_GAIN = 0.05;
const MOST_STEPS = 40;

interface RowEnd {
  readonly v: number;
  readonly cell: number;
}
type Direction = "extend" | "retract";
/** Where the end is after a step, "gone" when the row has run out, or "stuck" when the step is not possible. */
type Step = RowEnd | "gone" | "stuck";

const directed = (a: number, b: number): string => `${a},${b}`;

/** The cells before any end moves, with the owner of each directed side and the number of sides at each point. */
class Cells {
  readonly sides = new Map<string, number>();
  readonly degree = new Map<number, number>();

  constructor(readonly mesh: RowMesh) {
    mesh.cells.forEach((cell, k) =>
      cell.forEach((a, i) => {
        const b = cell[(i + 1) % cell.length]!;
        if (!this.sides.has(directed(b, a))) {
          this.degree.set(a, (this.degree.get(a) ?? 0) + 1);
          this.degree.set(b, (this.degree.get(b) ?? 0) + 1);
        }
        this.sides.set(directed(a, b), k);
      }),
    );
  }
}

/** Cells while one end moves through them. Only what differs is stored, so dropping a draft undoes it. */
class Draft {
  /** Sides split by a new point, whose index is `firstNew` plus the place here. */
  readonly added: { readonly a: number; readonly b: number }[] = [];
  readonly touched = new Set<number>();
  readonly degree = new Map<number, number>();
  readonly firstNew: number;
  /** Null for cells and sides that are gone. New cells come after the old. */
  private readonly cells = new Map<number, number[] | null>();
  private readonly sides = new Map<string, number | null>();
  private cellCount: number;

  constructor(private readonly base: Cells) {
    this.firstNew = base.mesh.points.length;
    this.cellCount = base.mesh.cells.length;
  }

  cell(k: number): Cell | null {
    const own = this.cells.get(k);
    return own === undefined ? (this.base.mesh.cells[k] ?? null) : own;
  }

  loopFrom(k: number, v: number): number[] {
    const loop = this.cell(k)!;
    const i = loop.indexOf(v);
    return [...loop.slice(i), ...loop.slice(0, i)];
  }

  cellAt(a: number, b: number): number | undefined {
    const key = directed(a, b);
    const own = this.sides.get(key);
    return own === undefined ? this.base.sides.get(key) : (own ?? undefined);
  }

  degreeOf(v: number): number {
    return this.degree.get(v) ?? this.base.degree.get(v) ?? 0;
  }

  isRim(v: number): boolean {
    if (v < this.firstNew) {
      return this.base.mesh.ringOf[v] !== undefined;
    }
    const { a, b } = this.added[v - this.firstNew]!;
    return [a, b].some((w) => this.cellAt(w, v) === undefined || this.cellAt(v, w) === undefined);
  }

  isPinned(v: number): boolean {
    return this.base.mesh.pinned[v] === true;
  }

  place(v: number): Vec2 {
    if (v < this.firstNew) {
      return this.base.mesh.points[v]!;
    }
    const { a, b } = this.added[v - this.firstNew]!;
    return midpoint(this.place(a), this.place(b));
  }

  splitSide(a: number, b: number): number {
    const v = this.firstNew + this.added.length;
    this.added.push({ a, b });
    this.degree.set(v, 3);
    return v;
  }

  add(loop: number[]): void {
    this.set(this.cellCount++, loop);
  }

  set(k: number, loop: number[] | null): void {
    this.cell(k)?.forEach((v, i, old) => {
      const w = old[(i + 1) % old.length]!;
      if (this.cellAt(v, w) === k) {
        this.sides.set(directed(v, w), null);
      }
    });
    this.cells.set(k, loop);
    loop?.forEach((v, i) => this.sides.set(directed(v, loop[(i + 1) % loop.length]!), k));
    this.touched.add(k);
  }
}

/** Draw the row one cell on. */
function extend(draft: Draft, { v, cell }: RowEnd): Step {
  const loop = draft.loopFrom(cell, v);
  if (loop.length === 6) {
    // Two extra points: join them when they face each other.
    const far = loop[3]!;
    if (draft.degreeOf(far) !== 3 || draft.isRim(far)) {
      return "stuck";
    }
    draft.set(cell, loop.slice(0, 4));
    draft.add([v, far, loop[4]!, loop[5]!]);
    draft.degree.set(v, draft.degreeOf(v) + 1);
    draft.degree.set(far, draft.degreeOf(far) + 1);
    return "gone";
  }
  if (loop.length !== 5) {
    return "stuck";
  }
  const [, b, c, d, a] = loop as [number, number, number, number, number];
  const beyond = draft.cellAt(d, c);
  const u = draft.splitSide(c, d);
  draft.set(cell, [v, b, c, u]);
  draft.add([v, u, d, a]);
  draft.degree.set(v, draft.degreeOf(v) + 1);
  if (beyond === undefined) {
    return "gone";
  }
  const next = draft.cell(beyond)!;
  const i = next.indexOf(d);
  draft.set(beyond, [...next.slice(0, i + 1), u, ...next.slice(i + 1)]);
  return { v: u, cell: beyond };
}

/** Erase the last cell of the row. */
function retract(draft: Draft, { v, cell }: RowEnd): Step {
  const loop = draft.loopFrom(cell, v);
  const left = draft.cellAt(v, loop.at(-1)!);
  const right = draft.cellAt(loop[1]!, v);
  if (left === undefined || right === undefined || left === right) {
    return "stuck";
  }
  // Both hold the line from `v` to `w`: it ends the left loop and starts the right one.
  const leftLoop = draft.loopFrom(left, v);
  const rightLoop = draft.loopFrom(right, v);
  const w = leftLoop.at(-1)!;
  if (w !== rightLoop[1]) {
    return "stuck";
  }
  const joined = [...leftLoop.slice(1), ...rightLoop.slice(2)];
  if (new Set(joined).size !== joined.length || joined.length > 6) {
    return "stuck";
  }
  const isRim = draft.isRim(w);
  const degree = draft.degreeOf(w) - 1;
  if (!isRim && degree < 3) {
    return "stuck";
  }
  draft.set(cell, loop.slice(1));
  draft.set(left, null);
  draft.degree.set(v, 0);
  if (isRim && degree === 2 && !draft.isPinned(w)) {
    draft.set(right, joined.filter((x) => x !== w));
    draft.degree.set(w, 0);
    return "gone";
  }
  draft.set(right, joined);
  draft.degree.set(w, degree);
  return !isRim && degree === 3 && joined.length === 5 ? { v: w, cell: right } : "gone";
}

const STEPS: Record<Direction, (draft: Draft, end: RowEnd) => Step> = { extend, retract };

interface Plan {
  readonly draft: Draft;
  readonly gain: number;
}

/** Best of all the places one end can get to in one direction. */
function planMove(cells: Cells, end: RowEnd, direction: Direction, cost: MoveCost, looseness: readonly number[]): Plan | null {
  const { points, cells: oldCells } = cells.mesh;
  const untouched = new Draft(cells);
  /** Price of the irregular spots among the given cells and points. */
  const price = (draft: Draft, among: Iterable<number>, spots: Iterable<number>): number => {
    let sum = 0;
    for (const k of among) {
      const cell = draft.cell(k);
      if (cell && cell.length !== 4) {
        sum += Math.abs(cell.length - 4) * cost.spot(draft.place(cell[0]!));
      }
    }
    for (const v of spots) {
      const degree = draft.degreeOf(v);
      if (degree !== 0 && !draft.isRim(v)) {
        sum += Math.abs(degree - 4) * cost.spot(draft.place(v));
      }
    }
    return sum;
  };

  const draft = new Draft(cells);
  let at: RowEnd = end;
  let paid = 0;
  let bestGain = LEAST_GAIN;
  let bestLength = 0;
  for (let length = 1; length <= MOST_STEPS; length++) {
    const loose = looseness[at.cell] ?? 0;
    const next = STEPS[direction](draft, at);
    if (next === "stuck") {
      break;
    }
    paid += cost.perCell + CROWDING * Math.max(0, (direction === "extend" ? -loose : loose) - SLACK);
    const split = draft.added[length - 1];
    if (split) {
      // Rows packed side by side can have the right area and still be too narrow to take one more between them.
      const across = dist(draft.place(split.a), draft.place(split.b)) / cost.size(draft.place(draft.firstNew + length - 1));
      paid += CROWDING * Math.max(0, NARROW - across);
    }
    const was = [...draft.touched].filter((k) => k < oldCells.length);
    const spots = [...draft.degree.keys()];
    const before = price(untouched, was, spots.filter((v) => v < points.length));
    const gain = before - price(draft, draft.touched, spots) - paid;
    if (gain > bestGain) {
      bestGain = gain;
      bestLength = length;
    }
    if (next === "gone") {
      break;
    }
    at = next;
  }
  return bestLength === 0 ? null : { draft: replay(cells, end, direction, bestLength), gain: bestGain };
}

function replay(cells: Cells, end: RowEnd, direction: Direction, length: number): Draft {
  const draft = new Draft(cells);
  let at: Step = end;
  for (let k = 0; k < length && typeof at !== "string"; k++) {
    at = STEPS[direction](draft, at);
  }
  return draft;
}

/** How far cells are from their wanted area, as a logarithm, averaged with the cells around: above 0 is too big. */
function findLooseness({ mesh, sides }: Cells, cost: MoveCost): number[] {
  const corners = mesh.cells.map((cell) => cell.map((v) => mesh.points[v]!));
  let now = corners.map((ps) => {
    const center = { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
    return Math.log(Math.max(1e-6, Math.abs(signedArea(ps))) / cost.size(center) ** 2);
  });
  const beside = mesh.cells.map((cell) =>
    cell.flatMap((v, i) => sides.get(directed(cell[(i + 1) % cell.length]!, v)) ?? []),
  );
  for (let round = 0; round < 6; round++) {
    const from = now;
    now = beside.map((others, k) => others.reduce((sum, o) => sum + from[o]!, from[k]!) / (others.length + 1));
  }
  return now;
}

/** Move row ends wherever that pays off, best first, each through cells no other one has changed. Returns how many. */
export function moveRowEnds(mesh: RowMesh, cost: MoveCost): number {
  const cells = new Cells(mesh);
  const looseness = findLooseness(cells, cost);
  const plans: Plan[] = [];
  mesh.cells.forEach((loop, cell) => {
    if (loop.length !== 5) {
      return;
    }
    for (const v of loop) {
      if (mesh.ringOf[v] !== undefined || cells.degree.get(v) !== 3) {
        continue;
      }
      for (const direction of ["extend", "retract"] as const) {
        const plan = planMove(cells, { v, cell }, direction, cost, looseness);
        if (plan) {
          plans.push(plan);
        }
      }
    }
  });

  const oldCells = mesh.cells;
  const changed = new Set<number>();
  const out: (number[] | null)[] = [...oldCells];
  let moved = 0;
  for (const { draft } of plans.sort((a, b) => b.gain - a.gain)) {
    // Cells beside the changed ones share their points, whose sides would be counted wrongly.
    const near = [...draft.touched].flatMap((k) => oldCells[k] ?? []);
    if (near.some((v) => changed.has(v))) {
      continue;
    }
    near.forEach((v) => changed.add(v));
    const shift = mesh.points.length - draft.firstNew;
    const rename = (v: number): number => (v < draft.firstNew ? v : v + shift);
    draft.added.forEach(({ a, b }, i) => {
      mesh.points.push(midpoint(mesh.points[rename(a)]!, mesh.points[rename(b)]!));
      mesh.ringOf.push(draft.isRim(draft.firstNew + i) ? mesh.ringOf[rename(a)] : undefined);
    });
    for (const k of draft.touched) {
      const loop = draft.cell(k)?.map(rename) ?? null;
      if (k < oldCells.length) {
        out[k] = loop;
      } else if (loop) {
        out.push(loop);
      }
    }
    moved++;
  }
  mesh.cells = out.filter((loop) => loop !== null);
  return moved;
}
