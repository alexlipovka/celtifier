/**
 * Zones filled with a lattice that follows the outline at the edge and blends smoothly in between. After Jakob et al.,
 * "Instant Field-Aligned Meshes" (2015), in the plane: first a direction field, then a lattice position field.
 */
import Delaunator from "delaunator";
import { HalfEdgeMesh, isConvexPolygon, signedArea } from "../../src/core/index.ts";
import type { Vec2 } from "../../src/core/index.ts";
import { pairIntoQuads } from "./lineMeshes.ts";
import { moveRowEnds } from "./rowEnds.ts";
import type { RowMesh } from "./rowEnds.ts";
import { Ring, inset, isInside, spread, zoneLoops } from "./rows.ts";
import type { RowsOptions } from "./rows.ts";
import type { Zones } from "./zones.ts";

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Points in square buckets, for finding the ones nearby. */
class Buckets {
  private readonly map = new Map<number, number[]>();
  constructor(private readonly side: number) {}
  private key(x: number, y: number): number { return (Math.floor(x / this.side) + 5000) * 20000 + Math.floor(y / this.side) + 5000; }
  add(p: Vec2, i: number): void { const k = this.key(p.x, p.y); const b = this.map.get(k); if (b) b.push(i); else this.map.set(k, [i]); }
  near(p: Vec2): number[] {
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const b = this.map.get(this.key(p.x + dx * this.side, p.y + dy * this.side)); if (b) out.push(...b); }
    return out;
  }
}

interface Level {
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** Four times the direction, as a vector. */
  readonly c: Float64Array;
  readonly s: Float64Array;
  readonly size: Float64Array;
  /** On the outline, where a lattice line must run along it: 1 when that is the first axis, 2 when the second. */
  readonly edge: Uint8Array;
  readonly links: readonly (readonly { j: number; w: number }[])[];
  readonly px: Float64Array;
  readonly py: Float64Array;
  /** Where each node goes on the next, coarser level. */
  up?: Int32Array;
}

function coarser(l: Level): Level {
  const n = l.x.length;
  const up = new Int32Array(n).fill(-1);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (up[i] !== -1) continue;
    let [best, w] = [-1, 0];
    for (const k of l.links[i]!) if (up[k.j] === -1 && k.j !== i && k.w > w) (best = k.j, (w = k.w));
    up[i] = m;
    if (best >= 0) up[best] = m;
    m++;
  }
  l.up = up;
  const out = { x: new Float64Array(m), y: new Float64Array(m), c: new Float64Array(m), s: new Float64Array(m), size: new Float64Array(m), edge: new Uint8Array(m), px: new Float64Array(m), py: new Float64Array(m) };
  const n2 = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const u = up[i]!;
    // A node on the outline wins over one inside, so the outline keeps its say on every level.
    if (out.edge[u] && !l.edge[i]) continue;
    if (l.edge[i] && !out.edge[u]) (out.x[u] = out.y[u] = out.c[u] = out.s[u] = out.size[u] = n2[u] = 0, (out.edge[u] = l.edge[i]!));
    if (l.edge[i] && n2[u]! > 0) continue;
    out.x[u]! += l.x[i]!; out.y[u]! += l.y[i]!; out.c[u]! += l.c[i]!; out.s[u]! += l.s[i]!; out.size[u]! += l.size[i]!; n2[u]!++;
  }
  for (let u = 0; u < m; u++) (out.x[u]! /= n2[u]!, out.y[u]! /= n2[u]!, out.size[u]! /= n2[u]!);
  const maps: Map<number, number>[] = Array.from({ length: m }, () => new Map());
  l.links.forEach((ls, i) => ls.forEach(({ j, w }) => { const [a, b] = [up[i]!, up[j]!]; if (a !== b) maps[a]!.set(b, (maps[a]!.get(b) ?? 0) + w); }));
  out.px.set(out.x);
  out.py.set(out.y);
  return { ...out, links: maps.map((q) => [...q].map(([j, w]) => ({ j, w }))) };
}

