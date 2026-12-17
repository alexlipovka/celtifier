/** Flat zones of an image (light, shadow, colour areas) and the outlines between them. */
import type { HalfEdgeMesh, ImageRaster, Vec2 } from "../../src/core/index.ts";
import { sampleInkField } from "../../src/core/generators/imageField.ts";
import type { ImageToneOptions } from "../../src/core/generators/imageField.ts";
import { blur, toCell } from "./lib.ts";
import type { Field } from "./lib.ts";
import type { Linework, Polyline } from "./lines.ts";

/** Working pixels per cell. */
export const PX = 6;

export type ZoneMethod =
  /** Global tone steps placed by multi-level Otsu. */
  | "tone"
  /** Darker, like, or lighter than the surroundings. */
  | "local"
  /** Tone steps split again by local shadow. */
  | "tone+local"
  /** Clusters of similar colour. */
  | "colour";

/** A change made by hand to the zone at a point, in cells, so that it outlives changes to the other settings. */
export type ZoneEdit =
  | { readonly kind: "show" | "hide"; readonly x: number; readonly y: number }
  /** Joins the zone at the point to the touching one at `toX`, `toY`. */
  | { readonly kind: "merge"; readonly x: number; readonly y: number; readonly toX: number; readonly toY: number };

export interface ZoneOptions {
  /** Applied in order. */
  readonly edits?: readonly ZoneEdit[];
  readonly method: ZoneMethod;
  readonly levels?: number;
  /** Smallest zone kept, in cells; smaller ones join the neighbour they share most outline with. */
  readonly minArea?: number;
  /** Shifts tones across the steps found in the untouched picture: lighter is above 0. -1 to 1. */
  readonly brightness?: number;
  /** Above 1 pushes tones apart, so middle steps shrink; below 1 does the opposite. */
  readonly contrast?: number;
}

export interface Zones {
  readonly labels: Int32Array;
  readonly width: number;
  readonly height: number;
  /** By zone: mean ink and area in cells. Every zone is one connected piece. */
  readonly ink: readonly number[];
  readonly area: readonly number[];
  readonly outlines: readonly Polyline[];
  /** Zones shown (`true`) or hidden by hand. */
  readonly forced: ReadonlyMap<number, boolean>;
  /** By zone: the zones it touches, and its point furthest from its outline, in cells. */
  readonly touching: readonly ReadonlySet<number>[];
  readonly deepest: readonly Vec2[];
  /** Zone at a point in cells, -1 outside. */
  zoneAt(x: number, y: number): number;
}

export async function findZones(path: string, image: ImageRaster, detail: number, tone: ImageToneOptions, opts: ZoneOptions): Promise<Zones> {
  const { method, levels = 4, minArea = 5, brightness = 0, contrast = 1 } = opts;
  const src = sampleInkField(image, detail * PX, { ...adjustTone(tone, brightness, contrast), background: 0 });
  const [w, h] = [src.cols, src.rows];
  const lab = await flatLab(path, w, h);
  const L = lab[0]!;
  let labels: Int32Array;
  // In an inverted picture light paper comes from dark tones.
  const shift = 60 * (tone.invert ? -brightness : brightness);
  const middle = L.reduce((s, v) => s + v, 0) / L.length;
  const adjusted = brightness === 0 && contrast === 1 ? L : L.map((v) => (v - middle) * contrast + middle + shift);
  if (method === "colour") {
    labels = nearestCentre(adjusted, lab[1]!, lab[2]!, findCentres(lab, levels));
  } else {
    const steps = method === "local" ? [] : otsu(L, method === "tone" ? levels : levels - 1);
    const near = method === "tone" ? L : blur(L, w, h, PX * 4);
    labels = Int32Array.from(adjusted, (v, i) => {
      const step = steps.filter((t) => v > t).length;
      if (method === "tone") return step;
      const d = L[i]! - near[i]!;
      return step * 3 + (d < -5 ? 0 : d > 5 ? 2 : 1);
    });
  }
  labels = majority(majority(labels, w, h, 3), w, h, 3);
  labels = mergeSmall(labels, w, h, minArea * PX * PX);
  const edited = applyEdits(labels, w, h, opts.edits ?? []);
  labels = edited.labels;

  const count = labels.reduce((m, z) => Math.max(m, z), 0) + 1;
  const [sum, n] = [new Float64Array(count), new Float64Array(count)];
  labels.forEach((z, i) => ((sum[z]! += src.ink[i]!), n[z]!++));
  const ink = [...sum].map((s, z) => s / n[z]!);
  return {
    labels, width: w, height: h, ink, area: [...n].map((a) => a / (PX * PX)),
    outlines: traceOutlines(labels, w, h, ink),
    forced: edited.forced, touching: findTouching(labels, w), deepest: findDeepest(labels, w, h, count),
    zoneAt: (x, y) => {
      const [px, py] = [Math.floor(x * PX), Math.floor(y * PX)];
      return px < 0 || py < 0 || px >= w || py >= h ? -1 : labels[py * w + px]!;
    },
  };
}

