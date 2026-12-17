/**
 * Zones filled with rows of cells parallel to their outline. Every zone is a mesh of its own, so each can have its own
 * cell size: tone comes from how tight the weave is, at one ribbon width.
 */
import { ClipperOffset, EndType, JoinType } from "clipper2-ts";
import type { Paths64 } from "clipper2-ts";
import Delaunator from "delaunator";
import { HalfEdgeMesh, isConvexPolygon, pointInPolygon } from "../../src/core/index.ts";
import type { Vec2 } from "../../src/core/index.ts";
import { pairIntoQuads } from "./lineMeshes.ts";
import { PX } from "./zones.ts";
import type { Zones } from "./zones.ts";

const SCALE = 1e4;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Outline loops of one zone in cells, the picture's edge included. Holes are loops too, the other way round. */
export function zoneLoops({ labels, width: w, height: h }: Zones, zone: number): Vec2[][] {
  const W = w + 1;
  const at = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === zone;
  const next = new Map<number, number[]>();
  const add = (a: number, b: number): void => void next.set(a, [...(next.get(a) ?? []), b]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!at(x, y)) continue;
    const [a, b, c, d] = [y * W + x, y * W + x + 1, (y + 1) * W + x + 1, (y + 1) * W + x];
    if (!at(x, y - 1)) add(a, b);
    if (!at(x + 1, y)) add(b, c);
    if (!at(x, y + 1)) add(c, d);
    if (!at(x - 1, y)) add(d, a);
  }
  const loops: Vec2[][] = [];
  for (const start of next.keys()) {
    while (next.get(start)!.length > 0) {
      const path: number[] = [];
      let i = start;
      do {
        path.push(i);
        i = next.get(i)!.pop()!;
      } while (i !== start);
      let p: Vec2[] = path.map((v) => ({ x: (v % W) / PX, y: Math.floor(v / W) / PX }));
      for (let k = 0; k < 16; k++) p = p.map((c, j) => {
        const [a, b] = [p[(j - 1 + p.length) % p.length]!, p[(j + 1) % p.length]!];
        return { x: (a.x + 2 * c.x + b.x) / 4, y: (a.y + 2 * c.y + b.y) / 4 };
      });
      if (p.length > 12) loops.push(p);
    }
  }
  return loops;
}

export function inset(loops: readonly (readonly Vec2[])[], by: number): Vec2[][] {
  const offset = new ClipperOffset(2, 0.01 * SCALE);
  offset.addPaths(loops.map((l) => l.map((p) => ({ x: Math.round(p.x * SCALE), y: Math.round(p.y * SCALE) }))), JoinType.Round, EndType.Polygon);
  const out: Paths64 = [];
  offset.execute(-by * SCALE, out);
  return out.filter((p) => p.length >= 3).map((p) => p.map(({ x, y }) => ({ x: x / SCALE, y: y / SCALE })));
}

export class Ring {
  private readonly starts: number[] = [];
  readonly length: number;
  constructor(private readonly points: readonly Vec2[]) {
    let total = 0;
    points.forEach((p, i) => { this.starts.push(total); total += dist(p, points[(i + 1) % points.length]!); });
    this.length = total;
  }
  at(t: number): Vec2 {
    const u = ((t % this.length) + this.length) % this.length;
    const lo = this.segmentAt(u);
    const [a, b] = [this.points[lo]!, this.points[(lo + 1) % this.points.length]!];
    const k = (u - this.starts[lo]!) / (dist(a, b) || 1);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }
  /** The nearest place on the ring, or the nearest within `reach` of position `from` along it. */
  project(p: Vec2, from?: number, reach = 0): { t: number; d: number } {
    const n = this.points.length;
    let [start, count] = [0, n];
    if (from !== undefined) {
      const each = this.length / n;
      count = Math.min(n, 2 * Math.ceil(reach / each) + 3);
      start = this.segmentAt(from) - (count >> 1) + n;
    }
    let [bestT, best] = [0, Infinity];
    for (let k = 0; k < count; k++) {
      const i = (start + k) % n;
      const a = this.points[i]!;
      const b = this.points[i + 1 === n ? 0 : i + 1]!;
      const [dx, dy, ex, ey] = [b.x - a.x, b.y - a.y, p.x - a.x, p.y - a.y];
      const u = Math.min(1, Math.max(0, (ex * dx + ey * dy) / (dx * dx + dy * dy || 1)));
      const d = (ex - u * dx) ** 2 + (ey - u * dy) ** 2;
      if (d < best) (best = d, bestT = this.starts[i]! + u * Math.sqrt(dx * dx + dy * dy));
    }
    return { t: bestT, d: Math.sqrt(best) };
  }
  private segmentAt(t: number): number {
    const u = ((t % this.length) + this.length) % this.length;
    let [lo, hi] = [0, this.starts.length - 1];
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.starts[m]! <= u) lo = m; else hi = m - 1; }
    return lo;
  }
  /** Places where the ring turns sharply, which cells should keep as corners. */
  corners(step: number): number[] {
    const n = Math.ceil(this.length / (step / 10));
    const turn = Array.from({ length: n }, (_, i) => {
      const t = (i * this.length) / n;
      const [a, b, c] = [this.at(t - step * 0.4), this.at(t), this.at(t + step * 0.4)];
      const raw = Math.abs(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
      return Math.min(raw, 2 * Math.PI - raw);
    });
    const out: number[] = [];
    turn.forEach((v, i) => {
      if (v < 0.9) return;
      for (let k = -6; k <= 6; k++) if (k !== 0 && (turn[(i + k + n) % n]! > v || (turn[(i + k + n) % n] === v && k < 0))) return;
      out.push((i * this.length) / n);
    });
    return out;
  }
}

