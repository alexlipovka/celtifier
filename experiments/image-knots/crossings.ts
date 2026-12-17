/**
 * Dots as crossings. Dots are joined until each has four strand ends, then the regions are two-coloured: dark ones
 * become mesh vertices, light ones faces, and each dot the edge between its two dark regions.
 */
import Delaunator from "delaunator";
import { HalfEdgeMesh, isConvexPolygon } from "../../src/core/index.ts";
import type { Vec2 } from "../../src/core/index.ts";

export interface CrossingMesh {
  readonly mesh: HalfEdgeMesh;
  readonly stats: {
    readonly dots: number;
    /** Dots removed because no four edges could be found for them. */
    readonly dropped: number;
    readonly lostFaces: number;
    /** Mean and 95th percentile distance from a dot to its crossing, in dot spacings. */
    readonly drift: readonly [number, number];
  };
}

interface Link {
  readonly a: number;
  readonly b: number;
  readonly cost: number;
  on: boolean;
}

const d2 = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);

/** Delaunay triangles over the subject. */
function triangulate(points: readonly Vec2[], covers: (t: readonly Vec2[]) => boolean) {
  const { triangles, halfedges } = Delaunator.from([...points], (p) => p.x, (p) => p.y);
  const kept = Array.from({ length: triangles.length / 3 }, (_, t) => covers([0, 1, 2].map((k) => points[triangles[3 * t + k]!]!)));
  // Peel slivers off the outline; their crossings would land far outside it.
  for (let changed = true; changed; ) {
    changed = false;
    for (let t = 0; t < kept.length; t++) {
      if (!kept[t]) continue;
      const [a, b, c] = [0, 1, 2].map((k) => points[triangles[3 * t + k]!]!) as [Vec2, Vec2, Vec2];
      const longest = Math.max(d2(a, b), d2(b, c), d2(c, a));
      const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
      const exposed = [0, 1, 2].some((k) => halfedges[3 * t + k]! < 0 || !kept[Math.floor(halfedges[3 * t + k]! / 3)]);
      if (exposed && area < 0.12 * longest * longest) kept[t] = !(changed = true);
    }
  }
  return { triangles, halfedges, kept };
}

/** Switch links off until each dot keeps its target degree, along alternating off/on paths. Returns unsolved dots. */
function thinToFour(count: number, links: Link[], mayPass: Uint8Array): number[] {
  const at: number[][] = Array.from({ length: count }, () => []);
  links.forEach((l, i) => {
    at[l.a]!.push(i);
    at[l.b]!.push(i);
  });
  const excess = at.map((l, i) => (l.length >= 4 ? l.length - 4 : (mayPass[i] = 1, l.length - 2)));
  for (const l of [...links].sort((p, q) => q.cost - p.cost)) {
    if (excess[l.a]! > 0 && excess[l.b]! > 0) {
      l.on = false;
      excess[l.a]!--;
      excess[l.b]!--;
    }
  }
  const augment = (start: number, accept: (v: number) => boolean): boolean => {
    interface State { v: number; link: number; prev: State | null }
    const seen = new Set<number>();
    let queue: State[] = [{ v: start, link: -1, prev: null }];
    for (let depth = 0; queue.length > 0 && depth < 60; depth++) {
      const removing = depth % 2 === 0;
      const next: State[] = [];
      for (const s of queue) {
        for (const i of at[s.v]!) {
          const l = links[i]!;
          if (l.on !== removing) continue;
          const w = l.a === s.v ? l.b : l.a;
          const key = w * 2 + (removing ? 1 : 0);
          if (seen.has(key)) continue;
          let used = false;
          for (let p: State | null = s; p; p = p.prev) used ||= p.link === i;
          if (used) continue;
          const state = { v: w, link: i, prev: s };
          if (removing && w !== start && accept(w)) {
            for (let p: State | null = state; p && p.link >= 0; p = p.prev) links[p.link]!.on = !links[p.link]!.on;
            return true;
          }
          seen.add(key);
          next.push(state);
        }
      }
      queue = next;
    }
    return false;
  };
  for (let v = 0; v < count; v++) {
    while (excess[v]! > 0) {
      let end = -1;
      if (augment(v, (w) => excess[w]! > 0 && ((end = w), true))) {
        excess[v]!--;
        excess[end]!--;
        continue;
      }
      // Some dots may give up two links, leaving one strand that just passes or turns there.
      const onCount = (w: number): number => at[w]!.filter((i) => links[i]!.on).length;
      if (augment(v, (w) => mayPass[w] === 1 && excess[w] === 0 && onCount(w) === 4 && ((end = w), true))) {
        excess[v]!--;
        excess[end]!++;
        continue;
      }
      break;
    }
  }
  improve(count, links, at);
  return excess.flatMap((e, i) => (e > 0 ? [i] : []));
}