/** `tone` with a further brightness and contrast change on top. */
export function adjustTone(tone: ImageToneOptions, brightness: number, contrast: number): ImageToneOptions {
  return { ...tone, contrast: (tone.contrast ?? 1) * contrast, brightness: (tone.brightness ?? 0) * contrast + brightness };
}

const flatLabs = new Map<string, Promise<Float64Array[]>>();

/** Evened-out colours of a picture, kept because every zone setting starts from them. */
function flatLab(path: string, w: number, h: number): Promise<Float64Array[]> {
  const key = `${path},${w},${h}`;
  let lab = flatLabs.get(key);
  if (!lab) {
    lab = loadLab(path, w, h).then((l) => (flatten(l, w, h), l));
    flatLabs.set(key, lab);
  }
  return lab;
}

async function loadLab(path: string, w: number, h: number): Promise<Float64Array[]> {
  const rgb = new Uint8Array(await Bun.$`magick ${path} -background white -alpha remove -resize ${w}x${h}! -colorspace sRGB -type TrueColor -depth 8 rgb:-`.arrayBuffer());
  const out = [0, 1, 2].map(() => new Float64Array(w * h));
  const lin = (b: number): number => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [lin(rgb[3 * i]!), lin(rgb[3 * i + 1]!), lin(rgb[3 * i + 2]!)];
    const [x, y, z] = [f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), f(0.2126 * r + 0.7152 * g + 0.0722 * b), f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)];
    out[0]![i] = 116 * y - 16;
    out[1]![i] = 500 * (x - y);
    out[2]![i] = 200 * (y - z);
  }
  return out;
}

/** Bilateral filter, a few times: evens out texture but leaves edges where they are. */
function flatten(lab: Float64Array[], w: number, h: number, rounds = 4, radius = 4, range = 9): void {
  const side = 2 * radius + 1;
  const nearness = Float64Array.from({ length: side * side }, (_, i) => Math.exp(-(((i % side) - radius) ** 2 + (Math.floor(i / side) - radius) ** 2) / (radius * radius)));
  // Looking likeness up by squared colour distance is far quicker than working it out; past the end it is next to nothing.
  const PER_UNIT = 64;
  const likeness = Float64Array.from({ length: 40 * range * range * PER_UNIT }, (_, i) => Math.exp(-(i + 0.5) / PER_UNIT / (2 * range * range)));
  const [outL, outA, outB] = lab as [Float64Array, Float64Array, Float64Array];
  for (let round = 0; round < rounds; round++) {
    const L = outL.slice();
    const A = outA.slice();
    const B = outB.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let t = 0;
      let l = 0;
      let a = 0;
      let b = 0;
      for (let v = Math.max(0, y - radius); v <= Math.min(h - 1, y + radius); v++) for (let u = Math.max(0, x - radius); u <= Math.min(w - 1, x + radius); u++) {
        const j = v * w + u;
        const dl = L[j]! - L[i]!;
        const da = A[j]! - A[i]!;
        const db = B[j]! - B[i]!;
        const k = ((dl * dl + da * da + db * db) * PER_UNIT) | 0;
        if (k >= likeness.length) continue;
        const m = likeness[k]! * nearness[(v - y + radius) * side + u - x + radius]!;
        t += m;
        l += m * L[j]!;
        a += m * A[j]!;
        b += m * B[j]!;
      }
      outL[i] = l / t;
      outA[i] = a / t;
      outB[i] = b / t;
    }
  }
}

