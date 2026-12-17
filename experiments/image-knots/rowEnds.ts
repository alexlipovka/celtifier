/**
 * Moves the places where a row of the weave ends: an inner point with three sides, on a side of a cell with five. Drawing
 * a line from it across that cell moves it one cell on, erasing the line that leads to it moves it one back. It is gone
 * once it gets to the outline or meets another end.
 */
import type { Vec2 } from "../../src/core/index.ts";

export interface RowMesh {
  readonly points: Vec2[];
  /** Counter-clockwise loops of points. */
  faces: number[][];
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
  readonly longest: number;
}

/** Price of a row through cells that are already off the wanted size in that direction, beyond some slack. */
const CROWDING = 10;
const SLACK = 0.05;
/** Width across a row, in cells, below which one more does not fit well. */
const NARROW = 1.0;

interface End { readonly v: number; readonly face: number }
type Change = "extend" | "retract";

/** One zone's cells while ends move through them. Changes are made on a copy and kept only if they pay off. */
class Draft {
  /** Only the cells that differ, null for ones that are gone. New ones come after the old. */
  private readonly faces = new Map<number, number[] | null>();
  private faceCount: number;
  readonly added: { readonly a: number; readonly b: number }[] = [];
  readonly touched = new Set<number>();
  private readonly base: Cells;
  private readonly sides = new Map<string, number | null>();
  readonly degree = new Map<number, number>();
  constructor(base: Cells, readonly firstNew: number) {
    this.base = base;
    this.faceCount = base.faces.length;
  }
  face(k: number): number[] | null { const own = this.faces.get(k); return own === undefined ? this.base.faces[k] ?? null : own; }
  add(loop: number[]): void { this.set(this.faceCount++, loop); }
  faceAt(a: number, b: number): number | undefined {
    const own = this.sides.get(`${a},${b}`);
    return own === undefined ? this.base.sides.get(`${a},${b}`) : own ?? undefined;
  }
  degreeOf(v: number): number { return this.degree.get(v) ?? this.base.degree.get(v) ?? 0; }
  isRim(v: number): boolean {
    if (v < this.firstNew) return this.base.mesh.ringOf[v] !== undefined;
    const { a, b } = this.added[v - this.firstNew]!;
    return this.faceAt(a, v) === undefined || this.faceAt(v, a) === undefined || this.faceAt(b, v) === undefined || this.faceAt(v, b) === undefined;
  }
  isPinned(v: number): boolean { return this.base.mesh.pinned[v] === true; }
  turn(v: number, by: number): void { this.degree.set(v, this.degreeOf(v) + by); }
  set(k: number, loop: number[] | null): void {
    const old = this.face(k);
    if (old) old.forEach((v, i) => { const key = `${v},${old[(i + 1) % old.length]}`; if (this.sideOwner(key) === k) this.sides.set(key, null); });
    this.faces.set(k, loop);
    loop?.forEach((v, i) => this.sides.set(`${v},${loop[(i + 1) % loop.length]}`, k));
    this.touched.add(k);
  }
  private sideOwner(key: string): number | undefined { const own = this.sides.get(key); return own === undefined ? this.base.sides.get(key) : own ?? undefined; }
}

class Cells {
  readonly sides = new Map<string, number>();
  readonly degree = new Map<number, number>();
  constructor(readonly mesh: RowMesh) {
    const seen = new Set<string>();
    mesh.faces.forEach((f, k) => f.forEach((a, i) => {
      const b = f[(i + 1) % f.length]!;
      this.sides.set(`${a},${b}`, k);
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) return;
      seen.add(key);
      this.degree.set(a, (this.degree.get(a) ?? 0) + 1);
      this.degree.set(b, (this.degree.get(b) ?? 0) + 1);
    }));
  }
  get faces(): number[][] { return this.mesh.faces; }
}

const from = (loop: readonly number[], v: number): number[] => { const i = loop.indexOf(v); return [...loop.slice(i), ...loop.slice(0, i)]; };

