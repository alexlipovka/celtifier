/** Linework from an image: a smoothed direction field, thin line pixels, and polylines traced along them. */
import type { ImageRaster, Vec2 } from "../../src/core/index.ts";
import { sampleInkField } from "../../src/core/generators/imageField.ts";
import type { ImageToneOptions } from "../../src/core/generators/imageField.ts";
import { blur } from "./lib.ts";

export interface Polyline {
  readonly points: readonly Vec2[];
  readonly closed: boolean;
  readonly strength: number;
}

export interface Linework {
  /** In cell units of a grid with `detail` cells along the longer side. */
  readonly lines: readonly Polyline[];
  /** Direction along the nearest structure, radians, and how far to trust it (0 to 1). */
  angleAt(x: number, y: number): { angle: number; trust: number };
}

/** Working pixels per cell. */
const PX = 6;

export interface LineOptions {
  readonly mode: "edges" | "strokes";
  /** Blur before looking for lines, in cells; the smallest structure that can survive. */
  readonly sigma?: number;
  readonly high?: number;
  readonly low?: number;
  /** Shortest line kept, in cells. */
  readonly minLength?: number;
}

export function findLines(image: ImageRaster, detail: number, tone: ImageToneOptions, opts: LineOptions): Linework {
  const { mode, sigma = 0.4, high = 0.9, low = 0.7, minLength = 4 } = opts;
  const src = sampleInkField(image, detail * PX, { ...tone, background: 0 });
  const [w, h] = [src.cols, src.rows];
  const g = blur(Float64Array.from(src.ink, (v) => Math.sqrt(v)), w, h, sigma * PX);
  const at = (a: ArrayLike<number>, x: number, y: number): number => a[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;

  const [gx, gy, strength, nx, ny] = Array.from({ length: 5 }, () => new Float64Array(w * h)) as [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    gx[i] = (at(g, x + 1, y) - at(g, x - 1, y)) / 2;
    gy[i] = (at(g, x, y + 1) - at(g, x, y - 1)) / 2;
    if (mode === "edges") {
      strength[i] = Math.hypot(gx[i]!, gy[i]!);
      nx[i] = gx[i]! / (strength[i]! || 1);
      ny[i] = gy[i]! / (strength[i]! || 1);
    } else {
      // Ridges of ink: the most negative curvature and its direction.
      const xx = at(g, x + 1, y) + at(g, x - 1, y) - 2 * g[i]!;
      const yy = at(g, x, y + 1) + at(g, x, y - 1) - 2 * g[i]!;
      const xy = (at(g, x + 1, y + 1) + at(g, x - 1, y - 1) - at(g, x + 1, y - 1) - at(g, x - 1, y + 1)) / 4;
      const eig = (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy);
      strength[i] = Math.max(0, -eig);
      const angle = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
      nx[i] = Math.cos(angle);
      ny[i] = Math.sin(angle);
    }
  }

  // Keep local maxima across the line, then follow them down to the low threshold.
  const peaks: number[] = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const dx = Math.round(nx[i]! * 1.3);
    const dy = Math.round(ny[i]! * 1.3);
    if (strength[i]! > 1e-4 && strength[i]! >= at(strength, x + dx, y + dy) && strength[i]! > at(strength, x - dx, y - dy)) peaks.push(i);
  }
  const ranked = peaks.map((i) => strength[i]!).sort((a, b) => a - b);
  const q = (t: number): number => ranked[Math.floor(ranked.length * t)] ?? Infinity;
  const [hi, lo] = [q(high), q(low)];
  const weak = new Uint8Array(w * h);
  for (const i of peaks) if (strength[i]! >= lo) weak[i] = 1;
  const on = new Uint8Array(w * h);
  const stack = peaks.filter((i) => strength[i]! >= hi);
  for (const i of stack) on[i] = 1;
  while (stack.length > 0) {
    const i = stack.pop()!;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = i + dy * w + dx;
      if (weak[j] && !on[j]) { on[j] = 1; stack.push(j); }
    }
  }
  thin(on, w, h);
  const lines = trace(on, w, h)
    .map(({ path, closed }) => ({
      points: smooth(path.map((i) => ({ x: ((i % w) + 0.5) / PX, y: (Math.floor(i / w) + 0.5) / PX })), closed),
      closed,
      strength: path.reduce((s, i) => s + strength[i]!, 0) / path.length,
    }))
    .filter((l) => lengthOf(l.points) >= minLength)
    .sort((a, b) => b.strength * lengthOf(b.points) - a.strength * lengthOf(a.points));

  // Structure tensor: strong structure nearby decides the direction where there is none.
  const tensor = (s: number): [Float64Array, Float64Array, Float64Array] => [
    blur(gx.map((v) => v * v), w, h, s),
    blur(gx.map((v, i) => v * gy[i]!), w, h, s),
    blur(gy.map((v) => v * v), w, h, s),
  ];
  const [fine, coarse] = [tensor(PX * 0.8), tensor(PX * 4)];
  const floor = fine[0].reduce((s, v, i) => s + v + fine[2][i]!, 0) / (w * h);
  return {
    lines,
    angleAt(x, y) {
      const i = Math.min(h - 1, Math.max(0, Math.floor(y * PX))) * w + Math.min(w - 1, Math.max(0, Math.floor(x * PX)));
      const mix = (k: 0 | 1 | 2): number => fine[k][i]! + 0.3 * coarse[k][i]!;
      const [a, b, c] = [mix(0), mix(1), mix(2)];
      const spread = Math.hypot(a - c, 2 * b);
      return { angle: 0.5 * Math.atan2(2 * b, a - c) + Math.PI / 2, trust: spread / (a + c + 0.1 * floor) };
    },
  };
}

