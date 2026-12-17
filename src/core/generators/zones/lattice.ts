/**
 * A lattice that follows the outline of a zone and blends smoothly in between. After Jakob et al., "Instant
 * Field-Aligned Meshes" (2015), in the plane: first a field of directions, then one of lattice positions.
 */
import type { Vec2 } from "../../math/index.ts";

/** Solvers stop when nothing changes by more than this in a round. */
const SETTLED = 3e-4;

/** Weighted neighbours of every sample: those of `i` are entries `start[i]` up to `start[i + 1]`. */
export interface Links {
  readonly start: Int32Array;
  readonly to: Int32Array;
  readonly weight: Float64Array;
}

export function packLinks(neighbours: readonly ReadonlyMap<number, number>[]): Links {
  const count = neighbours.reduce((sum, of) => sum + of.size, 0);
  const start = new Int32Array(neighbours.length + 1);
  const to = new Int32Array(count);
  const weight = new Float64Array(count);
  let k = 0;
  neighbours.forEach((of, i) => {
    for (const [j, w] of of) {
      to[k] = j;
      weight[k] = w;
      k++;
    }
    start[i + 1] = k;
  });
  return { start, to, weight };
}

/** Samples of a zone, each with a lattice that passes through `px`, `py`. */
export interface Samples {
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** Cosine and sine of four times the direction, as a lattice looks the same after a quarter turn. */
  readonly c: Float64Array;
  readonly s: Float64Array;
  readonly size: Float64Array;
  /** On the outline, the lattice axis that runs along it, 1 or 2; 0 for samples inside. */
  readonly edge: Uint8Array;
  readonly links: Links;
  readonly px: Float64Array;
  readonly py: Float64Array;
}

interface Level {
  readonly samples: Samples;
  /** Where each sample goes on the next, coarser level. */
  readonly up: Int32Array | null;
}

/** Join samples with the neighbour they are tied to most. */
function coarsen(from: Samples): { readonly samples: Samples; readonly up: Int32Array } {
  const n = from.x.length;
  const { start, to, weight } = from.links;
  const up = new Int32Array(n).fill(-1);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (up[i] !== -1) {
      continue;
    }
    let partner = -1;
    let most = 0;
    for (let k = start[i]!; k < start[i + 1]!; k++) {
      const j = to[k]!;
      if (up[j] === -1 && j !== i && weight[k]! > most) {
        partner = j;
        most = weight[k]!;
      }
    }
    up[i] = m;
    if (partner >= 0) {
      up[partner] = m;
    }
    m++;
  }

  const create = (): Float64Array => new Float64Array(m);
  const [x, y, c, s, size, count] = [create(), create(), create(), create(), create(), create()];
  const edge = new Uint8Array(m);
  for (let i = 0; i < n; i++) {
    const u = up[i]!;
    // The first sample on the outline speaks for the pair, so the outline keeps its say on every level.
    if (edge[u]) {
      continue;
    }
    if (from.edge[i]) {
      edge[u] = from.edge[i]!;
      x[u] = y[u] = c[u] = s[u] = size[u] = count[u] = 0;
    }
    x[u]! += from.x[i]!;
    y[u]! += from.y[i]!;
    c[u]! += from.c[i]!;
    s[u]! += from.s[i]!;
    size[u]! += from.size[i]!;
    count[u]!++;
  }
  for (let u = 0; u < m; u++) {
    x[u]! /= count[u]!;
    y[u]! /= count[u]!;
    size[u]! /= count[u]!;
  }
  const neighbours: Map<number, number>[] = Array.from({ length: m }, () => new Map());
  for (let i = 0; i < n; i++) {
    for (let k = start[i]!; k < start[i + 1]!; k++) {
      const a = up[i]!;
      const b = up[to[k]!]!;
      if (a !== b) {
        neighbours[a]!.set(b, (neighbours[a]!.get(b) ?? 0) + weight[k]!);
      }
    }
  }
  return { samples: { x, y, c, s, size, edge, links: packLinks(neighbours), px: x.slice(), py: y.slice() }, up };
}