/** Thresholds that split lightness into `levels` classes with the least spread inside each. */
function otsu(L: Float64Array, levels: number): number[] {
  const BINS = 100;
  const [p, m] = [new Float64Array(BINS + 1), new Float64Array(BINS + 1)];
  L.forEach((v) => { const b = Math.min(BINS - 1, Math.max(0, Math.floor(v))); p[b + 1]!++; m[b + 1]! += b + 0.5; });
  for (let i = 1; i <= BINS; i++) (p[i]! += p[i - 1]!, m[i]! += m[i - 1]!);
  const gain = (a: number, b: number): number => { const n = p[b]! - p[a]!; return n === 0 ? 0 : (m[b]! - m[a]!) ** 2 / n; };
  let best = Array.from({ length: BINS + 1 }, (_, b) => gain(0, b));
  const cuts: number[][] = [];
  for (let k = 1; k < levels; k++) {
    const cut: number[] = [];
    best = best.map((_, b) => {
      let top = -1;
      for (let a = 0; a <= b; a++) if (best[a]! + gain(a, b) > top) (top = best[a]! + gain(a, b), (cut[b] = a));
      return top;
    });
    cuts.push(cut);
  }
  const out: number[] = [];
  let b = BINS;
  for (const cut of cuts.reverse()) out.unshift((b = cut[b]!));
  return out;
}

const centresOf = new WeakMap<readonly Float64Array[], Map<number, number[][]>>();

/** Colours of `k` groups in `lab`, by k-means from colours far apart. Kept, as lightness changes do not affect them. */
function findCentres(lab: readonly Float64Array[], k: number): number[][] {
  const known = centresOf.get(lab) ?? new Map<number, number[][]>();
  centresOf.set(lab, known);
  const found = known.get(k);
  if (found) return found;
  const [L, A, B] = lab as [Float64Array, Float64Array, Float64Array];
  const n = L.length;
  const centres = [lab.map((c) => c.reduce((s, v) => s + v, 0) / n)];
  while (centres.length < k) {
    let far = 0;
    let farD = -1;
    for (let i = 0; i < n; i += 7) {
      const d = Math.min(...centres.map((c) => (L[i]! - c[0]!) ** 2 + (A[i]! - c[1]!) ** 2 + (B[i]! - c[2]!) ** 2));
      if (d > farD) (far = i, (farD = d));
    }
    centres.push(lab.map((c) => c[far]!));
  }
  for (let round = 0; round < 25; round++) {
    const own = nearestCentre(L, A, B, centres);
    const sums = centres.map(() => new Float64Array(4));
    for (let i = 0; i < n; i++) {
      const s = sums[own[i]!]!;
      s[0]! += L[i]!;
      s[1]! += A[i]!;
      s[2]! += B[i]!;
      s[3]!++;
    }
    sums.forEach((s, z) => { if (s[3]! > 0) centres[z] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]; });
  }
  known.set(k, centres);
  return centres;
}

function nearestCentre(L: Float64Array, A: Float64Array, B: Float64Array, centres: readonly (readonly number[])[]): Int32Array {
  const flat = Float64Array.from(centres.flat());
  const out = new Int32Array(L.length);
  for (let i = 0; i < out.length; i++) {
    let best = 0;
    let bestD = Infinity;
    for (let z = 0; z < centres.length; z++) {
      const d = (L[i]! - flat[3 * z]!) ** 2 + (A[i]! - flat[3 * z + 1]!) ** 2 + (B[i]! - flat[3 * z + 2]!) ** 2;
      if (d < bestD) (best = z, (bestD = d));
    }
    out[i] = best;
  }
  return out;
}

