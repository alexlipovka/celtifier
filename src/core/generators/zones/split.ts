import type { ZonePicture } from "./picture.ts";

const BINS = 100;

/** Thresholds that split the lightness of opaque pixels into `steps` classes with the least spread inside each (Otsu). */
export function findToneSteps({ lab: [lightness], opaque }: ZonePicture, steps: number): number[] {
  const count = new Float64Array(BINS + 1);
  const total = new Float64Array(BINS + 1);
  lightness.forEach((v, i) => {
    if (opaque[i]) {
      const bin = Math.min(BINS - 1, Math.max(0, Math.floor(v)));
      count[bin + 1]!++;
      total[bin + 1]! += bin + 0.5;
    }
  });
  for (let i = 1; i <= BINS; i++) {
    count[i]! += count[i - 1]!;
    total[i]! += total[i - 1]!;
  }
  const gain = (from: number, to: number): number => {
    const n = count[to]! - count[from]!;
    return n === 0 ? 0 : (total[to]! - total[from]!) ** 2 / n;
  };

  // Best total for the bins below `end`, and where its last cut is, with one more class each time round.
  let best = Array.from({ length: BINS + 1 }, (_, end) => gain(0, end));
  const cuts: number[][] = [];
  for (let k = 1; k < steps; k++) {
    const cut: number[] = [];
    const before = best;
    best = before.map((_, end) => {
      let top = -1;
      for (let from = 0; from <= end; from++) {
        const value = before[from]! + gain(from, end);
        if (value > top) {
          top = value;
          cut[end] = from;
        }
      }
      return top;
    });
    cuts.push(cut);
  }
  const out: number[] = [];
  let end = BINS;
  for (const cut of cuts.reverse()) {
    end = cut[end]!;
    out.unshift(end);
  }
  return out;
}

type Colour = readonly [number, number, number];

const KMEANS_ROUNDS = 25;

/** Middle colours of `count` groups of opaque pixels, by k-means from colours far apart. */
export function findColourGroups({ lab, opaque }: ZonePicture, count: number): Colour[] {
  const pixels = Array.from(opaque.keys()).filter((i) => opaque[i]);
  if (pixels.length === 0) {
    return [];
  }
  const [L, A, B] = lab;
  const at = (i: number): Colour => [L[i]!, A[i]!, B[i]!];
  const groups: Colour[] = [
    lab.map((channel) => pixels.reduce((sum, i) => sum + channel[i]!, 0) / pixels.length) as [number, number, number],
  ];
  while (groups.length < count) {
    let far = pixels[0]!;
    let farthest = -1;
    for (let k = 0; k < pixels.length; k += 7) {
      const i = pixels[k]!;
      const d = Math.min(...groups.map((g) => (L[i]! - g[0]) ** 2 + (A[i]! - g[1]) ** 2 + (B[i]! - g[2]) ** 2));
      if (d > farthest) {
        far = i;
        farthest = d;
      }
    }
    groups.push(at(far));
  }
  for (let round = 0; round < KMEANS_ROUNDS; round++) {
    const own = nearestGroup(L, A, B, groups);
    const sums = groups.map(() => new Float64Array(4));
    for (const i of pixels) {
      const sum = sums[own[i]!]!;
      sum[0]! += L[i]!;
      sum[1]! += A[i]!;
      sum[2]! += B[i]!;
      sum[3]!++;
    }
    sums.forEach((sum, g) => {
      if (sum[3]! > 0) {
        groups[g] = [sum[0]! / sum[3]!, sum[1]! / sum[3]!, sum[2]! / sum[3]!];
      }
    });
  }
  return groups;
}

export function nearestGroup(L: Float64Array, A: Float64Array, B: Float64Array, groups: readonly Colour[]): Int32Array {
  const flat = Float64Array.from(groups.flat());
  const out = new Int32Array(L.length);
  for (let i = 0; i < out.length; i++) {
    let nearest = Infinity;
    for (let g = 0; g < groups.length; g++) {
      const d = (L[i]! - flat[3 * g]!) ** 2 + (A[i]! - flat[3 * g + 1]!) ** 2 + (B[i]! - flat[3 * g + 2]!) ** 2;
      if (d < nearest) {
        nearest = d;
        out[i] = g;
      }
    }
  }
  return out;
}
