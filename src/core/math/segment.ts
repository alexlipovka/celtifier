import { add, cross, dist, len, lerp, scale, sub } from "./vec2.ts";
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
  if (Math.abs(cross(da, db)) <= eps * lenA * lenB) {
    return null;
  }
  return {
    da,
    t: intersectionFraction(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y),
    u: intersectionFraction(b1.x, b1.y, b2.x, b2.y, a1.x, a1.y, a2.x, a2.y),
  };
}

/** How far along a -> b its closest point to p lies, from 0 to 1. */
export function nearestFraction(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  return lengthSq <= 1e-24 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
}

/** How far along a -> b it meets the infinite line through c and d; not finite when they are parallel. */
export function intersectionFraction(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const otherX = dx - cx;
  const otherY = dy - cy;
  return ((cx - ax) * otherY - (cy - ay) * otherX) / ((bx - ax) * otherY - (by - ay) * otherX);
}

/** Closest point on closed segment [a, b] to point p. */
export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  return lerp(a, b, nearestFraction(p.x, p.y, a.x, a.y, b.x, b.y));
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
