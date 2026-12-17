/** Three ways to make a mesh follow linework. */
import Delaunator from "delaunator";
import { HalfEdgeMesh, encloseSketch, isConvexPolygon } from "../../src/core/index.ts";
import type { SketchStroke, Vec2 } from "../../src/core/index.ts";
import type { Field } from "./lib.ts";
import { spaceLines } from "./lines.ts";
import type { Linework, Polyline } from "./lines.ts";

type Place = (p: Vec2) => Vec2;
const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

export function buildMesh(points: readonly Vec2[], faces: readonly (readonly number[])[], walls: ReadonlySet<string>, place: Place) {
  const mesh = new HalfEdgeMesh();
  const ids = new Map<number, string>();
  let lost = 0;
  for (const f of faces) {
    try {
      if (!isConvexPolygon(f.map((v) => points[v]!))) throw new Error();
      mesh.addFace(f.map((v) => ids.get(v) ?? (ids.set(v, mesh.addVertex(place(points[v]!)).id), ids.get(v)!)));
    } catch {
      lost++;
    }
  }
  let walled = 0;
  for (const k of walls) {
    const [a, b] = k.split(",").map((v) => ids.get(Number(v)));
    const edge = a && b ? mesh.findEdgeBetween(a, b) : null;
    if (edge) (mesh.setEdgeState(edge.id, "wall"), walled++);
  }
  return { mesh, lost, walled };
}

/** The lines themselves become the knot: each is a chain of strokes for the Sketch tool's enclosure. */
export function linesAsKnot(lines: readonly Polyline[], step: number, place: Place): { mesh: HalfEdgeMesh; strokes: number } {
  for (let gap = step; gap < step * 3; gap *= 1.15) {
    const { points, runs } = spaceLines(lines, step, gap);
    const at = points.map(place);
    const strokes: SketchStroke[] = runs.flatMap(({ nodes, closed }) =>
      (closed ? [...nodes, nodes[0]!] : nodes).slice(1).map((b, i) => ({ points: [at[nodes[i]!]!, at[b]!] })),
    );
    try {
      return { mesh: encloseSketch(strokes).mesh, strokes: strokes.length };
    } catch (e) {
      if (!(e as Error).message.includes("too close")) throw e;
    }
  }
  throw new Error("Lines are too close together");
}

/**
 * Square grid bent onto the lines: the grid vertices a line passes are pulled onto it, the edges between them become
 * walls, and the rest of the grid relaxes. A line that runs diagonally splits the squares it crosses.
 */
export function gridSnappedToLines(field: Field, lines: readonly Polyline[], place: Place, inside: (c: Vec2) => boolean) {
  const { cols, rows } = field;
  const stride = cols + 1;
  const pos: Vec2[] = Array.from({ length: stride * (rows + 1) }, (_, i) => ({ x: i % stride, y: Math.floor(i / stride) }));
  const home = pos.map((p) => ({ ...p }));
  const pinned = new Uint8Array(pos.length);
  const walls = new Set<string>();
  // By cell, which of its diagonals is drawn.
  const diagonal = new Map<number, 0 | 1>();

  for (const line of lines) {
    // Grid vertices in the order the line passes nearest to them.
    const dense = line.closed ? [...line.points, line.points[0]!] : line.points;
    const hits: { v: number; p: Vec2; d: number }[] = [];
    dense.forEach((p) => {
      const v = Math.min(rows, Math.max(0, Math.round(p.y))) * stride + Math.min(cols, Math.max(0, Math.round(p.x)));
      const d = dist(p, home[v]!);
      const last = hits.at(-1);
      if (last?.v === v) {
        if (d < last.d) (last.p = p, (last.d = d));
      } else hits.push({ v, p, d });
    });
    // Cut the corner of a staircase step when a diagonal will do.
    const path: typeof hits = [];
    hits.forEach((hit, i) => {
      const a = path.at(-1);
      const c = hits[i + 1];
      if (a && c && Math.abs(home[a.v]!.x - home[c.v]!.x) === 1 && Math.abs(home[a.v]!.y - home[c.v]!.y) === 1 && hit.d > 0.35) return;
      path.push(hit);
    });
    let prev: number | null = null;
    let run = 0;
    path.forEach(({ v, p }, i) => {
      const revisit = line.closed && i === path.length - 1 && v === path[0]!.v;
      if (pinned[v] && !revisit) {
        // Met an earlier line: join it and start again beyond.
        if (prev !== null) link(prev, v);
        prev = v;
        run = 0;
        return;
      }
      if (!revisit) {
        pinned[v] = 1;
        pos[v] = p;
      }
      if (prev !== null) link(prev, v);
      prev = v;
      run++;
    });
  }
  function link(a: number, b: number): void {
    const [p, q] = [home[a]!, home[b]!];
    const [dx, dy] = [Math.abs(p.x - q.x), Math.abs(p.y - q.y)];
    if (a === b || dx > 1 || dy > 1) return;
    if (dx + dy === 2) {
      const cell = Math.min(p.y, q.y) * cols + Math.min(p.x, q.x);
      const way = (q.x - p.x) * (q.y - p.y) > 0 ? 0 : 1;
      if (diagonal.has(cell) && diagonal.get(cell) !== way) return;
      diagonal.set(cell, way);
    }
    walls.add(key(a, b));
  }

  const faces: number[][] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if (!inside({ x: x + 0.5, y: y + 0.5 })) continue;
    const [a, b, c, d] = [y * stride + x, y * stride + x + 1, (y + 1) * stride + x + 1, (y + 1) * stride + x];
    const way = diagonal.get(y * cols + x);
    if (way === 0) faces.push([a, b, c], [a, c, d]);
    else if (way === 1) faces.push([a, b, d], [b, c, d]);
    else faces.push([a, b, c, d]);
  }
  relax(pos, home, pinned, faces);
  return { ...buildMesh(pos, faces, walls, place), onLine: pos.filter((_, v) => pinned[v]).map(place) };
}