/** Positions along a ring, about `step` apart, keeping to `marks` where their spacing allows. */
export function spread(length: number, marks: readonly number[], step: number, keep = 0): number[] {
  let t = [...marks].sort((a, b) => a - b);
  if (t.length === 0) t = [0];
  for (;;) {
    let [tight, gap] = [-1, 0.62 * step];
    t.forEach((v, i) => { const g = i + 1 < t.length ? t[i + 1]! - v : t[0]! + length - v; if (t.length > 1 && g < gap) (tight = i, (gap = g)); });
    if (tight < 0) break;
    if (tight === t.length - 1) t.shift();
    else t.splice(tight, 2, (t[tight]! + t[tight + 1]!) / 2);
  }
  const out: number[] = [];
  t.forEach((v, i) => {
    const gap = (i + 1 < t.length ? t[i + 1]! : t[0]! + length) - v;
    const n = Math.max(t.length === 1 ? 3 : 1, gap > 1.42 * step ? Math.round(gap / step) : 1);
    for (let k = 0; k < n; k++) out.push(v + (gap * k) / n);
  });
  for (let r = 0; r < keep; r++) {
    const from = [...out];
    from.forEach((v, i) => {
      const a = i > 0 ? from[i - 1]! : from.at(-1)! - length;
      const b = i + 1 < from.length ? from[i + 1]! : from[0]! + length;
      out[i] = v + 0.35 * ((a + b) / 2 - v);
    });
  }
  return out;
}

export const isInside = (p: Vec2, loops: readonly (readonly Vec2[])[]): boolean => loops.filter((l) => pointInPolygon(p, l)).length % 2 === 1;