/** Most common label around each pixel, which rounds off ragged outlines. */
function majority(labels: Int32Array, w: number, h: number, r: number): Int32Array {
  const votes = new Int32Array(labels.reduce((m, z) => Math.max(m, z), 0) + 1);
  const out = new Int32Array(labels.length);
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - r);
    const bottom = Math.min(h - 1, y + r);
    votes.fill(0);
    const count = (x: number, by: number): void => {
      if (x >= 0 && x < w) for (let v = top; v <= bottom; v++) votes[labels[v * w + x]!]! += by;
    };
    for (let x = 0; x < r; x++) count(x, 1);
    for (let x = 0; x < w; x++) {
      count(x + r, 1);
      count(x - r - 1, -1);
      let best = labels[y * w + x]!;
      for (let z = 0; z < votes.length; z++) if (votes[z]! > votes[best]!) best = z;
      out[y * w + x] = best;
    }
  }
  return out;
}

/** Split labels into connected pieces, then absorb the small ones, smallest first. */
function mergeSmall(labels: Int32Array, w: number, h: number, minArea: number): Int32Array {
  const piece = new Int32Array(w * h).fill(-1);
  const size: number[] = [];
  for (let s = 0; s < piece.length; s++) {
    if (piece[s] !== -1) continue;
    const id = size.push(0) - 1;
    const stack = [s];
    piece[s] = id;
    while (stack.length > 0) {
      const i = stack.pop()!;
      size[id]!++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < piece.length && piece[j] === -1 && labels[j] === labels[i]) { piece[j] = id; stack.push(j); }
      }
    }
  }
  const borders: Map<number, number>[] = size.map(() => new Map());
  const touch = (a: number, b: number): void => { if (a !== b) (borders[a]!.set(b, (borders[a]!.get(b) ?? 0) + 1), borders[b]!.set(a, (borders[b]!.get(a) ?? 0) + 1)); };
  for (let i = 0; i < piece.length; i++) {
    if (i % w < w - 1) touch(piece[i]!, piece[i + 1]!);
    if (i + w < piece.length) touch(piece[i]!, piece[i + w]!);
  }
  const into = size.map((_, i) => i);
  for (;;) {
    let small = -1;
    size.forEach((s, i) => { if (into[i] === i && s < minArea && borders[i]!.size > 0 && (small < 0 || s < size[small]!)) small = i; });
    if (small < 0) break;
    const target = [...borders[small]!].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    into[small] = target;
    size[target]! += size[small]!;
    for (const [n, len] of borders[small]!) {
      borders[n]!.delete(small);
      if (n === target) continue;
      borders[n]!.set(target, (borders[n]!.get(target) ?? 0) + len);
      borders[target]!.set(n, (borders[target]!.get(n) ?? 0) + len);
    }
  }
  const root = (i: number): number => (into[i] === i ? i : root(into[i]!));
  const names = new Map<number, number>();
  return piece.map((p) => { const r = root(p); if (!names.has(r)) names.set(r, names.size); return names.get(r)!; });
}

function findTouching(labels: Int32Array, w: number): Set<number>[] {
  const out: Set<number>[] = [];
  const touch = (a: number, b: number): void => { if (a !== b) ((out[a] ??= new Set()).add(b), (out[b] ??= new Set()).add(a)); };
  labels.forEach((z, i) => {
    out[z] ??= new Set();
    if (i % w < w - 1) touch(z, labels[i + 1]!);
    if (i + w < labels.length) touch(z, labels[i + w]!);
  });
  return out;
}

/** Distance to the outline by two sweeps, one down and one up. */
function findDeepest(labels: Int32Array, w: number, h: number, count: number): Vec2[] {
  const d = new Float64Array(labels.length);
  const best = new Float64Array(count).fill(-1);
  const at = new Int32Array(count);
  const step = (i: number, x: number, y: number, dx: number, dy: number): void => {
    const [u, v] = [x + dx, y + dy];
    const outside = u < 0 || v < 0 || u >= w || v >= h || labels[v * w + u] !== labels[i];
    d[i] = Math.min(d[i]!, (outside ? 0 : d[v * w + u]!) + Math.hypot(dx, dy));
  };
  for (let i = 0; i < d.length; i++) { d[i] = Infinity; const [x, y] = [i % w, Math.floor(i / w)]; step(i, x, y, -1, 0); step(i, x, y, 0, -1); step(i, x, y, -1, -1); step(i, x, y, 1, -1); }
  for (let i = d.length - 1; i >= 0; i--) {
    const [x, y] = [i % w, Math.floor(i / w)];
    step(i, x, y, 1, 0); step(i, x, y, 0, 1); step(i, x, y, 1, 1); step(i, x, y, -1, 1);
    if (d[i]! > best[labels[i]!]!) (best[labels[i]!] = d[i]!, at[labels[i]!] = i);
  }
  return [...at].map((i) => ({ x: ((i % w) + 0.5) / PX, y: (Math.floor(i / w) + 0.5) / PX }));
}

