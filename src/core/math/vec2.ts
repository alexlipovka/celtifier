export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/** Construct a 2D vector. */
export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}

/** Sum of two vectors: a + b. */
export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

/** Difference of two vectors: a - b. */
export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

/** Scale a vector by a scalar factor. */
export function scale(v: Vec2, s: number): Vec2 {
  return { x: v.x * s, y: v.y * s };
}

/** Negate a vector: -v. */
export function neg(v: Vec2): Vec2 {
  return { x: -v.x, y: -v.y };
}

/** Dot product of two 2D vectors. */
export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

/** 2D scalar cross product (z-component of a x b): a.x * b.y - a.y * b.x. */
export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

/** Squared Euclidean length of a vector. */
export function lenSq(v: Vec2): number {
  return v.x * v.x + v.y * v.y;
}

/** Euclidean length of a vector. */
export function len(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}

/** Unit vector in the direction of v, or { x: 0, y: 0 } for zero/sub-epsilon vectors. */
export function normalize(v: Vec2): Vec2 {
  const length = len(v);
  if (!Number.isFinite(length) || length <= 1e-12) {
    return { x: 0, y: 0 };
  }
  return { x: v.x / length, y: v.y / length };
}

/** Rotate a vector counter-clockwise by `rad` radians. */
export function rotate(v: Vec2, rad: number): Vec2 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: v.x * c - v.y * s,
    y: v.x * s + v.y * c,
  };
}

/** Counter-clockwise 90-degree perpendicular vector: (-v.y, v.x). */
export function perp(v: Vec2): Vec2 {
  return { x: -v.y, y: v.x };
}

/** Linear interpolation between a and b by parameter t. */
export function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/** Point halfway between a and b. */
export function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Squared Euclidean distance between two points. */
export function distSq(a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

/** Euclidean distance between two points. */
export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}
