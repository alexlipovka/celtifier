import { dist, len, lerp, normalize, sub } from "./vec2.ts";
import type { Vec2 } from "./vec2.ts";

export interface CubicBezier {
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly p2: Vec2;
  readonly p3: Vec2;
  /** Sharpens the ribbon's outer outline along the curve; the curve itself and the inner outline stay round. */
  readonly ear?: CatsEar;
  /** Bezier ordinates of the ribbon's width scale along the curve; the scale is 1 throughout when omitted. */
  readonly taper?: BezierOrdinates;
}

export interface CatsEar {
  /** The mesh vertex the tip points at. */
  readonly vertex: Vec2;
  /** Side of the curve the vertex is on: 1 for the left of its direction, -1 for the right. */
  readonly side: 1 | -1;
  /** Where the tip lies between the middle of the round outline (0) and the vertex (1). */
  readonly reach: number;
}

export type BezierOrdinates = readonly [number, number, number, number];

export interface BoundingBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function axisCriticalParams(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const params: number[] = [];

  if (Math.abs(a) <= 1e-12) {
    if (Math.abs(b) > 1e-12) {
      const t = -c / b;
      if (t > 0 && t < 1) {
        params.push(t);
      }
    }
    return params;
  }

  const disc = b * b - 4 * a * c;
  if (disc < 0) {
    return params;
  }
  const sqrtDisc = Math.sqrt(disc);
  for (const t of [(-b + sqrtDisc) / (2 * a), (-b - sqrtDisc) / (2 * a)]) {
    if (t > 0 && t < 1) {
      params.push(t);
    }
  }
  return params;
}

/** Evaluate a cubic Bezier curve at parameter t in [0, 1]. */
export function evalCubicBezier(b: CubicBezier, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const w0 = mt2 * mt;
  const w1 = 3 * mt2 * t;
  const w2 = 3 * mt * t2;
  const w3 = t2 * t;
  return {
    x: w0 * b.p0.x + w1 * b.p1.x + w2 * b.p2.x + w3 * b.p3.x,
    y: w0 * b.p0.y + w1 * b.p1.y + w2 * b.p2.y + w3 * b.p3.y,
  };
}

/** Evaluate the first derivative B'(t) of a cubic Bezier curve. */
export function evalCubicBezierDerivative(b: CubicBezier, t: number): Vec2 {
  const mt = 1 - t;
  const w0 = 3 * mt * mt;
  const w1 = 6 * mt * t;
  const w2 = 3 * t * t;
  return {
    x: w0 * (b.p1.x - b.p0.x) + w1 * (b.p2.x - b.p1.x) + w2 * (b.p3.x - b.p2.x),
    y: w0 * (b.p1.y - b.p0.y) + w1 * (b.p2.y - b.p1.y) + w2 * (b.p3.y - b.p2.y),
  };
}

/** Unit tangent vector of a cubic Bezier curve at t, handling collapsed endpoint handles cleanly. */
export function cubicBezierTangent(b: CubicBezier, t: number): Vec2 {
  const d = evalCubicBezierDerivative(b, t);
  if (len(d) > 1e-12) {
    return normalize(d);
  }
  if (t <= 1e-9) {
    const d2 = sub(b.p2, b.p0);
    if (len(d2) > 1e-12) {
      return normalize(d2);
    }
    return normalize(sub(b.p3, b.p0));
  }
  if (t >= 1 - 1e-9) {
    const d2 = sub(b.p3, b.p1);
    if (len(d2) > 1e-12) {
      return normalize(d2);
    }
    return normalize(sub(b.p3, b.p0));
  }
  return { x: 0, y: 0 };
}

export function widthScaleAt({ taper }: CubicBezier, t: number): number {
  if (!taper) {
    return 1;
  }
  const mt = 1 - t;
  return mt * mt * mt * taper[0] + 3 * mt * mt * t * taper[1] + 3 * mt * t * t * taper[2] + t * t * t * taper[3];
}

export function reverseCubicBezier({ p0, p1, p2, p3, taper }: CubicBezier): CubicBezier {
  const reversed = { p0: p3, p1: p2, p2: p1, p3: p0 };
  return taper ? { ...reversed, taper: [taper[3], taper[2], taper[1], taper[0]] } : reversed;
}

function splitOrdinates(w: BezierOrdinates, t: number): { left: BezierOrdinates; right: BezierOrdinates } {
  const mix = (a: number, b: number): number => a + (b - a) * t;
  const [q0, q1, q2] = [mix(w[0], w[1]), mix(w[1], w[2]), mix(w[2], w[3])];
  const [r0, r1] = [mix(q0, q1), mix(q1, q2)];
  const s0 = mix(r0, r1);
  return { left: [w[0], q0, r0, s0], right: [s0, r1, q2, w[3]] };
}