/** Move every lattice to agree with its neighbours', as each sees the other's nearest lattice point. */
function settlePositions(l: Level, sweeps: number): void {
  const n = l.x.length;
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.atan2(l.s[i]!, l.c[i]!) / 4; cos[i] = Math.cos(a); sin[i] = Math.sin(a); }
  for (let k = 0; k < sweeps; k++) for (let i = 0; i < n; i++) {
    let [x, y, t] = [l.px[i]!, l.py[i]!, 0];
    for (const { j, w } of l.links[i]!) {
      const [c, s, size] = [cos[j]!, sin[j]!, l.size[j]!];
      const [dx, dy] = [x - l.px[j]!, y - l.py[j]!];
      const u = Math.round((dx * c + dy * s) / size) * size;
      const v = Math.round((-dx * s + dy * c) / size) * size;
      x = (x * t + (l.px[j]! + u * c - v * s) * w) / (t + w);
      y = (y * t + (l.py[j]! + u * s + v * c) * w) / (t + w);
      t += w;
    }
    const [c, s, size] = [cos[i]!, sin[i]!, l.size[i]!];
    let [a, b] = [(x - l.x[i]!) * c + (y - l.y[i]!) * s, -(x - l.x[i]!) * s + (y - l.y[i]!) * c];
    a -= Math.round(a / size) * size;
    b -= Math.round(b / size) * size;
    // One of the two axes runs along the outline, so the other offset must be zero there.
    if (l.edge[i] === 1) b = 0;
    else if (l.edge[i] === 2) a = 0;
    l.px[i] = l.x[i]! + a * c - b * s;
    l.py[i] = l.y[i]! + a * s + b * c;
  }
}

/**
 * Cell sizes that suit the way the weave turns: rows that fan out must grow wider, or extra rows start in between. Such
 * sizes rise across the turn as fast as the direction changes along it, as in a conformal map. `drift` is over how many
 * cells sizes come back to the ones wished for.
 */
function fitSizes(at: readonly Vec2[], links: Level["links"], { c, s }: Level, wished: Float64Array, drift: number, size: number): Float64Array {
  if (drift === 0) return wished;
  const n = at.length;
  const turn = (i: number, j: number): number => Math.atan2(s[j]! * c[i]! - c[j]! * s[i]!, c[j]! * c[i]! + s[j]! * s[i]!) / 4;
  const slope = at.map((p, i) => {
    let [xx, xy, yy, xt, yt] = [1e-9, 0, 1e-9, 0, 0];
    for (const { j } of links[i]!) {
      const [dx, dy, t] = [at[j]!.x - p.x, at[j]!.y - p.y, turn(i, j)];
      xx += dx * dx; xy += dx * dy; yy += dy * dy; xt += dx * t; yt += dy * t;
    }
    const det = xx * yy - xy * xy || 1e-9;
    return { x: (xt * yy - yt * xy) / det, y: (yt * xx - xt * xy) / det };
  });
  const goal = wished.map((w) => Math.log(w));
  const now = Float64Array.from(goal);
  const reach = links.reduce((sum, l, i) => sum + l.reduce((q, { j }) => q + dist(at[i]!, at[j]!), 0), 0) / links.reduce((sum, l) => sum + l.length, 0);
  const hold = 6 * (reach / (drift * size)) ** 2;
  for (let round = 0; round < 400; round++) for (let i = 0; i < n; i++) {
    let [sum, weight] = [hold * goal[i]!, hold];
    for (const { j } of links[i]!) {
      const [dx, dy] = [at[i]!.x - at[j]!.x, at[i]!.y - at[j]!.y];
      const rise = ((slope[i]!.y + slope[j]!.y) * dx - (slope[i]!.x + slope[j]!.x) * dy) / 2;
      sum += now[j]! + rise;
      weight++;
    }
    now[i] = now[i]! + 1.7 * (sum / weight - now[i]!);
  }
  return now.map((v, i) => wished[i]! * Math.exp(Math.min(MOST_DRIFT, Math.max(-MOST_DRIFT, v - goal[i]!))));
}
/** Furthest that sizes may drift from the ones wished for, as a logarithm. */
const MOST_DRIFT = Math.log(1.6);

interface ZoneMesh { readonly points: Vec2[]; readonly faces: number[][] }