/** Even out the free vertices, then loosen pinned ones wherever a face is still not safely convex. */
function relax(pos: Vec2[], home: readonly Vec2[], pinned: Uint8Array, faces: number[][]): void {
  const near: Set<number>[] = pos.map(() => new Set());
  for (const f of faces) f.forEach((v, i) => { const w = f[(i + 1) % f.length]!; near[v]!.add(w); near[w]!.add(v); });
  const average = (v: number): Vec2 => {
    let [x, y] = [0, 0];
    for (const w of near[v]!) (x += pos[w]!.x, y += pos[w]!.y);
    return { x: x / near[v]!.size, y: y / near[v]!.size };
  };
  const ease = (v: number, to: Vec2, t: number): void => { pos[v] = { x: pos[v]!.x + (to.x - pos[v]!.x) * t, y: pos[v]!.y + (to.y - pos[v]!.y) * t }; };
  for (let i = 0; i < 60; i++) pos.forEach((_, v) => {
    if (pinned[v] || near[v]!.size < 3) return;
    const a = average(v);
    ease(v, { x: a.x * 0.85 + home[v]!.x * 0.15, y: a.y * 0.85 + home[v]!.y * 0.15 }, 0.6);
  });
  for (let i = 0; i < 200; i++) {
    let bad = 0;
    for (const f of faces) {
      f.forEach((v, k) => {
        const [p, q, r] = [pos[f[(k - 1 + f.length) % f.length]!]!, pos[v]!, pos[f[(k + 1) % f.length]!]!];
        const turn = ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)) / (dist(p, q) * dist(q, r) || 1);
        if (turn > 0.17) return;
        bad++;
        for (const u of f) ease(u, pinned[u] ? home[u]! : average(u), pinned[u] ? 0.06 : 0.2);
      });
    }
    if (bad === 0) return;
  }
}

/**
 * Tiles turned to follow the picture (after Hausner, "Simulating Decorative Mosaics", 2001): relax points with a square
 * distance measured along the local direction, keep the points on the lines fixed, and join them into a mostly-quad mesh.
 */