/** Local search: trade the links of alternating 4-cycles (off two, on two) whenever the crossings get squarer. */
function improve(count: number, links: Link[], at: readonly number[][]): void {
  for (let round = 0; round < 6; round++) {
    let changed = 0;
    for (let a = 0; a < count; a++) {
      for (const i of at[a]!) {
        const ab = links[i]!;
        if (!ab.on) continue;
        const b = ab.a === a ? ab.b : ab.a;
        for (const j of at[b]!) {
          const bc = links[j]!;
          if (bc.on) continue;
          const c = bc.a === b ? bc.b : bc.a;
          let best: [Link, Link] | null = null;
          let gain = 1e-6;
          for (const k of at[c]!) {
            const cd = links[k]!;
            if (!cd.on) continue;
            const d = cd.a === c ? cd.b : cd.a;
            if (d === a || d === b) continue;
            const da = at[a]!.map((m) => links[m]!).find((l) => !l.on && (l.a === d || l.b === d));
            if (!da) continue;
            const g = ab.cost + cd.cost - bc.cost - da.cost;
            if (g > gain) {
              gain = g;
              best = [cd, da];
            }
          }
          if (best) {
            ab.on = false;
            bc.on = true;
            best[0].on = false;
            best[1].on = true;
            changed++;
            break;
          }
        }
      }
    }
    if (changed === 0) return;
  }
}

export function meshFromCrossings(input: readonly Vec2[], covers: (t: readonly Vec2[]) => boolean, place: (p: Vec2) => Vec2): CrossingMesh {
  let points = [...input];
  for (let attempt = 0; attempt < 150; attempt++) {
    const { triangles, halfedges, kept } = triangulate(points, covers);
    const links: Link[] = [];
    const linkOf = new Int32Array(triangles.length).fill(-1);
    const onOutline = new Uint8Array(points.length);
    for (let e = 0; e < triangles.length; e++) {
      const twin = halfedges[e]!;
      const here = kept[Math.floor(e / 3)]!;
      const there = twin >= 0 && kept[Math.floor(twin / 3)]!;
      if ((!here && !there) || (twin >= 0 && twin < e)) continue;
      const a = triangles[e]!;
      const b = triangles[e % 3 === 2 ? e - 2 : e + 1]!;
      const outline = here !== there;
      if (outline) onOutline[a] = onOutline[b] = 1;
      linkOf[e] = links.length;
      if (twin >= 0) linkOf[twin] = links.length;
      links.push({ a, b, cost: d2(points[a]!, points[b]!) ** 2 * (outline ? 0.3 : 1), on: true });
    }
    const degree = new Int32Array(points.length);
    links.forEach((l) => (degree[l.a]!++, degree[l.b]!++));
    const loose = points.flatMap((_, i) => (degree[i]! < 2 ? [i] : []));
    const bad = loose.length > 0 ? loose : thinToFour(points.length, links, attempt < 5 ? onOutline : onOutline.fill(1));
    if (bad.length > 0) {
      // Dropping one dot of a stuck pair fixes the parity, so never drop more than half.
      const drop = new Set(loose.length > 0 ? bad : bad.filter((_, i) => attempt > 20 || i % 2 === 0));
      points = points.filter((_, i) => !drop.has(i));
      continue;
    }
    return build(points, input.length, links, { triangles, halfedges, kept, linkOf }, place);
  }
  throw new Error("No four-ended graph found");
}