function fillZone(loops: readonly Vec2[][], wanted: number, smallest: number, gap: number, wish: (p: Vec2) => number, drift: number, tidy: number): ZoneMesh {
  const none = { points: [], faces: [] };
  /** Evenly spaced points: plenty for the shape, and far quicker to inset. */
  const plain = (ls: readonly Vec2[][]): Vec2[][] => ls.map((l) => { const r = new Ring(l); const n = Math.max(8, Math.round(r.length / 0.2)); return Array.from({ length: n }, (_, i) => r.at((i * r.length) / n)); });
  let first = inset(plain(loops), gap / 2);
  // Opening rounds off tips and drops slivers too thin for a strand to turn in.
  const round = 0.42 * smallest;
  const opened = plain(inset(first, round));
  first = opened.length > 0 ? plain(inset(opened, -round)) : [];
  if (first.length === 0) return none;
  const xs = first.flatMap((l) => l.map((p) => p.x));
  const ys = first.flatMap((l) => l.map((p) => p.y));
  const [x0, x1, y0, y1] = [xs.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b)), ys.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.max(a, b))];
  let [lo, hi] = [0, Math.min(x1 - x0, y1 - y0) / 2];
  while (hi - lo > 0.03) { const m = (lo + hi) / 2; if (inset(first, m).length > 0) lo = m; else hi = m; }
  const base = Math.min(wanted, Math.max(smallest, 0.7 * lo));
  const across = Math.max(1, Math.round((2 * lo) / base));
  const size = across <= 4 ? Math.min(1.25 * base, (2 * lo) / across) : base;
  const rings = first.map((l) => new Ring(l));

  const h = size / 3;
  const at: Vec2[] = [];
  const edgeAngle: number[] = [];
  const corners = rings.map((r) => r.corners(size));
  rings.forEach((r, k) => {
    const n = Math.max(6, Math.round(r.length / h));
    for (let i = 0; i < n; i++) {
      const t = (i * r.length) / n;
      const atCorner = corners[k]!.some((c) => { const d = Math.abs(c - t); return Math.min(d, r.length - d) < 0.5 * h; });
      const [a, b] = [r.at(t - 0.35 * size), r.at(t + 0.35 * size)];
      at.push(r.at(t));
      edgeAngle.push(atCorner ? NaN : Math.atan2(b.y - a.y, b.x - a.x));
    }
  });
  const onEdge = at.length;
  const taken = new Buckets(h);
  at.forEach((p, i) => taken.add(p, i));
  for (let row = 0, y = y0; y <= y1; row++, y += h * 0.866) {
    // The row is inside between its first and second crossing of the outline, its third and fourth, and so on.
    const cuts = first.flatMap((l) => l.flatMap((a, i) => { const b = l[(i + 1) % l.length]!; return a.y > y !== b.y > y ? [a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)] : []; })).sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) {
      for (let x = x0 + (row % 2) * h * 0.5 + h * Math.ceil((cuts[k]! - x0) / h); x < cuts[k + 1]!; x += h) {
        const p = { x, y };
        if (taken.near(p).every((i) => i >= onEdge || dist(at[i]!, p) > 0.6 * h)) (taken.add(p, at.length), at.push(p));
      }
    }
  }
  const n = at.length;
  const near = new Buckets(1.7 * h);
  at.forEach((p, i) => near.add(p, i));
  const links = at.map((p, i) => near.near(p).flatMap((j) => {
    const d = dist(p, at[j]!);
    if (i === j || d > 1.7 * h) return [];
    if ((i < onEdge || j < onEdge) && !(i < onEdge && j < onEdge) && !isInside({ x: p.x + 0.5 * (at[j]!.x - p.x), y: p.y + 0.5 * (at[j]!.y - p.y) }, first)) return [];
    return [{ j, w: 1 }];
  }));

  // Directions: start from a blend of the outline's, then let them even out.
  const level: Level = {
    x: Float64Array.from(at, (p) => p.x), y: Float64Array.from(at, (p) => p.y), c: new Float64Array(n), s: new Float64Array(n),
    size: new Float64Array(n).fill(size), edge: new Uint8Array(n), links, px: Float64Array.from(at, (p) => p.x), py: Float64Array.from(at, (p) => p.y),
  };
  for (let i = 0; i < n; i++) {
    if (i < onEdge && !Number.isNaN(edgeAngle[i]!)) { level.c[i] = Math.cos(4 * edgeAngle[i]!); level.s[i] = Math.sin(4 * edgeAngle[i]!); level.edge[i] = Math.abs(Math.cos(Math.atan2(level.s[i]!, level.c[i]!) / 4 - edgeAngle[i]!)) > 0.7 ? 1 : 2; continue; }
    for (let j = 0; j < onEdge; j += 3) {
      if (Number.isNaN(edgeAngle[j]!)) continue;
      const d = (at[i]!.x - at[j]!.x) ** 2 + (at[i]!.y - at[j]!.y) ** 2 + 0.01;
      const w = 1 / (d * Math.sqrt(d));
      level.c[i]! += w * Math.cos(4 * edgeAngle[j]!);
      level.s[i]! += w * Math.sin(4 * edgeAngle[j]!);
    }
    const m = Math.hypot(level.c[i]!, level.s[i]!) || 1;
    level.c[i]! /= m; level.s[i]! /= m;
  }
  for (let k = 0; k < 250; k++) for (let i = 0; i < n; i++) {
    if (level.edge[i] || links[i]!.length === 0) continue;
    let [c, s] = [0, 0];
    for (const { j } of links[i]!) (c += level.c[j]!, s += level.s[j]!);
    level.c[i] = c / links[i]!.length;
    level.s[i] = s / links[i]!.length;
  }
  const grades = fitSizes(at, links, level, Float64Array.from(at, wish), drift, size);
  grades.forEach((g, i) => (level.size[i] = size * g));
  /** Cell size at a point over the zone's, from the samples round it. */
  const grade = (p: Vec2): number => {
    let [sum, weight] = [0, 0];
    for (const i of near.near(p)) { const w = 1 / ((at[i]!.x - p.x) ** 2 + (at[i]!.y - p.y) ** 2 + 0.01 * h * h); sum += w * grades[i]!; weight += w; }
    return weight === 0 ? wish(p) : sum / weight;
  };
  const levels = [level];
  while (levels.at(-1)!.x.length > 24 && levels.length < 14) {
    const next = coarser(levels.at(-1)!);
    if (next.x.length === levels.at(-1)!.x.length) break;
    levels.push(next);
  }
  for (let k = levels.length - 1; k >= 0; k--) {
    const l = levels[k]!;
    if (k < levels.length - 1) for (let i = 0; i < l.x.length; i++) (l.px[i] = levels[k + 1]!.px[l.up![i]!]!, l.py[i] = levels[k + 1]!.py[l.up![i]!]!);
    settlePositions(l, k === 0 ? 16 : 30);
  }

  // Samples that agree on a lattice point gather there; the fullest spots become mesh vertices.
  const spots = new Buckets(0.5 * size * 1.6);
  const p = Array.from({ length: n }, (_, i) => ({ x: level.px[i]!, y: level.py[i]! }));
  p.forEach((q, i) => spots.add(q, i));
  const crowd = p.map((q, i) => spots.near(q).filter((j) => dist(p[j]!, q) < 0.2 * level.size[i]!).length);
  const used = new Uint8Array(n);
  const inner: Vec2[] = [];
  for (const i of p.map((_, k) => k).sort((a, b) => crowd[b]! - crowd[a]!)) {
    if (used[i]) continue;
    const r = 0.5 * level.size[i]!;
    const group = spots.near(p[i]!).filter((j) => !used[j] && dist(p[j]!, p[i]!) < r);
    for (const j of group) used[j] = 1;
    const mean = { x: group.reduce((s, j) => s + p[j]!.x, 0) / group.length, y: group.reduce((s, j) => s + p[j]!.y, 0) / group.length };
    if (group.length >= 3 && inner.every((q) => dist(q, mean) > 0.62 * level.size[i]!)) inner.push(mean);
  }

  const points: Vec2[] = [];
  const ringOf: (number | undefined)[] = [];
  const pinned: boolean[] = [];
  const free: Vec2[] = [];
  const marks: number[][] = corners.map((c) => [...c]);
  for (const q of inner) {
    const hits = rings.map((r, k) => ({ k, ...r.project(q) })).sort((a, b) => a.d - b.d);
    const limit = 0.45 * size * grade(q);
    if (hits[0]!.d < limit) {
      const { k, t } = hits[0]!;
      const L = rings[k]!.length;
      if (corners[k]!.every((c) => { const d = Math.abs(c - t); return Math.min(d, L - d) > 0.55 * size; })) marks[k]!.push(t);
    } else if (isInside(q, first)) free.push(q);
  }
  rings.forEach((r, k) => {
    // Space the points in local cell sizes, so big cells inside meet big sides on the outline.
    const steps = Math.ceil(r.length / (0.2 * size));
    const sum = [0];
    for (let i = 0; i < steps; i++) sum.push(sum[i]! + r.length / steps / grade(r.at(((i + 0.5) * r.length) / steps)));
    const toLocal = (t: number): number => { const x = ((((t % r.length) + r.length) % r.length) / r.length) * steps; const i = Math.min(steps - 1, Math.floor(x)); return sum[i]! + (x - i) * (sum[i + 1]! - sum[i]!); };
    const fromLocal = (u: number): number => { const v = ((u % sum[steps]!) + sum[steps]!) % sum[steps]!; let i = 0; while (i < steps - 1 && sum[i + 1]! <= v) i++; return ((i + (v - sum[i]!) / (sum[i + 1]! - sum[i]!)) * r.length) / steps; };
    for (const t of spread(sum[steps]!, marks[k]!.map(toLocal), size, 0).map(fromLocal)) {
      points.push(r.at(t));
      ringOf.push(k);
      pinned.push(corners[k]!.some((c) => { const d = Math.abs(c - t) % r.length; return Math.min(d, r.length - d) < 0.05 * size; }));
    }
  });
  const rim = points.length;
  for (const q of free) if (points.slice(0, rim).every((o) => dist(o, q) > 0.5 * size * grade(q))) points.push(q);
  if (points.length < 3) return none;

  const covered = (f: readonly Vec2[]): boolean => isInside({ x: (f[0]!.x + f[1]!.x + f[2]!.x) / 3, y: (f[0]!.y + f[1]!.y + f[2]!.y) / 3 }, first)
    && f.every((a, i) => { const b = f[(i + 1) % 3]!; const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; return isInside(m, first) || Math.min(...rings.map((r) => r.project(m).d)) < 0.2 * size; });
  const t = Delaunator.from(points, (q) => q.x, (q) => q.y).triangles;
  const tris: number[][] = [];
  for (let i = 0; i < t.length; i += 3) {
    const f = [t[i]!, t[i + 1]!, t[i + 2]!];
    const [a, b, c] = f.map((v) => points[v]!) as [Vec2, Vec2, Vec2];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    if (area > 0.05 * Math.max(dist(a, b), dist(b, c), dist(c, a)) ** 2 && covered([a, b, c])) tris.push(f);
  }
  const rimOf = (v: number) => (ringOf[v] === undefined ? null : { ring: rings[ringOf[v]!]!, pinned: pinned[v] ?? false });
  while (ringOf.length < points.length) ringOf.push(undefined);
  const sizeAt = (q: Vec2): number => size * grade(q);
  const parts: Parts = new Map();
  let faces = pairIntoQuads(points, tris, new Set());
  // Relaxing rounds merged cells out, which opens the way for triangles that had no good partner before.
  for (let pass = 0; pass < 4; pass++) {
    const merged = mergeTriangles(points, faces, parts, rim);
    if (pass > 0 && merged.length === faces.length) break;
    faces = merged;
    relaxShapes(points, faces, rimOf, sizeAt, 20, SMOOTH);
  }
  faces = splitBack(points, faces, parts);
  relaxShapes(points, faces, rimOf, sizeAt, 30, SMOOTH);
  if (tidy > 0) {
    const mesh: RowMesh = { points, faces: faces.map((f) => (signedArea(f.map((v) => points[v]!)) > 0 ? f : [...f].reverse())), ringOf, pinned };
    for (let pass = 0; pass < TIDY_PASSES; pass++) {
      const moved = moveRowEnds(mesh, { spot: (q) => grade(q) ** 0.5, size: sizeAt, perCell: 1 / tidy, longest: 40 });
      if (moved === 0) break;
      for (let v = 0; v < points.length; v++) { const at = rimOf(v); if (at && !at.pinned) points[v] = at.ring.at(at.ring.project(points[v]!).t); }
      relaxShapes(points, mesh.faces, rimOf, sizeAt, 40, SMOOTH);
    }
    faces = mesh.faces;
  }
  // Outline points stay put: moving them makes slivers in narrow necks, which are then trimmed and break the strand.
  relaxShapes(points, faces, (v) => { const at = rimOf(v); return at && { ...at, pinned: true }; }, sizeAt, EVEN_ROUNDS, EVEN);
  pullInside(points, faces, (v) => ringOf[v] !== undefined, rings, first);
  return { points, faces: dropLoners(trimSlivers(points, faces)) };
}