/** Draw the row one cell on. Returns where it ends now, or null when it has run out. Undefined: not possible. */
function extend(d: Draft, { v, face }: End): End | null | undefined {
  const loop = from(d.face(face)!, v);
  if (loop.length === 6) {
    // Two extra points: join them when they face each other.
    const far = loop[3]!;
    if (d.degreeOf(far) !== 3 || d.isRim(far)) return undefined;
    d.set(face, [loop[0]!, loop[1]!, loop[2]!, far]);
    d.add([loop[0]!, far, loop[4]!, loop[5]!]);
    d.turn(v, 1);
    d.turn(far, 1);
    return null;
  }
  if (loop.length !== 5) return undefined;
  const [, b, c, e, a] = loop as [number, number, number, number, number];
  const beyond = d.faceAt(e, c);
  const u = d.firstNew + d.added.length;
  d.added.push({ a: c, b: e });
  d.set(face, [v, b, c, u]);
  d.add([v, u, e, a]);
  d.turn(v, 1);
  d.degree.set(u, 3);
  if (beyond === undefined) return null;
  const next = d.face(beyond)!;
  const i = next.indexOf(e);
  d.set(beyond, [...next.slice(0, i + 1), u, ...next.slice(i + 1)]);
  return { v: u, face: beyond };
}

/** Erase the last cell of the row. */
function retract(d: Draft, { v, face }: End): End | null | undefined {
  const loop = from(d.face(face)!, v);
  const [next, before] = [loop[1]!, loop.at(-1)!];
  const left = d.faceAt(v, before);
  const right = d.faceAt(next, v);
  if (left === undefined || right === undefined || left === right) return undefined;
  const l = from(d.face(left)!, v);
  const r = from(d.face(right)!, v);
  // l runs v, before, ..., w and r runs v, w, ..., next: both hold the line from v to w.
  const w = l.at(-1)!;
  if (w !== r[1]) return undefined;
  const joined = [...l.slice(1), ...r.slice(2)];
  if (new Set(joined).size !== joined.length || joined.length > 6) return undefined;
  const rim = d.isRim(w);
  const left3 = d.degreeOf(w) - 1;
  if (!rim && left3 < 3) return undefined;
  d.set(face, loop.slice(1));
  d.set(left, null);
  d.set(right, joined);
  d.degree.set(v, 0);
  d.degree.set(w, left3);
  if (rim) {
    if (left3 === 2 && !d.isPinned(w)) {
      d.set(right, joined.filter((x) => x !== w));
      d.degree.set(w, 0);
    }
    return null;
  }
  return left3 === 3 && joined.length === 5 ? { v: w, face: right } : null;
}

interface Plan { readonly draft: Draft; readonly gain: number }

/** Best of all the places one end can get to in one direction. */
function follow(cells: Cells, end: End, change: Change, cost: MoveCost, looseness: readonly number[]): Plan | null {
  const { points } = cells.mesh;
  const place = (d: Draft, v: number): Vec2 => {
    if (v < d.firstNew) return points[v]!;
    const { a, b } = d.added[v - d.firstNew]!;
    const [p, q] = [place(d, a), place(d, b)];
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  };
  /** Price of the irregular spots among the given cells and points. */
  const price = (d: Draft | null, faces: Iterable<number>, spots: Iterable<number>): number => {
    let sum = 0;
    for (const k of faces) {
      const f = d ? d.face(k) : cells.faces[k];
      if (f && f.length !== 4) sum += Math.abs(f.length - 4) * cost.spot(d ? place(d, f[0]!) : points[f[0]!]!);
    }
    for (const v of spots) {
      const degree = d ? d.degreeOf(v) : cells.degree.get(v) ?? 0;
      if (degree === 0 || (d ? d.isRim(v) : cells.mesh.ringOf[v] !== undefined)) continue;
      sum += Math.abs(degree - 4) * cost.spot(d ? place(d, v) : points[v]!);
    }
    return sum;
  };
  const draft = new Draft(cells, points.length);
  let at: End | null | undefined = end;
  let best: Plan | null = null;
  let paid = 0;
  for (let step = 0; step < cost.longest && at; step++) {
    const loose = looseness[at.face] ?? 0;
    const here: End = at;
    at = (change === "extend" ? extend : retract)(draft, here);
    if (at === undefined) break;
    paid += cost.perCell + CROWDING * Math.max(0, (change === "extend" ? -loose : loose) - SLACK);
    if (change === "extend" && draft.added.length > step) {
      // Rows packed side by side can have the right area and still be too narrow to take one more between them.
      const { a, b } = draft.added[step]!;
      const [p, q] = [place(draft, a), place(draft, b)];
      const across = Math.hypot(p.x - q.x, p.y - q.y) / cost.size(place(draft, draft.firstNew + step));
      paid += CROWDING * Math.max(0, NARROW - across);
    }
    const was = [...draft.touched].filter((k) => k < cells.faces.length);
    const changed = new Set(draft.degree.keys());
    const gain = price(null, was, [...changed].filter((v) => v < points.length)) - price(draft, draft.touched, changed) - paid;
    if (gain > (best?.gain ?? 0.05)) best = { draft: replay(cells, end, change, step + 1), gain };
  }
  return best;
}