function build(
  points: readonly Vec2[],
  dots: number,
  links: readonly Link[],
  { triangles, kept, linkOf }: { triangles: Uint32Array; halfedges: Int32Array; kept: boolean[]; linkOf: Int32Array },
  place: (p: Vec2) => Vec2,
): CrossingMesh {
  // Regions: triangles merged across links that are off. Index `kept.length` is the outside.
  const outside = kept.length;
  const parent = Array.from({ length: outside + 1 }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  // By directed side "a,b", the triangle it belongs to.
  const sideOf = new Map<string, number>();
  const trianglesOf: number[][] = links.map(() => []);
  for (let e = 0; e < triangles.length; e++) {
    const t = Math.floor(e / 3);
    if (!kept[t]) continue;
    trianglesOf[linkOf[e]!]!.push(t);
    sideOf.set(`${triangles[e]},${triangles[e % 3 === 2 ? e - 2 : e + 1]}`, t);
  }
  links.forEach((l, i) => {
    if (!l.on) parent[find(trianglesOf[i]![0]!)] = find(trianglesOf[i]![1] ?? outside);
  });
  const regionAt = (a: number, b: number): number => find(sideOf.get(`${a},${b}`) ?? outside);

  // Walk every region with the same orientation as the triangles.
  const around: number[][] = points.map(() => []);
  for (const l of links) if (l.on) (around[l.a]!.push(l.b), around[l.b]!.push(l.a));
  around.forEach((n, i) => n.sort((p, q) => Math.atan2(points[p]!.y - points[i]!.y, points[p]!.x - points[i]!.x) - Math.atan2(points[q]!.y - points[i]!.y, points[q]!.x - points[i]!.x)));
  const [t0, t1, t2] = [0, 1, 2].map((k) => points[triangles[k]!]!) as [Vec2, Vec2, Vec2];
  const turn = (t1.x - t0.x) * (t2.y - t0.y) - (t1.y - t0.y) * (t2.x - t0.x) > 0 ? -1 : 1;
  const walkOf = new Map<string, number>();
  const walks: number[][] = [];
  for (let a = 0; a < points.length; a++) {
    for (const b of around[a]!) {
      if (walkOf.has(`${a},${b}`)) continue;
      const walk: number[] = [];
      let [u, v] = [a, b];
      while (!walkOf.has(`${u},${v}`)) {
        walkOf.set(`${u},${v}`, walks.length);
        walk.push(u);
        const n = around[v]!;
        const w = n[(n.indexOf(u) + turn + n.length) % n.length]!;
        [u, v] = [v, w];
      }
      walks.push(walk);
    }
  }
  const open = walks.map((w) => regionAt(w[0]!, w[1 % w.length]!) === find(outside));

  // Two-colour, starting each piece from its outside so that outline dots keep their crossings.
  const dark = new Int8Array(walks.length).fill(-1);
  const order = walks.map((_, i) => i).sort((p, q) => Number(open[q]) - Number(open[p]) || walks[q]!.length - walks[p]!.length);
  for (const start of order) {
    if (dark[start] !== -1) continue;
    dark[start] = 1;
    const stack = [start];
    while (stack.length > 0) {
      const w = stack.pop()!;
      walks[w]!.forEach((u, i) => {
        const v = walks[w]![(i + 1) % walks[w]!.length]!;
        const other = walkOf.get(`${v},${u}`)!;
        if (dark[other] === -1) {
          dark[other] = 1 - dark[w]!;
          stack.push(other);
        }
      });
    }
  }

  // Mesh vertices: the middle of each closed dark region, and one beyond each outline dot.
  const pos: Vec2[] = [];
  const centre = new Map<number, number>();
  walks.forEach((w, i) => {
    if (dark[i] !== 1 || open[i]) return;
    const ps = w.map((v) => points[v]!);
    centre.set(i, pos.push({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length }) - 1);
  });
  const outer = new Map<string, number>();
  walks.forEach((w, i) => {
    if (dark[i] !== 1 || !open[i]) return;
    w.forEach((dot, k) => {
      const before = w[(k - 1 + w.length) % w.length]!;
      if (around[dot]!.length !== 4) return;
      const n = around[dot]!;
      const opposite = n[(n.indexOf(before) + 2) % 4]!;
      const own = walkOf.get(`${before},${dot}`)!;
      const facing = [walkOf.get(`${opposite},${dot}`)!, walkOf.get(`${dot},${opposite}`)!].find((f) => dark[f] === 1 && f !== own);
      const c = facing === undefined ? undefined : centre.get(facing);
      const p = points[dot]!;
      const spacing = n.reduce((s, q) => s + d2(points[q]!, p), 0) / 4;
      let out: Vec2;
      if (c === undefined) {
        const after = w[(k + 1) % w.length]!;
        const mid = { x: (points[before]!.x + points[after]!.x) / 2 - p.x, y: (points[before]!.y + points[after]!.y) / 2 - p.y };
        const len = Math.hypot(mid.x, mid.y) || 1;
        out = { x: p.x + (mid.x / len) * spacing * 0.5, y: p.y + (mid.y / len) * spacing * 0.5 };
      } else {
        const len = d2(pos[c]!, p);
        const reach = Math.min(1, (0.8 * spacing) / len);
        out = { x: p.x + (p.x - pos[c]!.x) * reach, y: p.y + (p.y - pos[c]!.y) * reach };
      }
      outer.set(`${i},${dot},${before}`, pos.push(out) - 1);
    });
  });

  const faces: number[][] = [];
  const dotEdges: { u: number; v: number; dot: number }[] = [];
  walks.forEach((w, i) => {
    if (dark[i] === 1 || open[i]) return;
    const loop: number[] = [];
    w.forEach((u, k) => {
      const v = w[(k + 1) % w.length]!;
      const region = walkOf.get(`${v},${u}`)!;
      if (!open[region]) {
        loop.push(centre.get(region)!);
        return;
      }
      // The dark region runs v -> u: it enters v from the dot before it.
      const dw = walks[region]!;
      const at = dw.findIndex((x, m) => x === v && dw[(m + 1) % dw.length] === u);
      const beforeV = dw[(at - 1 + dw.length) % dw.length]!;
      for (const key of [`${region},${u},${v}`, `${region},${v},${beforeV}`]) {
        const o = outer.get(key);
        if (o !== undefined) loop.push(o);
      }
    });
    faces.push(loop.filter((x, k) => x !== loop[(k + 1) % loop.length]));
  });
  points.forEach((_, dot) => {
    const n = around[dot]!;
    if (n.length !== 4) return;
    const ends = n.flatMap((q) => {
      const r = walkOf.get(`${q},${dot}`)!;
      if (dark[r] !== 1) return [];
      const v = centre.get(r) ?? outer.get(`${r},${dot},${q}`);
      return v === undefined ? [] : [v];
    });
    if (ends.length === 2 && ends[0] !== ends[1]) dotEdges.push({ u: ends[0]!, v: ends[1]!, dot });
  });

  settle(pos, faces, dotEdges, points);

  const mesh = new HalfEdgeMesh();
  const ids = new Map<number, string>();
  let lost = 0;
  for (const f of faces) {
    const corners = f.map((v) => pos[v]!);
    if (new Set(f).size !== f.length || !isConvexPolygon(corners)) {
      lost++;
      continue;
    }
    try {
      mesh.addFace(f.map((v) => ids.get(v) ?? (ids.set(v, mesh.addVertex(place(pos[v]!)).id), ids.get(v)!)));
    } catch {
      lost++;
    }
  }
  const drift = dotEdges
    .map(({ u, v, dot }) => {
      const p = points[dot]!;
      const spacing = around[dot]!.reduce((s, q) => s + d2(points[q]!, p), 0) / 4;
      return d2({ x: (pos[u]!.x + pos[v]!.x) / 2, y: (pos[u]!.y + pos[v]!.y) / 2 }, p) / spacing;
    })
    .sort((a, b) => a - b);
  return {
    mesh,
    stats: {
      dots,
      dropped: dots - points.length,
      lostFaces: lost,
      drift: [drift.reduce((s, x) => s + x, 0) / drift.length, drift[Math.floor(drift.length * 0.95)]!],
    },
  };
}

/** Move mesh vertices so edge midpoints land on their dots, then give way where a face is not convex. */
function settle(pos: Vec2[], faces: readonly number[][], edges: readonly { u: number; v: number; dot: number }[], dots: readonly Vec2[]): void {
  const home = pos.map((p) => ({ ...p }));
  const near: { v: number; dot: number }[][] = pos.map(() => []);
  for (const { u, v, dot } of edges) (near[u]!.push({ v, dot }), near[v]!.push({ v: u, dot }));
  const PULL_HOME = 0.5;
  for (let i = 0; i < 60; i++) {
    pos.forEach((_, u) => {
      const n = near[u]!;
      if (n.length === 0) return;
      let [x, y] = [home[u]!.x * PULL_HOME * n.length, home[u]!.y * PULL_HOME * n.length];
      for (const { v, dot } of n) (x += 2 * dots[dot]!.x - pos[v]!.x, y += 2 * dots[dot]!.y - pos[v]!.y);
      const k = n.length * (1 + PULL_HOME);
      pos[u] = { x: x / k, y: y / k };
    });
  }
  for (let i = 0; i < 400; i++) {
    let moved = false;
    for (const f of faces) {
      if (f.length < 3) continue;
      const area = f.reduce((s, v, k) => s + pos[v]!.x * pos[f[(k + 1) % f.length]!]!.y - pos[v]!.y * pos[f[(k + 1) % f.length]!]!.x, 0);
      f.forEach((v, k) => {
        const p = pos[(f[(k - 1 + f.length) % f.length])!]!;
        const q = pos[v]!;
        const r = pos[f[(k + 1) % f.length]!]!;
        const turn = ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x)) / (d2(p, q) * d2(q, r) || 1);
        if (turn * Math.sign(area) > 0.12) return;
        moved = true;
        const n = near[v]!;
        if (n.length < 2) {
          // An outer vertex only has its spoke: push it out, away from the chord.
          if (n.length === 0) return;
          const c = pos[n[0]!.v]!;
          if (d2(q, c) < 1.4 * d2(home[v]!, c)) {
            pos[v] = { x: q.x + (q.x - c.x) * 0.04, y: q.y + (q.y - c.y) * 0.04 };
          }
          return;
        }
        const mx = n.reduce((s, e) => s + pos[e.v]!.x, 0) / n.length;
        const my = n.reduce((s, e) => s + pos[e.v]!.y, 0) / n.length;
        pos[v] = { x: q.x + (mx - q.x) * 0.2, y: q.y + (my - q.y) * 0.2 };
      });
    }
    if (!moved) return;
  }
}