/** A long straight side can cut across a hollow in the outline, into the next zone. Move such sides back inside. */
function pullInside(points: Vec2[], faces: readonly number[][], isRim: (v: number) => boolean, rings: readonly Ring[], loops: readonly Vec2[][]): void {
  const of = new Map<number, number[]>();
  faces.forEach((f, k) => f.forEach((v) => of.set(v, [...(of.get(v) ?? []), k])));
  for (let round = 0; round < 4; round++) for (const f of faces) f.forEach((a, i) => {
    const b = f[(i + 1) % f.length]!;
    if (!isRim(a) || !isRim(b)) return;
    let [worst, dx, dy] = [0.02, 0, 0];
    for (const k of [0.25, 0.5, 0.75]) {
      const m = { x: points[a]!.x + k * (points[b]!.x - points[a]!.x), y: points[a]!.y + k * (points[b]!.y - points[a]!.y) };
      if (isInside(m, loops)) continue;
      for (const r of rings) { const { t, d } = r.project(m); if (d > worst && d < 1) { const q = r.at(t); (worst = d, dx = q.x - m.x, dy = q.y - m.y); } }
    }
    if (dx === 0 && dy === 0) return;
    for (const v of [a, b]) {
      const old = points[v]!;
      points[v] = { x: old.x + dx, y: old.y + dy };
      if (!of.get(v)!.every((k) => isConvexPolygon(faces[k]!.map((u) => points[u]!), 1e-3))) points[v] = old;
    }
  });
}

