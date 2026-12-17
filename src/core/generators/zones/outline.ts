import { ClipperOffset, EndType, JoinType } from "clipper2-ts";
import type { Paths64 } from "clipper2-ts";
import type { Vec2 } from "../../math/index.ts";
import { dist } from "../../math/index.ts";
import type { PictureZones } from "./findZones.ts";
import { PIXELS_PER_CELL } from "./picture.ts";

const SMOOTHING_ROUNDS = 16;
/** Outlines with fewer pixel sides than this enclose next to nothing. */
const FEWEST_SIDES = 13;

/** Smoothed outline of one zone in cells, the picture's edge included. Holes are loops too, the other way round. */
export function traceZone({ labels, width, height }: Pick<PictureZones, "labels" | "width" | "height">, zone: number): Vec2[][] {
  const stride = width + 1;
  const isIn = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] === zone;
  const next = new Map<number, number[]>();
  const add = (from: number, to: number): void => {
    const ends = next.get(from);
    if (ends) {
      ends.push(to);
    } else {
      next.set(from, [to]);
    }
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isIn(x, y)) {
        continue;
      }
      const corner = y * stride + x;
      if (!isIn(x, y - 1)) {
        add(corner, corner + 1);
      }
      if (!isIn(x + 1, y)) {
        add(corner + 1, corner + stride + 1);
      }
      if (!isIn(x, y + 1)) {
        add(corner + stride + 1, corner + stride);
      }
      if (!isIn(x - 1, y)) {
        add(corner + stride, corner);
      }
    }
  }
  const loops: Vec2[][] = [];
  for (const [start, ends] of next) {
    while (ends.length > 0) {
      const path: number[] = [];
      let corner = start;
      do {
        path.push(corner);
        corner = next.get(corner)!.pop()!;
      } while (corner !== start);
      if (path.length >= FEWEST_SIDES) {
        loops.push(
          smoothLoop(path.map((v) => ({ x: (v % stride) / PIXELS_PER_CELL, y: Math.floor(v / stride) / PIXELS_PER_CELL }))),
        );
      }
    }
  }
  return loops;
}