function applyEdits(labels: Int32Array, w: number, h: number, edits: readonly ZoneEdit[]): { labels: Int32Array; forced: Map<number, boolean> } {
  if (edits.length === 0) return { labels, forced: new Map() };
  const touching = findTouching(labels, w);
  const into = touching.map((_, z) => z);
  const root = (z: number): number => (into[z] === z ? z : root(into[z]!));
  const at = (x: number, y: number): number | undefined => {
    const [px, py] = [Math.floor(x * PX), Math.floor(y * PX)];
    return px < 0 || py < 0 || px >= w || py >= h ? undefined : root(labels[py * w + px]!);
  };
  const forced = new Map<number, boolean>();
  for (const e of edits) {
    const zone = at(e.x, e.y);
    if (zone === undefined) continue;
    if (e.kind !== "merge") {
      forced.set(zone, e.kind === "show");
      continue;
    }
    const target = at(e.toX, e.toY);
    if (target === undefined || target === zone || ![...touching[zone]!].some((z) => root(z) === target)) continue;
    into[zone] = target;
    for (const z of touching[zone]!) touching[target]!.add(z);
    forced.delete(zone);
  }
  const names = new Map<number, number>();
  const out = labels.map((z) => { const r = root(z); if (!names.has(r)) names.set(r, names.size); return names.get(r)!; });
  return { labels: out, forced: new Map([...forced].map(([z, shown]) => [names.get(z)!, shown])) };
}

/** Outlines along pixel sides, split where three zones meet, then smoothed. */
function traceOutlines(labels: Int32Array, w: number, h: number, ink: readonly number[]): Polyline[] {
  const W = w + 1;
  const near = new Map<number, number[]>();
  const step = new Map<string, number>();
  const join = (a: number, b: number, p: number, q: number): void => {
    for (const [u, v] of [[a, b], [b, a]] as const) near.set(u, [...(near.get(u) ?? []), v]);
    step.set(a < b ? `${a},${b}` : `${b},${a}`, Math.abs(ink[p]! - ink[q]!));
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const z = labels[y * w + x]!;
    if (x + 1 < w && labels[y * w + x + 1] !== z) join(y * W + x + 1, (y + 1) * W + x + 1, z, labels[y * w + x + 1]!);
    if (y + 1 < h && labels[(y + 1) * w + x] !== z) join((y + 1) * W + x, (y + 1) * W + x + 1, z, labels[(y + 1) * w + x]!);
  }
  const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
  const used = new Set<string>();
  const lines: Polyline[] = [];
  const walk = (start: number, first: number): void => {
    const path = [start, first];
    used.add(key(start, first));
    let contrast = step.get(key(start, first))!;
    while (near.get(path.at(-1)!)!.length === 2 && path.at(-1) !== start) {
      const at = path.at(-1)!;
      const next = near.get(at)!.find((n) => !used.has(key(at, n)));
      if (next === undefined) break;
      used.add(key(at, next));
      contrast += step.get(key(at, next))!;
      path.push(next);
    }
    const closed = path.at(-1) === start;
    let p: Vec2[] = (closed ? path.slice(0, -1) : path).map((i) => ({ x: (i % W) / PX, y: Math.floor(i / W) / PX }));
    for (let k = 0; k < 14; k++) p = p.map((c, i) => {
      if (!closed && (i === 0 || i === p.length - 1)) return c;
      const [a, b] = [p[(i - 1 + p.length) % p.length]!, p[(i + 1) % p.length]!];
      return { x: (a.x + 2 * c.x + b.x) / 4, y: (a.y + 2 * c.y + b.y) / 4 };
    });
    lines.push({ points: p, closed, strength: contrast / (path.length - 1) });
  };
  const ends = [...near.keys()].filter((i) => near.get(i)!.length !== 2);
  for (const s of [...ends, ...near.keys()]) for (const n of near.get(s)!) if (!used.has(key(s, n))) walk(s, n);
  return lines.sort((a, b) => b.points.length * (0.05 + b.strength) - a.points.length * (0.05 + a.strength));
}