/** The two cells a merged one was made of, in case it cannot be made convex. */
type Parts = Map<readonly number[], readonly [number[], number[]]>;
const MAX_SIDES = 6;

/** Join triangles with a neighbour, as three strands round a triangle leave no room. Relaxing rounds out hollow ones. */
function mergeTriangles(points: readonly Vec2[], given: readonly number[][], parts: Parts, rim: number): number[][] {
  const area = (f: readonly number[]): number => f.reduce((s, v, i) => { const [a, b] = [points[v]!, points[f[(i + 1) % f.length]!]!]; return s + a.x * b.y - a.y * b.x; }, 0);
  const faces = given.map((f) => {
    if (area(f) > 0) return f;
    const turned = [...f].reverse();
    if (parts.has(f)) parts.set(turned, parts.get(f)!);
    return turned;
  });
  const bySide = new Map<string, number>();
  const around = new Map<number, number>();
  faces.forEach((f, k) => f.forEach((v, i) => { bySide.set(`${v},${f[(i + 1) % f.length]}`, k); around.set(v, (around.get(v) ?? 0) + 1); }));
  const options: { tri: number; other: number; a: number; b: number; joined: number[]; cost: number }[] = [];
  faces.forEach((f, tri) => {
    if (f.length !== 3) return;
    f.forEach((a, i) => {
      const [b, tip] = [f[(i + 1) % 3]!, f[(i + 2) % 3]!];
      const other = bySide.get(`${b},${a}`);
      if (other === undefined) return;
      const g = faces[other]!;
      if (g.length >= MAX_SIDES || g.includes(tip)) return;
      const at = g.indexOf(b);
      const joined = [...g.slice(0, at + 1), tip, ...g.slice(at + 1)];
      const corner = worstCorner(joined.map((v) => points[v]!));
      if (corner > -0.2) options.push({ tri, other, a, b, joined, cost: 0.12 * joined.length - Math.min(corner, 0.8) });
    });
  });
  const out: (number[] | null)[] = [...faces];
  for (const { tri, other, a, b, joined } of options.sort((p, q) => p.cost - q.cost)) {
    if (out[tri] !== faces[tri] || out[other] !== faces[other]) continue;
    // An inner point needs three cells round it, or two of them cannot both be convex there.
    if ([a, b].some((v) => around.get(v)! < (v < rim ? 2 : 4))) continue;
    for (const v of [a, b]) around.set(v, around.get(v)! - 1);
    parts.set(joined, [faces[tri]!, faces[other]!]);
    out[tri] = joined;
    out[other] = null;
  }
  return out.filter((f) => f !== null);
}