function replay(cells: Cells, end: End, change: Change, steps: number): Draft {
  const draft = new Draft(cells, cells.mesh.points.length);
  let at: End | null | undefined = end;
  for (let k = 0; k < steps && at; k++) at = (change === "extend" ? extend : retract)(draft, at);
  return draft;
}

/** How far cells are from their wanted area, as a logarithm, averaged with the cells around: above 0 is too big. */
function findLooseness({ mesh, sides }: Cells, cost: MoveCost): number[] {
  const { points, faces } = mesh;
  let now = faces.map((f) => {
    const area = f.reduce((s, v, i) => { const [p, q] = [points[v]!, points[f[(i + 1) % f.length]!]!]; return s + (p.x * q.y - q.x * p.y) / 2; }, 0);
    const c = { x: f.reduce((s, v) => s + points[v]!.x, 0) / f.length, y: f.reduce((s, v) => s + points[v]!.y, 0) / f.length };
    return Math.log(Math.max(1e-6, Math.abs(area)) / cost.size(c) ** 2);
  });
  const beside = faces.map((f) => f.flatMap((v, i) => sides.get(`${f[(i + 1) % f.length]},${v}`) ?? []));
  for (let round = 0; round < 6; round++) now = beside.map((others, k) => {
    let sum = now[k]!;
    for (const o of others) sum += now[o]!;
    return sum / (others.length + 1);
  });
  return now;
}

/** Move row ends wherever that pays off, best first, each through cells no other one has changed. Returns how many. */
export function moveRowEnds(mesh: RowMesh, cost: MoveCost): number {
  const cells = new Cells(mesh);
  const looseness = findLooseness(cells, cost);
  const plans: Plan[] = [];
  mesh.faces.forEach((f, face) => {
    if (f.length !== 5) return;
    for (const v of f) {
      if (mesh.ringOf[v] !== undefined || cells.degree.get(v) !== 3) continue;
      for (const change of ["extend", "retract"] as const) {
        const plan = follow(cells, { v, face }, change, cost, looseness);
        if (plan) plans.push(plan);
      }
    }
  });
  const changedPoints = new Set<number>();
  const faces: (number[] | null)[] = [...mesh.faces];
  let moved = 0;
  for (const { draft } of plans.sort((a, b) => b.gain - a.gain)) {
    const old = [...draft.touched].filter((k) => k < cells.faces.length);
    // Cells beside the changed ones share their points, whose sides would be counted wrongly.
    const near = old.flatMap((k) => mesh.faces[k]!);
    if (near.some((v) => changedPoints.has(v))) continue;
    for (const v of near) changedPoints.add(v);
    const shift = mesh.points.length - draft.firstNew;
    const name = (v: number): number => (v < draft.firstNew ? v : v + shift);
    draft.added.forEach(({ a, b }, i) => {
      const [p, q] = [mesh.points[name(a)]!, mesh.points[name(b)]!];
      mesh.points.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
      mesh.ringOf.push(draft.isRim(draft.firstNew + i) ? mesh.ringOf[name(a)] : undefined);
    });
    for (const k of draft.touched) {
      const loop = draft.face(k)?.map(name) ?? null;
      if (k < cells.faces.length) faces[k] = loop;
      else if (loop) faces.push(loop);
    }
    moved++;
  }
  mesh.faces = faces.filter((f) => f !== null);
  return moved;
}