/** Average directions with the ones around, away from the outline. */
export function evenOutDirections({ c, s, edge, links: { start, to } }: Samples, rounds: number): void {
  for (let round = 0; round < rounds; round++) {
    let most = 0;
    for (let i = 0; i < edge.length; i++) {
      const from = start[i]!;
      const end = start[i + 1]!;
      if (edge[i] !== 0 || from === end) {
        continue;
      }
      let sumC = 0;
      let sumS = 0;
      for (let k = from; k < end; k++) {
        sumC += c[to[k]!]!;
        sumS += s[to[k]!]!;
      }
      const nextC = sumC / (end - from);
      const nextS = sumS / (end - from);
      most = Math.max(most, Math.abs(nextC - c[i]!), Math.abs(nextS - s[i]!));
      c[i] = nextC;
      s[i] = nextS;
    }
    if (most < SETTLED) {
      break;
    }
  }
}

/** Furthest that sizes may drift from the ones wished for, as a logarithm. */
const MOST_DRIFT = Math.log(1.6);
const FIT_ROUNDS = 400;

/**
 * Cell sizes that suit the way the weave turns: rows that fan out must grow wider, or extra rows start in between. Such
 * sizes rise across the turn as fast as the direction changes along it, as in a conformal map. `drift` is the distance
 * over which sizes come back to the ones wished for.
 */
export function fitSizes({ x, y, c, s, links: { start, to } }: Samples, wished: Float64Array, drift: number): Float64Array {
  if (drift === 0) {
    return wished;
  }
  const n = x.length;
  const slopeX = new Float64Array(n);
  const slopeY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let [xx, xy, yy, xt, yt] = [1e-9, 0, 1e-9, 0, 0];
    for (let k = start[i]!; k < start[i + 1]!; k++) {
      const j = to[k]!;
      const dx = x[j]! - x[i]!;
      const dy = y[j]! - y[i]!;
      const turn = Math.atan2(s[j]! * c[i]! - c[j]! * s[i]!, c[j]! * c[i]! + s[j]! * s[i]!) / 4;
      xx += dx * dx;
      xy += dx * dy;
      yy += dy * dy;
      xt += dx * turn;
      yt += dy * turn;
    }
    const det = xx * yy - xy * xy || 1e-9;
    slopeX[i] = (xt * yy - yt * xy) / det;
    slopeY[i] = (yt * xx - xt * xy) / det;
  }

  const goal = wished.map((w) => Math.log(w));
  const now = goal.slice();
  let spacing = 0;
  /** By link: how much larger, as a logarithm, the size should be at this end than at the other. */
  const rise = new Float64Array(to.length);
  for (let i = 0; i < n; i++) {
    for (let k = start[i]!; k < start[i + 1]!; k++) {
      const j = to[k]!;
      const dx = x[i]! - x[j]!;
      const dy = y[i]! - y[j]!;
      spacing += Math.hypot(dx, dy) / to.length;
      rise[k] = ((slopeY[i]! + slopeY[j]!) * dx - (slopeX[i]! + slopeX[j]!) * dy) / 2;
    }
  }
  const hold = 6 * (spacing / drift) ** 2;
  for (let round = 0; round < FIT_ROUNDS; round++) {
    let most = 0;
    for (let i = 0; i < n; i++) {
      let sum = hold * goal[i]!;
      for (let k = start[i]!; k < start[i + 1]!; k++) {
        sum += now[to[k]!]! + rise[k]!;
      }
      const step = 1.7 * (sum / (hold + start[i + 1]! - start[i]!) - now[i]!);
      now[i]! += step;
      most = Math.max(most, Math.abs(step));
    }
    if (most < SETTLED) {
      break;
    }
  }
  return now.map((v, i) => wished[i]! * Math.exp(Math.min(MOST_DRIFT, Math.max(-MOST_DRIFT, v - goal[i]!))));
}