/** Undo merges that relaxing did not make convex. */
function splitBack(points: readonly Vec2[], faces: readonly number[][], parts: Parts): number[][] {
  return faces.flatMap((f) => {
    const made = parts.get(f);
    return made && worstCorner(f.map((v) => points[v]!)) < 0.05 ? splitBack(points, made, parts) : [f];
  });
}

/** The sharpest and flattest corners that relaxing may make, in degrees. Evening out area alone makes thin wedges. */
const SHARPEST = 60;
const FLATTEST = 165;

/** How strongly cells are pulled to a regular shape, and to the area their place asks for. */
interface Pull {
  readonly shape: number;
  readonly area: number;
}
/** While cells still merge: rounds them out. */
const SMOOTH: Pull = { shape: 1, area: 0 };
/** Last: gives every cell the same room, which looks calmer than regular corners and sides do. */
const EVEN: Pull = { shape: 0.5, area: 3 };
const EVEN_ROUNDS = 12;
const TIDY_PASSES = 8;

/** A regular polygon with the area of a square of side 1. */
function regularShape(sides: number): Vec2[] {
  const r = Math.sqrt(2 / (sides * Math.sin((2 * Math.PI) / sides)));
  return Array.from({ length: sides }, (_, i) => ({ x: r * Math.cos((2 * Math.PI * i) / sides), y: r * Math.sin((2 * Math.PI * i) / sides) }));
}