function smoothLoop(loop: Vec2[]): Vec2[] {
  let points = loop;
  for (let round = 0; round < SMOOTHING_ROUNDS; round++) {
    const from = points;
    points = from.map((p, i) => {
      const a = from[(i - 1 + from.length) % from.length]!;
      const b = from[(i + 1) % from.length]!;
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  }
  return points;
}

const CLIPPER_SCALE = 1e4;

/** Move loops `by` inwards, or outwards when it is negative. */
export function insetLoops(loops: readonly (readonly Vec2[])[], by: number): Vec2[][] {
  const offset = new ClipperOffset(2, 0.01 * CLIPPER_SCALE);
  const paths = loops.map((loop) =>
    loop.map((p) => ({ x: Math.round(p.x * CLIPPER_SCALE), y: Math.round(p.y * CLIPPER_SCALE) })),
  );
  offset.addPaths(paths, JoinType.Round, EndType.Polygon);
  const out: Paths64 = [];
  offset.execute(-by * CLIPPER_SCALE, out);
  return out
    .filter((path) => path.length >= 3)
    .map((path) => path.map(({ x, y }) => ({ x: x / CLIPPER_SCALE, y: y / CLIPPER_SCALE })));
}

/** A turn sharper than this, in radians, is a corner that cells should keep. */
const CORNER_TURN = 0.9;

/** A closed outline, addressed by the distance along it. */
export class Ring {
  private readonly starts: number[] = [];
  readonly length: number;

  constructor(private readonly points: readonly Vec2[]) {
    let total = 0;
    points.forEach((p, i) => {
      this.starts.push(total);
      total += dist(p, points[(i + 1) % points.length]!);
    });
    this.length = total;
  }

  at(t: number): Vec2 {
    const u = this.wrap(t);
    const i = this.segmentAt(u);
    const a = this.points[i]!;
    const b = this.points[(i + 1) % this.points.length]!;
    const k = (u - this.starts[i]!) / (dist(a, b) || 1);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }

  /** The nearest place on the ring and how far it is, or the nearest within `reach` of position `from` along it. */
  project(p: Vec2, from?: number, reach = 0): { readonly t: number; readonly d: number } {
    const n = this.points.length;
    let start = 0;
    let count = n;
    if (from !== undefined) {
      count = Math.min(n, 2 * Math.ceil(reach / (this.length / n)) + 3);
      start = this.segmentAt(this.wrap(from)) - (count >> 1) + n;
    }
    let bestT = 0;
    let best = Infinity;
    for (let k = 0; k < count; k++) {
      const i = (start + k) % n;
      const a = this.points[i]!;
      const b = this.points[i + 1 === n ? 0 : i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const ex = p.x - a.x;
      const ey = p.y - a.y;
      const u = Math.min(1, Math.max(0, (ex * dx + ey * dy) / (dx * dx + dy * dy || 1)));
      const d = (ex - u * dx) ** 2 + (ey - u * dy) ** 2;
      if (d < best) {
        best = d;
        bestT = this.starts[i]! + u * Math.sqrt(dx * dx + dy * dy);
      }
    }
    return { t: bestT, d: Math.sqrt(best) };
  }

  /** How far apart two positions are, the short way round. */
  between(a: number, b: number): number {
    const d = Math.abs(a - b) % this.length;
    return Math.min(d, this.length - d);
  }

  /** Places where the ring turns sharply within about `size`. */
  corners(size: number): number[] {
    const n = Math.ceil(this.length / (size / 10));
    const turns = Array.from({ length: n }, (_, i) => {
      const t = (i * this.length) / n;
      const a = this.at(t - size * 0.4);
      const b = this.at(t);
      const c = this.at(t + size * 0.4);
      const turn = Math.abs(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x));
      return Math.min(turn, 2 * Math.PI - turn);
    });
    const isSharpestNearby = (turn: number, i: number): boolean => {
      for (let k = -6; k <= 6; k++) {
        const other = turns[(i + k + n) % n]!;
        if (k !== 0 && (other > turn || (other === turn && k < 0))) {
          return false;
        }
      }
      return true;
    };
    return turns.flatMap((turn, i) => (turn >= CORNER_TURN && isSharpestNearby(turn, i) ? [(i * this.length) / n] : []));
  }

  private wrap(t: number): number {
    return ((t % this.length) + this.length) % this.length;
  }

  private segmentAt(t: number): number {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= t) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low;
  }
}

/** Positions along a ring, about `step` apart, keeping to `marks` where their spacing allows. */
export function spreadAlong(length: number, marks: readonly number[], step: number): number[] {
  const kept = marks.length === 0 ? [0] : [...marks].sort((a, b) => a - b);
  const gapAfter = (i: number): number => (i + 1 < kept.length ? kept[i + 1]! : kept[0]! + length) - kept[i]!;
  while (kept.length > 1) {
    let tight = -1;
    let gap = 0.62 * step;
    for (let i = 0; i < kept.length; i++) {
      if (gapAfter(i) < gap) {
        tight = i;
        gap = gapAfter(i);
      }
    }
    if (tight < 0) {
      break;
    }
    if (tight === kept.length - 1) {
      kept.shift();
    } else {
      kept.splice(tight, 2, (kept[tight]! + kept[tight + 1]!) / 2);
    }
  }
  return kept.flatMap((from, i) => {
    const gap = gapAfter(i);
    const count = Math.max(kept.length === 1 ? 3 : 1, gap > 1.42 * step ? Math.round(gap / step) : 1);
    return Array.from({ length: count }, (_, k) => from + (gap * k) / count);
  });
}

/** Whether points are inside loops, holes left out. Sides are kept by the strips of height `strip` they pass through. */
export function createInsideTest(loops: readonly (readonly Vec2[])[], strip: number): (p: Vec2) => boolean {
  const strips = new Map<number, number[]>();
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length]!;
      for (let k = Math.floor(Math.min(a.y, b.y) / strip); k <= Math.floor(Math.max(a.y, b.y) / strip); k++) {
        const sides = strips.get(k);
        if (sides) {
          sides.push(a.x, a.y, b.x, b.y);
        } else {
          strips.set(k, [a.x, a.y, b.x, b.y]);
        }
      }
    });
  }
  return ({ x, y }) => {
    const sides = strips.get(Math.floor(y / strip)) ?? [];
    let inside = false;
    for (let k = 0; k < sides.length; k += 4) {
      const ay = sides[k + 1]!;
      const by = sides[k + 3]!;
      if (ay > y !== by > y && sides[k]! + ((y - ay) * (sides[k + 2]! - sides[k]!)) / (by - ay) > x) {
        inside = !inside;
      }
    }
    return inside;
  };
}
