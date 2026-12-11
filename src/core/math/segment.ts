import { add, cross, dist, dot, len, lenSq, scale, sub } from "./vec2.ts";
import type { Vec2 } from "./vec2.ts";

const DEFAULT_EPS = 1e-9;

function solveIntersectionParams(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2,
  eps: number,
): { da: Vec2; t: number; u: number } | null {
  const da = sub(a2, a1);
  const db = sub(b2, b1);
  const lenA = len(da);
  const lenB = len(db);
  if (lenA <= eps || lenB <= eps) {
    return null;
  }
  const denom = cross(da, db);
  if (Math.abs(denom) <= eps * lenA * lenB) {
    return null;
  }
  const diff = sub(b1, a1);
  return {
    da,
    t: cross(diff, db) / denom,
    u: cross(diff, da) / denom,
  };
}

/** Closest point on closed segment [a, b] to point p. */
export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const ab = sub(b, a);
  const abLenSq = lenSq(ab);
  if (abLenSq <= 1e-24) {
    return { x: a.x, y: a.y };
  }
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / abLenSq));
  return add(a, scale(ab, t));
}

/** Euclidean distance from point p to closed segment [a, b]. */
export function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  return dist(p, closestPointOnSegment(p, a, b));
}

/** Intersection of infinite lines (a1, a2) and (b1, b2), or null if parallel/collinear/degenerate. */
export function lineLineIntersection(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2,
  eps: number = DEFAULT_EPS,
): Vec2 | null {
  const sol = solveIntersectionParams(a1, a2, b1, b2, eps);
  if (!sol) {
    return null;
  }
  return add(a1, scale(sol.da, sol.t));
}

/** Intersection point of closed segments [a1, a2] and [b1, b2], or null if disjoint or parallel/collinear. */
export function segmentSegmentIntersection(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2,
  eps: number = DEFAULT_EPS,
): Vec2 | null {
  const sol = solveIntersectionParams(a1, a2, b1, b2, eps);
  if (!sol) {
    return null;
  }
  if (sol.t < -eps || sol.t > 1 + eps || sol.u < -eps || sol.u > 1 + eps) {
    return null;
  }
  const clampedT = Math.max(0, Math.min(1, sol.t));
  return add(a1, scale(sol.da, clampedT));
}
