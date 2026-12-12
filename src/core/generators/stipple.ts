import type { Vec2 } from "../math/index.ts";
import type { InkField } from "./imageField.ts";

/** Density samples per cell side; fewer makes centroids visibly jump between samples. */
const SAMPLES_PER_CELL = 5;
/** Bucket side in samples, about one typical point spacing. */
const BUCKET_SIZE = 10;

/** Small seeded generator (mulberry32), so the same image always gives the same mesh. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pick `count` start points with probability proportional to `weight`. */
function seedPoints(weight: InkField, count: number): Vec2[] {
  const random = createRandom(1);
  const cumulative = new Float64Array(weight.ink.length);
  let total = 0;
  weight.ink.forEach((w, i) => {
    total += w;
    cumulative[i] = total;
  });
  const points: Vec2[] = [];
  for (let n = 0; n < count; n++) {
    const target = random() * total;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! > target) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    points.push({ x: (lo % weight.cols) + random(), y: Math.floor(lo / weight.cols) + random() });
  }
  return points;
}

/**
 * Weighted Voronoi stippling (Secord 2002): start at random and repeatedly move each point to the
 * weighted centroid of its Voronoi cell. Returns points in cell units.
 */
export function stippleField(weight: InkField, count: number, steps: number): Vec2[] {
  const width = weight.cols * SAMPLES_PER_CELL;
  const height = weight.rows * SAMPLES_PER_CELL;
  const bucketCols = Math.ceil(width / BUCKET_SIZE);
  const bucketRows = Math.ceil(height / BUCKET_SIZE);
  const maxRing = Math.max(bucketCols, bucketRows);
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  seedPoints(weight, count).forEach((p, i) => {
    xs[i] = p.x * SAMPLES_PER_CELL;
    ys[i] = p.y * SAMPLES_PER_CELL;
  });

  const bucketOf = (value: number, limit: number): number =>
    Math.min(limit - 1, Math.max(0, Math.floor(value / BUCKET_SIZE)));

  for (let iteration = 0; iteration < steps; iteration++) {
    const buckets: number[][] = Array.from({ length: bucketCols * bucketRows }, () => []);
    for (let i = 0; i < count; i++) {
      buckets[bucketOf(ys[i]!, bucketRows) * bucketCols + bucketOf(xs[i]!, bucketCols)]!.push(i);
    }

    const nearestPoint = (x: number, y: number): number => {
      const bx = bucketOf(x, bucketCols);
      const by = bucketOf(y, bucketRows);
      let best = -1;
      let bestDistSq = Infinity;
      for (let ring = 0; ring <= maxRing; ring++) {
        // Buckets in this ring are at least (ring - 1) whole buckets away.
        if (best >= 0 && ring > 0 && bestDistSq <= ((ring - 1) * BUCKET_SIZE) ** 2) {
          break;
        }
        for (let j = Math.max(0, by - ring); j <= Math.min(bucketRows - 1, by + ring); j++) {
          const wholeRow = Math.abs(j - by) === ring;
          for (let i = bx - ring; i <= bx + ring; i += wholeRow || ring === 0 ? 1 : 2 * ring) {
            if (i < 0 || i >= bucketCols) {
              continue;
            }
            for (const p of buckets[j * bucketCols + i]!) {
              const distSq = (xs[p]! - x) ** 2 + (ys[p]! - y) ** 2;
              if (distSq < bestDistSq) {
                bestDistSq = distSq;
                best = p;
              }
            }
          }
        }
      }
      return best;
    };

    const mass = new Float64Array(count);
    const sumX = new Float64Array(count);
    const sumY = new Float64Array(count);
    for (let sy = 0; sy < height; sy++) {
      const row = Math.floor(sy / SAMPLES_PER_CELL) * weight.cols;
      for (let sx = 0; sx < width; sx++) {
        const w = weight.ink[row + Math.floor(sx / SAMPLES_PER_CELL)]!;
        if (w === 0) {
          continue;
        }
        const p = nearestPoint(sx + 0.5, sy + 0.5);
        mass[p]! += w;
        sumX[p]! += w * (sx + 0.5);
        sumY[p]! += w * (sy + 0.5);
      }
    }
    for (let i = 0; i < count; i++) {
      if (mass[i]! > 0) {
        xs[i] = sumX[i]! / mass[i]!;
        ys[i] = sumY[i]! / mass[i]!;
      }
    }
  }

  return Array.from({ length: count }, (_, i) => ({ x: xs[i]! / SAMPLES_PER_CELL, y: ys[i]! / SAMPLES_PER_CELL }));
}