/** Split a cubic Bezier curve at parameter t using de Casteljau's algorithm. */
export function splitCubicBezier(
  b: CubicBezier,
  t: number,
): { left: CubicBezier; right: CubicBezier } {
  const q0 = lerp(b.p0, b.p1, t);
  const q1 = lerp(b.p1, b.p2, t);
  const q2 = lerp(b.p2, b.p3, t);
  const r0 = lerp(q0, q1, t);
  const r1 = lerp(q1, q2, t);
  const s0 = lerp(r0, r1, t);
  const left = { p0: b.p0, p1: q0, p2: r0, p3: s0 };
  const right = { p0: s0, p1: r1, p2: q2, p3: b.p3 };
  if (!b.taper) {
    return { left, right };
  }
  const tapers = splitOrdinates(b.taper, t);
  return { left: { ...left, taper: tapers.left }, right: { ...right, taper: tapers.right } };
}

/** Compute the tight axis-aligned bounding box of a cubic Bezier curve. */
export function cubicBezierBounds(b: CubicBezier): BoundingBox {
  let minX = Math.min(b.p0.x, b.p3.x);
  let maxX = Math.max(b.p0.x, b.p3.x);
  let minY = Math.min(b.p0.y, b.p3.y);
  let maxY = Math.max(b.p0.y, b.p3.y);

  for (const t of axisCriticalParams(b.p0.x, b.p1.x, b.p2.x, b.p3.x)) {
    const x = evalCubicBezier(b, t).x;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  for (const t of axisCriticalParams(b.p0.y, b.p1.y, b.p2.y, b.p3.y)) {
    const y = evalCubicBezier(b, t).y;
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  return { minX, minY, maxX, maxY };
}

/**
 * Exact parametric upper bound on squared deviation of `b` from the linear chord `(p0 -> p3)`:
 *   max_{t in [0, 1]} ||B(t) - lerp(p0, p3, t)||^2 <= (3/4)^2 * max(||p1 - lerp(1/3)||^2, ||p2 - lerp(2/3)||^2).
 */
export function cubicBezierMaxDeviationSq(b: CubicBezier): number {
  const l1x = (2 * b.p0.x + b.p3.x) / 3;
  const l1y = (2 * b.p0.y + b.p3.y) / 3;
  const l2x = (b.p0.x + 2 * b.p3.x) / 3;
  const l2y = (b.p0.y + 2 * b.p3.y) / 3;

  const d1x = b.p1.x - l1x;
  const d1y = b.p1.y - l1y;
  const d2x = b.p2.x - l2x;
  const d2y = b.p2.y - l2y;

  return 0.5625 * Math.max(d1x * d1x + d1y * d1y, d2x * d2x + d2y * d2y);
}

/** How far the width scale may stray from a straight ramp between two points of a flattened curve. */
const MAX_TAPER_DEVIATION = 0.002;

/** Whether a straight line from p0 to p3 stands in for `b` and its width scale, within the squared tolerance. */
export function isFlatCubicBezier(b: CubicBezier, tolSq: number): boolean {
  if (cubicBezierMaxDeviationSq(b) > tolSq) {
    return false;
  }
  if (!b.taper) {
    return true;
  }
  const [w0, w1, w2, w3] = b.taper;
  const strays = Math.max(Math.abs(w1 - (2 * w0 + w3) / 3), Math.abs(w2 - (w0 + 2 * w3) / 3));
  return 0.75 * strays <= MAX_TAPER_DEVIATION;
}

/** Append the parameters that split `b`, the part of a curve over [t0, t1], into pieces within the squared tolerance. */
export function collectFlatParams(
  b: CubicBezier,
  t0: number,
  t1: number,
  tolSq: number,
  maxDepth: number,
  out: number[],
): void {
  if (maxDepth <= 0 || isFlatCubicBezier(b, tolSq)) {
    out.push(t1);
    return;
  }
  const { left, right } = splitCubicBezier(b, 0.5);
  const tMid = 0.5 * (t0 + t1);
  collectFlatParams(left, t0, tMid, tolSq, maxDepth - 1, out);
  collectFlatParams(right, tMid, t1, tolSq, maxDepth - 1, out);
}

/** Approximate the arc length of a cubic Bezier curve by uniform polyline subdivision. */
export function approxCubicBezierLength(b: CubicBezier, steps: number = 32): number {
  const n = Math.max(1, Math.floor(steps));
  let length = 0;
  let prev = b.p0;
  for (let i = 1; i <= n; i++) {
    const curr = evalCubicBezier(b, i / n);
    length += dist(prev, curr);
    prev = curr;
  }
  return length;
}