/** Move points so that cells get more regular or more equal in area. Outline points slide along their outline. */
export function relaxShapes(points: Vec2[], faces: readonly number[][], rimOf: (v: number) => { ring: Ring; pinned: boolean } | null, sizeAt: (p: Vec2) => number, rounds: number, pull: Pull): void {
  const of: number[][] = points.map(() => []);
  faces.forEach((f, k) => f.forEach((v) => of[v]!.push(k)));
  const turnOf = (f: readonly number[]): number => (f.reduce((s, v, i) => { const [p, q] = [points[v]!, points[f[(i + 1) % f.length]!]!]; return s + p.x * q.y - q.x * p.y; }, 0) > 0 ? 1 : -1);
  const turns = faces.map(turnOf);
  const shapes = faces.map((f, k) => {
    const shape = regularShape(f.length);
    // Mirrored, the shape runs the other way round, as the cell does.
    return turns[k] === 1 ? shape : shape.map((p) => ({ x: p.x, y: -p.y }));
  });
  const along: (number | undefined)[] = [];
  for (let round = 0; round < rounds; round++) {
    const sum = points.map(() => ({ x: 0, y: 0, n: 0 }));
    faces.forEach((f, k) => {
      const shape = shapes[k]!;
      const c = { x: f.reduce((s, v) => s + points[v]!.x, 0) / f.length, y: f.reduce((s, v) => s + points[v]!.y, 0) / f.length };
      // The turn and scale that bring the shape closest to the cell.
      let [a, b, norm] = [0, 0, 0];
      f.forEach((v, i) => {
        const [dx, dy, t] = [points[v]!.x - c.x, points[v]!.y - c.y, shape[i]!];
        a += t.x * dx + t.y * dy;
        b += t.x * dy - t.y * dx;
        norm += t.x * t.x + t.y * t.y;
      });
      const scale = Math.hypot(a, b) / norm || 1e-9;
      const to = (scale + 0.5 * (sizeAt(c) - scale)) / scale / norm;
      f.forEach((v, i) => {
        const t = shape[i]!;
        const s = sum[v]!;
        s.x += pull.shape * (c.x + to * (a * t.x - b * t.y));
        s.y += pull.shape * (c.y + to * (b * t.x + a * t.y));
        s.n += pull.shape;
      });
      // The shortest move that gives the cell its area: each corner goes square to the line between its neighbours.
      let [area, steep] = [0, 0];
      const push = f.map((v, i) => {
        const [p, q, r] = [points[f[(i + f.length - 1) % f.length]!]!, points[v]!, points[f[(i + 1) % f.length]!]!];
        area += (q.x * r.y - r.x * q.y) / 2;
        const g = { x: (r.y - p.y) / 2, y: (p.x - r.x) / 2 };
        steep += g.x * g.x + g.y * g.y;
        return g;
      });
      const off = (turns[k]! * sizeAt(c) ** 2 - area) / steep;
      f.forEach((v, i) => {
        const s = sum[v]!;
        s.x += pull.area * (points[v]!.x + off * push[i]!.x * f.length / 2);
        s.y += pull.area * (points[v]!.y + off * push[i]!.y * f.length / 2);
        s.n += pull.area;
      });
    });
    points.forEach((old, v) => {
      const s = sum[v]!;
      const rim = rimOf(v);
      if (s.n === 0 || rim?.pinned) return;
      let to = { x: old.x + 0.6 * (s.x / s.n - old.x), y: old.y + 0.6 * (s.y / s.n - old.y) };
      if (rim) {
        along[v] = rim.ring.project(to, (along[v] ??= rim.ring.project(old).t), sizeAt(old)).t;
        to = rim.ring.at(along[v]!);
      }
      const before = Math.min(...of[v]!.map((k) => cornerRoom(faces[k]!.map((u) => points[u]!))));
      points[v] = to;
      const after = Math.min(...of[v]!.map((k) => cornerRoom(faces[k]!.map((u) => points[u]!))));
      if (dist(to, old) > 0.4 * sizeAt(old) || (after < 1 && after < before)) (points[v] = old, along[v] = undefined);
    });
  }
}