/** Zhang-Suen thinning to one-pixel lines. */
function thin(on: Uint8Array, w: number, h: number): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const phase of [0, 1]) {
      const clear: number[] = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!on[i]) continue;
        const p = [on[i - w]!, on[i - w + 1]!, on[i + 1]!, on[i + w + 1]!, on[i + w]!, on[i + w - 1]!, on[i - 1]!, on[i - w - 1]!];
        const n = p.reduce((s, v) => s + v, 0);
        const turns = p.filter((v, k) => !v && p[(k + 1) % 8]).length;
        const [a, b] = phase === 0 ? [p[0]! * p[2]! * p[4]!, p[2]! * p[4]! * p[6]!] : [p[0]! * p[2]! * p[6]!, p[0]! * p[4]! * p[6]!];
        if (n >= 2 && n <= 6 && turns === 1 && a === 0 && b === 0) clear.push(i);
      }
      for (const i of clear) on[i] = 0;
      changed ||= clear.length > 0;
    }
  }
}

function trace(on: Uint8Array, w: number, h: number): { path: number[]; closed: boolean }[] {
  const nbr = (i: number): number[] => [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1].map((d) => i + d).filter((j) => j >= 0 && j < w * h && on[j]);
  const used = new Uint8Array(w * h);
  const out: { path: number[]; closed: boolean }[] = [];
  // Follow the straightest unused way on, so that lines run through junctions.
  const follow = (path: number[]): void => {
    for (;;) {
      const i = path.at(-1)!;
      const back = path.at(-6) ?? path[0]!;
      const dir = { x: (i % w) - (back % w), y: Math.floor(i / w) - Math.floor(back / w) };
      const next = nbr(i).filter((j) => !used[j]);
      if (next.length === 0) return;
      const score = (j: number): number => ((j % w) - (i % w)) * dir.x + (Math.floor(j / w) - Math.floor(i / w)) * dir.y;
      const j = path.length === 1 ? next[0]! : next.reduce((a, b) => (score(b) > score(a) ? b : a));
      for (const k of next) if (k !== j && nbr(k).length <= 2 && nbr(j).includes(k)) used[k] = 1;
      used[j] = 1;
      path.push(j);
    }
  };
  const all = [...on.keys()].filter((i) => on[i]);
  for (const start of [...all.filter((i) => nbr(i).length === 1), ...all]) {
    if (used[start]) continue;
    used[start] = 1;
    const path = [start];
    follow(path);
    path.reverse();
    follow(path);
    if (path.length < 4) continue;
    const [a, b] = [path[0]!, path.at(-1)!];
    const closed = path.length > 12 && Math.hypot((a % w) - (b % w), Math.floor(a / w) - Math.floor(b / w)) < 3;
    out.push({ path, closed });
  }
  return out;
}