const FEWEST_SAMPLES = 24;
const MOST_LEVELS = 14;

/** Shift the lattices of all samples until neighbours agree, on ever finer levels. */
export function settleLattice(samples: Samples): void {
  const levels: Level[] = [];
  let current = samples;
  while (current.x.length > FEWEST_SAMPLES && levels.length < MOST_LEVELS - 1) {
    const next = coarsen(current);
    if (next.samples.x.length === current.x.length) {
      break;
    }
    levels.push({ samples: current, up: next.up });
    current = next.samples;
  }
  levels.push({ samples: current, up: null });

  for (let k = levels.length - 1; k >= 0; k--) {
    const { samples: level, up } = levels[k]!;
    if (up) {
      const { px, py } = levels[k + 1]!.samples;
      for (let i = 0; i < level.x.length; i++) {
        level.px[i] = px[up[i]!]!;
        level.py[i] = py[up[i]!]!;
      }
    }
    settlePositions(level, k === 0 ? 16 : 30);
  }
}

/** Move every lattice to agree with its neighbours', as each sees the other's nearest lattice point. */
function settlePositions({ x: ownX, y: ownY, c, s, size: sizes, edge, links, px, py }: Samples, sweeps: number): void {
  const n = ownX.length;
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const angle = Math.atan2(s[i]!, c[i]!) / 4;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  const { start, to, weight } = links;
  for (let sweep = 0; sweep < sweeps; sweep++) {
    for (let i = 0; i < n; i++) {
      let x = px[i]!;
      let y = py[i]!;
      let total = 0;
      for (let k = start[i]!; k < start[i + 1]!; k++) {
        const j = to[k]!;
        const w = weight[k]!;
        const cosJ = cos[j]!;
        const sinJ = sin[j]!;
        const sizeJ = sizes[j]!;
        const dx = x - px[j]!;
        const dy = y - py[j]!;
        const u = Math.round((dx * cosJ + dy * sinJ) / sizeJ) * sizeJ;
        const v = Math.round((-dx * sinJ + dy * cosJ) / sizeJ) * sizeJ;
        x = (x * total + (px[j]! + u * cosJ - v * sinJ) * w) / (total + w);
        y = (y * total + (py[j]! + u * sinJ + v * cosJ) * w) / (total + w);
        total += w;
      }
      const cosI = cos[i]!;
      const sinI = sin[i]!;
      const size = sizes[i]!;
      let a = (x - ownX[i]!) * cosI + (y - ownY[i]!) * sinI;
      let b = -(x - ownX[i]!) * sinI + (y - ownY[i]!) * cosI;
      a -= Math.round(a / size) * size;
      b -= Math.round(b / size) * size;
      // A lattice line must run along the outline, so the offset across it is zero there.
      if (edge[i] === 1) {
        b = 0;
      } else if (edge[i] === 2) {
        a = 0;
      }
      px[i] = ownX[i]! + a * cosI - b * sinI;
      py[i] = ownY[i]! + a * sinI + b * cosI;
    }
  }
}

/** Points in square buckets, for finding the ones nearby. */
export class Buckets {
  private readonly map = new Map<number, number[]>();

  constructor(private readonly side: number) {}

  add(p: Vec2, index: number): void {
    const key = this.key(p.x, p.y);
    const bucket = this.map.get(key);
    if (bucket) {
      bucket.push(index);
    } else {
      this.map.set(key, [index]);
    }
  }

  /** Every point closer than the side of a bucket, and some further away. */
  near(p: Vec2): number[] {
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.map.get(this.key(p.x + dx * this.side, p.y + dy * this.side));
        if (bucket) {
          for (const i of bucket) {
            out.push(i);
          }
        }
      }
    }
    return out;
  }

  private key(x: number, y: number): number {
    return (Math.floor(x / this.side) + 5000) * 20000 + Math.floor(y / this.side) + 5000;
  }
}