/** At least 1 when every corner is between `SHARPEST` and `FLATTEST`, less the further one is outside. */
function cornerRoom(f: readonly Vec2[]): number {
  const n = f.length;
  const area = f.reduce((s, p, i) => { const q = f[(i + 1) % n]!; return s + p.x * q.y - q.x * p.y; }, 0);
  return Math.min(...f.map((q, i) => {
    const [p, r] = [f[(i + n - 1) % n]!, f[(i + 1) % n]!];
    const turn = Math.atan2(((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)) * Math.sign(area), (q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y));
    const angle = 180 - (turn * 180) / Math.PI;
    return Math.min(angle / SHARPEST, (180 - angle) / (180 - FLATTEST));
  }));
}

/** Sine of the flattest or sharpest corner, below 0 when the face is not convex. */
function worstCorner(f: readonly Vec2[]): number {
  const n = f.length;
  let sum = 0;
  let worst = 1;
  const sines = f.map((q, i) => { const [p, r] = [f[(i + n - 1) % n]!, f[(i + 1) % n]!]; sum += q.x * r.y - q.y * r.x; return ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)) / (dist(p, q) * dist(q, r) || 1); });
  for (const v of sines) worst = Math.min(worst, v * Math.sign(sum));
  return worst > 0 && !isConvexPolygon(f) ? -0.01 : worst;
}

/** Trim slivers off the outline, where strands would be squeezed together. */
function trimSlivers(points: readonly Vec2[], faces: readonly number[][]): number[][] {
  let kept = [...faces];
  for (;;) {
    const count = new Map<string, number>();
    const key = (v: number, w: number): string => (v < w ? `${v},${w}` : `${w},${v}`);
    for (const f of kept) f.forEach((v, i) => { const k = key(v, f[(i + 1) % f.length]!); count.set(k, (count.get(k) ?? 0) + 1); });
    const next = kept.filter((f) => worstCorner(f.map((v) => points[v]!)) > (f.length === 3 ? 0.42 : 0.3) || f.every((v, i) => count.get(key(v, f[(i + 1) % f.length]!)) === 2));
    if (next.length === kept.length) return kept;
    kept = next;
  }
}

/** Faces with no neighbour would only be stray rings. */
function dropLoners(faces: readonly number[][]): number[][] {
  const count = new Map<string, number>();
  const sides = (f: readonly number[]): string[] => f.map((v, i) => { const w = f[(i + 1) % f.length]!; return v < w ? `${v},${w}` : `${w},${v}`; });
  for (const f of faces) for (const k of sides(f)) count.set(k, (count.get(k) ?? 0) + 1);
  return faces.filter((f) => sides(f).some((k) => count.get(k)! > 1));
}

export interface FlowOptions extends RowsOptions {
  /** Cell size at a point over its zone's, to let cells grow and shrink smoothly inside a zone. */
  grade?(zone: number, p: Vec2): number;
  /** Over how many cells sizes may drift to suit the way the weave turns; 0 for none. */
  readonly drift?: number;
  /** Through about how many cells a row may be drawn or erased to be rid of one of its ends; 0 leaves ends alone. */
  readonly tidy?: number;
}

/** Lets other work in between zones, and stops with an `AbortError` once `signal` is aborted. */
export async function flowMesh(zones: Zones, place: (p: Vec2) => Vec2, { gap, smallest, sizeOf, grade, drift = 0, tidy = 0 }: FlowOptions, signal?: AbortSignal): Promise<{ mesh: HalfEdgeMesh; lost: number }> {
  const mesh = new HalfEdgeMesh();
  let lost = 0;
  for (let zone = 0; zone < zones.ink.length; zone++) {
    const size = sizeOf(zone);
    if (size === 0) continue;
    await Bun.sleep(0);
    signal?.throwIfAborted();
    const { points, faces } = fillZone(zoneLoops(zones, zone), size, smallest, gap, (p) => grade?.(zone, p) ?? 1, drift, tidy);
    const ids = new Map<number, string>();
    for (const f of faces) {
      try {
        if (!isConvexPolygon(f.map((v) => points[v]!))) throw new Error();
        mesh.addFace(f.map((v) => ids.get(v) ?? (ids.set(v, mesh.addVertex(place(points[v]!)).id), ids.get(v)!)));
      } catch {
        lost++;
      }
    }
  }
  return { mesh, lost };
}