/** Cells of one zone: points in cells, and faces over them. */
function fillZone(loops: readonly Vec2[][], wanted: number, smallest: number, margin: number): { points: Vec2[]; faces: number[][]; step: number } {
  const none = { points: [], faces: [], step: wanted };
  const first = inset(loops, margin);
  if (first.length === 0) return none;
  let [lo, hi] = [0, 60];
  while (hi - lo > 0.01) { const m = (lo + hi) / 2; if (inset(first, m).length > 0) lo = m; else hi = m; }
  const reach = lo;
  if (reach < 0.12) return none;
  // Cells too big for their zone would lose its shape.
  const size = Math.min(wanted, Math.max(smallest, 0.7 * reach));
  const edges = first.map((l) => new Ring(l));
  const toOutline = (p: Vec2): number => Math.min(...edges.map((r) => r.project(p).d));
  // A whole number of rows and a half leaves a strip of full cells down the middle.
  const rows = Math.max(0, Math.round(reach / size - 0.5));
  const step = reach / (rows + 0.5);
  const along = Math.min(size, Math.max(step, 0.6 * size));

  const points: Vec2[] = [];
  const add = (p: Vec2, room: number): void => { if (points.every((q) => dist(p, q) >= room)) points.push(p); };
  let before: Vec2[] = [];
  for (let k = 0; ; k++) {
    const rings = k === 0 ? first : inset(first, k * step);
    if (rings.length === 0) break;
    const start = points.length;
    for (const loop of rings) {
      const ring = new Ring(loop);
      if (ring.length < 2 * along && k > 0) {
        add(loop.reduce((s, p) => ({ x: s.x + p.x / loop.length, y: s.y + p.y / loop.length }), { x: 0, y: 0 }), 0.6 * step);
        continue;
      }
      const marks = k === 0 ? ring.corners(along) : before.map((p) => ring.project(p)).filter((m) => m.d < 1.35 * step).map((m) => m.t);
      for (const t of spread(ring.length, marks, along, k === 0 ? 0 : 2)) add(ring.at(t), k === 0 ? 0.3 * along : 0.6 * Math.min(step, along));
    }
    before = points.slice(start);
  }
  const outline = points.length === 0 ? 0 : points.findIndex((p) => toOutline(p) > 1e-3);
  const fixed = outline < 0 ? points.length : outline;
  if (points.length < 3) return none;

  const covered = (f: readonly Vec2[]): boolean => {
    const c = { x: (f[0]!.x + f[1]!.x + f[2]!.x) / 3, y: (f[0]!.y + f[1]!.y + f[2]!.y) / 3 };
    return isInside(c, first) && f.every((a, i) => {
      const b = f[(i + 1) % 3]!;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return isInside(m, first) || toOutline(m) < 0.15 * along;
    });
  };
  let tris: number[][] = [];
  for (let round = 0; round < 4; round++) {
    const t = Delaunator.from(points, (p) => p.x, (p) => p.y).triangles;
    tris = [];
    const holes: Vec2[] = [];
    for (let i = 0; i < t.length; i += 3) {
      const f = [t[i]!, t[i + 1]!, t[i + 2]!];
      const [a, b, c] = f.map((v) => points[v]!) as [Vec2, Vec2, Vec2];
      const area = ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
      const sides = [dist(a, b), dist(b, c), dist(c, a)];
      if (Math.abs(area) < 0.06 * Math.max(...sides) ** 2 || !covered([a, b, c])) continue;
      tris.push(f);
      const r = (sides[0]! * sides[1]! * sides[2]!) / (4 * Math.abs(area));
      if (r > 0.98 * Math.max(step, along)) {
        const d = 4 * area;
        const [A, B, C] = [a.x ** 2 + a.y ** 2, b.x ** 2 + b.y ** 2, c.x ** 2 + c.y ** 2];
        const o = { x: (A * (b.y - c.y) + B * (c.y - a.y) + C * (a.y - b.y)) / d, y: (A * (c.x - b.x) + B * (a.x - c.x) + C * (b.x - a.x)) / d };
        if (isInside(o, first) && toOutline(o) > 0.5 * step) holes.push(o);
      }
    }
    const n = points.length;
    for (const o of holes) add(o, 0.8 * Math.min(step, along));
    if (points.length === n) break;
  }
  const faces = pairIntoQuads(points, tris, new Set());
  soften(points, faces, fixed);
  return { points, faces, step };
}

/** Even out the inner points without letting any face lose its convexity. */
function soften(points: Vec2[], faces: readonly number[][], fixed: number): void {
  const near: Set<number>[] = points.map(() => new Set());
  const of: number[][] = points.map(() => []);
  faces.forEach((f, k) => f.forEach((v, i) => { const w = f[(i + 1) % f.length]!; near[v]!.add(w); near[w]!.add(v); of[v]!.push(k); }));
  for (let r = 0; r < 8; r++) for (let v = fixed; v < points.length; v++) {
    if (near[v]!.size < 3) continue;
    const old = points[v]!;
    let [x, y] = [0, 0];
    for (const w of near[v]!) (x += points[w]!.x, y += points[w]!.y);
    points[v] = { x: old.x + 0.4 * (x / near[v]!.size - old.x), y: old.y + 0.4 * (y / near[v]!.size - old.y) };
    if (!of[v]!.every((k) => isConvexPolygon(faces[k]!.map((u) => points[u]!), 0.02))) points[v] = old;
  }
}

/** Cell size, in ribbon widths, whose plain weave covers `ink` of the paper. */
export function cellForInk(ink: number): number {
  return 4 / (2.83 - Math.sqrt(2.83 ** 2 - 8 * Math.min(0.95, ink)));
}

export interface RowsOptions {
  /** Space between the meshes of neighbouring zones, in cells of the picture's grid, like the sizes below. */
  readonly gap: number;
  /** Narrow zones get smaller cells than they ask for, down to this. */
  readonly smallest: number;
  /** Cell size of a zone, or 0 to leave it empty. */
  sizeOf(zone: number): number;
}

export function rowsMesh(zones: Zones, place: (p: Vec2) => Vec2, { gap, smallest, sizeOf }: RowsOptions): { mesh: HalfEdgeMesh; lost: number } {
  const mesh = new HalfEdgeMesh();
  let lost = 0;
  zones.ink.forEach((_, zone) => {
    const size = sizeOf(zone);
    if (size === 0) return;
    const { points, faces } = fillZone(zoneLoops(zones, zone), size, smallest, gap / 2);
    const ids = new Map<number, string>();
    for (const f of faces) {
      try {
        if (!isConvexPolygon(f.map((v) => points[v]!))) throw new Error();
        mesh.addFace(f.map((v) => ids.get(v) ?? (ids.set(v, mesh.addVertex(place(points[v]!)).id), ids.get(v)!)));
      } catch {
        lost++;
      }
    }
  });
  return { mesh, lost };
}