function smooth(points: Vec2[], closed: boolean): Vec2[] {
  let p = points;
  const n = p.length;
  for (let k = 0; k < 4; k++) {
    p = p.map((c, i) => {
      if (!closed && (i === 0 || i === n - 1)) return c;
      const [a, b] = [p[(i - 1 + n) % n]!, p[(i + 1) % n]!];
      return { x: (a.x + 2 * c.x + b.x) / 4, y: (a.y + 2 * c.y + b.y) / 4 };
    });
  }
  return p;
}

export function lengthOf(p: readonly Vec2[]): number {
  return p.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - p[i]!.x, q.y - p[i]!.y), 0);
}

/** Evenly spaced points along `line`, about `step` apart. */
export function resample(line: Polyline, step: number): Vec2[] {
  const p = line.closed ? [...line.points, line.points[0]!] : line.points;
  const total = lengthOf(p);
  const n = Math.max(line.closed ? 3 : 1, Math.round(total / step));
  const out: Vec2[] = [p[0]!];
  let [done, i] = [0, 0];
  for (let k = 1; k <= (line.closed ? n - 1 : n); k++) {
    const want = (total * k) / n;
    for (;;) {
      const d = Math.hypot(p[i + 1]!.x - p[i]!.x, p[i + 1]!.y - p[i]!.y);
      if (done + d >= want - 1e-9 || i === p.length - 2) {
        const t = d === 0 ? 0 : Math.min(1, (want - done) / d);
        out.push({ x: p[i]!.x + (p[i + 1]!.x - p[i]!.x) * t, y: p[i]!.y + (p[i + 1]!.y - p[i]!.y) * t });
        break;
      }
      done += d;
      i++;
    }
  }
  return out;
}

/** A polyline that keeps `gap` away from what is already placed, ending on it where it runs into it. */
export interface SpacedLine {
  readonly nodes: readonly number[];
  readonly closed: boolean;
}

/**
 * Place points along the lines, strongest first. A run stops where it comes within `gap` of an earlier one and joins
 * it there when close enough.
 */
export function spaceLines(lines: readonly Polyline[], step: number, gap: number, minNodes = 3): { points: Vec2[]; runs: SpacedLine[] } {
  const points: Vec2[] = [];
  const runs: SpacedLine[] = [];
  for (const line of lines) {
    const all = resample(line, step);
    const nearest = (p: Vec2): { i: number; d: number } =>
      points.reduce((best, q, i) => { const d = Math.hypot(p.x - q.x, p.y - q.y); return d < best.d ? { i, d } : best; }, { i: -1, d: Infinity });
    const near = all.map(nearest);
    const free = near.map((n) => n.d >= gap);
    const placed: { nodes: number[]; closed: boolean }[] = [];
    if (free.every(Boolean)) {
      const tooTight = all.length < minNodes;
      if (!tooTight) placed.push({ nodes: all.map((p) => points.push(p) - 1), closed: line.closed });
    } else {
      for (let a = 0; a < all.length; a++) {
        if (!free[a]) continue;
        let b = a;
        while (b + 1 < all.length && free[b + 1]) b++;
        if (b - a + 1 >= minNodes) {
          const nodes: number[] = [];
          if (a > 0 && near[a]!.d < 1.6 * step) nodes.push(near[a]!.i);
          for (let k = a; k <= b; k++) nodes.push(points.push(all[k]!) - 1);
          if (b + 1 < all.length && near[b]!.d < 1.6 * step && near[b]!.i !== nodes[0]) nodes.push(near[b]!.i);
          placed.push({ nodes, closed: false });
        }
        a = b;
      }
    }
    runs.push(...placed);
  }
  return { points, runs };
}