export function mosaic(field: Field, work: Linework, step: number, place: Place, opts: { steps?: number; walls?: boolean; density?: boolean } = {}) {
  const { steps = 25, walls: useWalls = true, density = false } = opts;
  const RES = 5;
  const [w, h] = [field.cols * RES, field.rows * RES];
  const inked = new Float64Array(w * h);
  const [ux, uy] = [new Float64Array(w * h), new Float64Array(w * h)];
  let mass = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const [cx, cy] = [(x + 0.5) / RES, (y + 0.5) / RES];
    const ink = field.at(cx, cy);
    inked[i] = ink > 0 ? (density ? 0.12 + ink * ink : 1) : 0;
    mass += inked[i]!;
    const { angle } = work.angleAt(cx, cy);
    ux[i] = Math.cos(angle);
    uy[i] = Math.sin(angle);
  }
  const placed = spaceLines(useWalls ? work.lines : [], step, step * 0.8);
  const fixed = placed.points.length;
  const points: Vec2[] = [...placed.points];
  const count = Math.max(fixed + 1, Math.round(mass / (RES * RES * step * step)));

  // Start on a jittered grid over the subject, skipping places next to a line.
  const wanted = count - fixed;
  const candidates: Vec2[] = [];
  let seed = 7;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cumulative = new Float64Array(w * h);
  let run = 0;
  inked.forEach((v, i) => (cumulative[i] = run += v));
  for (let tries = 0; candidates.length < wanted && tries < wanted * 30; tries++) {
    const t = random() * run;
    let [lo, hi] = [0, cumulative.length - 1];
    while (lo < hi) { const m = (lo + hi) >> 1; if (cumulative[m]! > t) hi = m; else lo = m + 1; }
    const p = { x: ((lo % w) + random()) / RES, y: (Math.floor(lo / w) + random()) / RES };
    const gap = tries < wanted * 15 ? 0.6 * step : 0;
    if ([...placed.points, ...candidates].every((q) => dist(p, q) >= gap)) candidates.push(p);
  }
  points.push(...candidates);

  const B = step * (density ? 2 : 1.2);
  const [bw, bh] = [Math.ceil(field.cols / B), Math.ceil(field.rows / B)];
  for (let it = 0; it < steps; it++) {
    const buckets: number[][] = Array.from({ length: bw * bh }, () => []);
    const bx = (v: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor(v / B)));
    points.forEach((p, i) => buckets[bx(p.y, bh) * bw + bx(p.x, bw)]!.push(i));
    const sum = new Float64Array(points.length * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inked[i] === 0) continue;
      const [cx, cy] = [(x + 0.5) / RES, (y + 0.5) / RES];
      let [best, bestD] = [-1, Infinity];
      for (let ring = 1; ring <= 6; ring++) {
        for (let j = Math.max(0, bx(cy, bh) - ring); j <= Math.min(bh - 1, bx(cy, bh) + ring); j++)
          for (let k = Math.max(0, bx(cx, bw) - ring); k <= Math.min(bw - 1, bx(cx, bw) + ring); k++)
            for (const p of buckets[j * bw + k]!) {
              const [dx, dy] = [points[p]!.x - cx, points[p]!.y - cy];
              const d = Math.max(Math.abs(dx * ux[i]! + dy * uy[i]!), Math.abs(dy * ux[i]! - dx * uy[i]!));
              if (d < bestD) (best = p, (bestD = d));
            }
        if (bestD < ring * B * 0.7) break;
      }
      if (best < 0) continue;
      const m = inked[i]! * (density ? inked[i]! : 1);
      sum[best * 3]! += m;
      sum[best * 3 + 1]! += m * cx;
      sum[best * 3 + 2]! += m * cy;
    }
    for (let p = fixed; p < points.length; p++) if (sum[p * 3]! > 0) points[p] = { x: sum[p * 3 + 1]! / sum[p * 3]!, y: sum[p * 3 + 2]! / sum[p * 3]! };
  }

  const walls = new Set<string>();
  for (const { nodes, closed } of placed.runs) (closed ? [...nodes, nodes[0]!] : nodes).slice(1).forEach((b, i) => walls.add(key(nodes[i]!, b)));
  const triangles = Delaunator.from(points, (p) => p.x, (p) => p.y).triangles;
  const tris: number[][] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    const f = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!];
    const ps = f.map((v) => points[v]!);
    const c = { x: (ps[0]!.x + ps[1]!.x + ps[2]!.x) / 3, y: (ps[0]!.y + ps[1]!.y + ps[2]!.y) / 3 };
    const onWalls = f.filter((v, i) => walls.has(key(v, f[(i + 1) % 3]!))).length;
    const longest = Math.max(...ps.map((p, i) => dist(p, ps[(i + 1) % 3]!)));
    const area = Math.abs((ps[1]!.x - ps[0]!.x) * (ps[2]!.y - ps[0]!.y) - (ps[1]!.y - ps[0]!.y) * (ps[2]!.x - ps[0]!.x)) / 2;
    if (field.at(c.x, c.y) > 0 && area > 0.08 * longest * longest && (onWalls > 0 || density || longest < 2.4 * step)) tris.push(f);
  }
  const faces = pairIntoQuads(points, tris, walls);
  const quads = faces.filter((f) => f.length === 4).length;
  return { ...buildMesh(points, faces, walls, place), quadShare: quads / faces.length, fixed };
}

/** Merge triangles into quads, squarest first, never across a wall. */
export function pairIntoQuads(points: readonly Vec2[], tris: readonly number[][], walls: ReadonlySet<string>): number[][] {
  const bySide = new Map<string, number[]>();
  tris.forEach((f, t) => f.forEach((v, i) => { const k = key(v, f[(i + 1) % 3]!); bySide.set(k, [...(bySide.get(k) ?? []), t]); }));
  const options: { s: number; t: number; quad: number[]; off: number }[] = [];
  for (const [k, [s, t]] of bySide) {
    if (t === undefined || walls.has(k)) continue;
    const [a, b] = k.split(",").map(Number) as [number, number];
    const far = (f: number[]): number => f.find((v) => v !== a && v !== b)!;
    const quad = [a, far(tris[s!]!), b, far(tris[t]!)];
    const corner = (i: number): number => {
      const [p, q, r] = [points[quad[(i + 3) % 4]!]!, points[quad[i]!]!, points[quad[(i + 1) % 4]!]!];
      return Math.acos(((p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y)) / (dist(p, q) * dist(r, q)));
    };
    const off = Math.max(...[0, 1, 2, 3].map((i) => Math.abs(corner(i) - Math.PI / 2)));
    if (off < 1.05 && isConvexPolygon(quad.map((v) => points[v]!))) options.push({ s: s!, t, quad, off });
  }
  const used = new Set<number>();
  const faces: number[][] = [];
  for (const { s, t, quad } of options.sort((p, q) => p.off - q.off)) {
    if (used.has(s) || used.has(t)) continue;
    used.add(s).add(t);
    faces.push(quad);
  }
  tris.forEach((f, t) => used.has(t) || faces.push(f));
  return faces;
}