/** Direction field that runs along the nearest outlines, so a weave bends with its zone. */
export function outlineField(lines: readonly Polyline[], cols: number, rows: number): Linework {
  const marks = lines.flatMap(({ points }) => points.flatMap((p, i) => {
    const q = points[Math.min(points.length - 1, i + 3)]!;
    const r = points[Math.max(0, i - 3)]!;
    return i % 4 === 0 && (q.x !== r.x || q.y !== r.y) ? [{ ...p, a: 4 * Math.atan2(q.y - r.y, q.x - r.x) }] : [];
  }));
  const RES = 2;
  const angles = Float64Array.from({ length: cols * RES * rows * RES }, (_, i) => {
    const [x, y] = [((i % (cols * RES)) + 0.5) / RES, (Math.floor(i / (cols * RES)) + 0.5) / RES];
    let [c, s] = [0, 0];
    for (const m of marks) {
      const d = 1 / ((m.x - x) ** 2 + (m.y - y) ** 2 + 0.3) ** 1.5;
      c += d * Math.cos(m.a);
      s += d * Math.sin(m.a);
    }
    return Math.atan2(s, c) / 4;
  });
  return {
    lines,
    angleAt: (x, y) => ({ angle: angles[Math.min(rows * RES - 1, Math.floor(y * RES)) * cols * RES + Math.min(cols * RES - 1, Math.floor(x * RES))]!, trust: 1 }),
  };
}

/**
 * Wall every edge between two zones, so each is a knot of its own, and give each zone one ribbon width for its ink.
 * Returns the base ribbon width.
 */
export function weaveZones(mesh: HalfEdgeMesh, zones: Zones, field: Field, inkOf: (zone: number) => number, walls = true): number {
  const info = new Map(mesh.getFaces().map((face) => {
    const v = mesh.getFaceVertices(face.id);
    const c = toCell(field, mesh.getFaceCentroid(face.id));
    let [area, chords] = [0, 0];
    v.forEach((p, i) => {
      const [q, r] = [v[(i + 1) % v.length]!, v[(i + 2) % v.length]!];
      area += (p.x * q.y - p.y * q.x) / 2;
      chords += Math.hypot(r.x - p.x, r.y - p.y) / 2;
    });
    const size = Math.sqrt(Math.abs(area));
    return [face.id, { zone: zones.zoneAt(c.x, c.y), size, width: (ink: number) => Math.min(0.42 * size, Math.max(0.06 * size, (2 * (1 - Math.sqrt(1 - Math.min(0.97, ink)))) / (chords / Math.abs(area)))) }] as const;
  }));
  const widths = mesh.getEdges().map((edge) => {
    const he = mesh.getHalfEdge(edge.halfEdge)!;
    const sides = [he.face, mesh.getHalfEdge(he.twin)!.face].map((f) => (f === null ? undefined : info.get(f)!));
    const wide = sides.map((s) => s && s.width(inkOf(s.zone)));
    const [l, r] = [wide[0] ?? wide[1]!, wide[1] ?? wide[0]!];
    const split = walls && sides[0] && sides[1] && sides[0].zone !== sides[1].zone;
    if (split) mesh.setEdgeState(edge.id, "wall");
    else if (edge.state === "wall") mesh.setEdgeState(edge.id, "cross");
    return { id: edge.id, l: split ? l : (l + r) / 2, r: split ? r : (l + r) / 2 };
  });
  const all = widths.flatMap((e) => [e.l, e.r]).sort((a, b) => a - b);
  const base = Math.sqrt(all[Math.floor(all.length * 0.01)]! * all[Math.floor(all.length * 0.99)]!);
  const scale = (v: number): number => Math.min(3, Math.max(0.25, v / base));
  for (const { id, l, r } of widths) mesh.setEdgeWidthScales(id, [scale(l), scale(l), scale(r), scale(r)]);
  return base;
}

