import { pointToSegmentDistance, segmentSegmentIntersection } from "./segment.ts";
import { cross, dot, len, perp, scale, sub } from "./vec2.ts";
import type { Vec2 } from "./vec2.ts";

const DEFAULT_EPS = 1e-9;

function areCollinearSegmentsOverlapping(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2,
  eps: number,
): boolean {
  const da = sub(a2, a1);
  const db = sub(b2, b1);
  const lenA = len(da);
  const lenB = len(db);
  if (lenA <= eps || lenB <= eps) {
    return false;
  }
  if (Math.abs(cross(da, db)) > eps * lenA * lenB) {
    return false;
  }
  if (Math.abs(cross(sub(b1, a1), da)) > eps * lenA) {
    return false;
  }
  const dir = scale(da, 1 / lenA);
  const tb1 = dot(sub(b1, a1), dir);
  const tb2 = dot(sub(b2, a1), dir);
  const minB = Math.min(tb1, tb2);
  const maxB = Math.max(tb1, tb2);
  return Math.max(0, minB) <= Math.min(lenA, maxB) + eps;
}

/** Signed polygon area using the shoelace formula (positive for CCW, negative for CW). */
export function signedArea(pts: readonly Vec2[]): number {
  const n = pts.length;
  if (n < 3) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (a && b) {
      sum += cross(a, b);
    }
  }
  return 0.5 * sum;
}

/** Return polygon vertices ordered counter-clockwise (signedArea >= 0). */
export function normalizeWinding(pts: readonly Vec2[]): Vec2[] {
  if (signedArea(pts) < 0) {
    return [...pts].reverse();
  }
  return [...pts];
}

/**
 * True iff `pts` forms a strictly convex simple polygon:
 * >= 3 vertices, no zero-length or collinear consecutive edges,
 * all turns strictly the same non-zero sign, and turning number 1.
 */
export function isConvexPolygon(pts: readonly Vec2[], eps: number = DEFAULT_EPS): boolean {
  const n = pts.length;
  if (n < 3) {
    return false;
  }
  let sign = 0;
  let angleSum = 0;
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const p2 = pts[(i + 2) % n];
    if (!p0 || !p1 || !p2) {
      return false;
    }
    const e1 = sub(p1, p0);
    const e2 = sub(p2, p1);
    const len1 = len(e1);
    const len2 = len(e2);
    if (len1 <= eps || len2 <= eps) {
      return false;
    }
    const c = cross(e1, e2);
    if (Math.abs(c) <= eps * len1 * len2) {
      return false;
    }
    const s = c > 0 ? 1 : -1;
    if (sign === 0) {
      sign = s;
    } else if (s !== sign) {
      return false;
    }
    angleSum += Math.atan2(c, dot(e1, e2));
  }
  return Math.abs(Math.abs(angleSum) - 2 * Math.PI) < 1e-4;
}

/** True iff any non-adjacent polygon edges intersect/overlap or adjacent edges fold back 180 degrees. */
export function isSelfIntersectingPolygon(
  pts: readonly Vec2[],
  eps: number = DEFAULT_EPS,
): boolean {
  const n = pts.length;
  if (n < 3) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    if (!a1 || !a2) {
      continue;
    }
    const da = sub(a2, a1);
    const lenA = len(da);

    for (let j = i + 1; j < n; j++) {
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (!b1 || !b2) {
        continue;
      }
      const isAdjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (isAdjacent) {
        const db = sub(b2, b1);
        const lenB = len(db);
        if (
          lenA > eps &&
          lenB > eps &&
          Math.abs(cross(da, db)) <= eps * lenA * lenB &&
          dot(da, db) < 0
        ) {
          return true;
        }
        continue;
      }

      if (segmentSegmentIntersection(a1, a2, b1, b2, eps) !== null) {
        return true;
      }
      if (areCollinearSegmentsOverlapping(a1, a2, b1, b2, eps)) {
        return true;
      }
    }
  }
  return false;
}

/** True if point `p` lies inside or on the boundary of polygon `pts`. */
export function pointInPolygon(p: Vec2, pts: readonly Vec2[], eps?: number): boolean {
  const n = pts.length;
  if (n < 3) {
    return false;
  }

  let boundaryEps: number;
  if (eps !== undefined) {
    boundaryEps = eps;
  } else {
    let maxEdgeLen = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const pi = pts[i];
      const pj = pts[j];
      if (pi && pj) {
        const edgeLen = len(sub(pi, pj));
        if (edgeLen > maxEdgeLen) {
          maxEdgeLen = edgeLen;
        }
      }
    }
    boundaryEps = DEFAULT_EPS * maxEdgeLen;
  }

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = pts[i];
    const pj = pts[j];
    if (!pi || !pj) {
      continue;
    }
    if (pointToSegmentDistance(p, pj, pi) <= boundaryEps) {
      return true;
    }
    const intersects =
      (pi.y > p.y) !== (pj.y > p.y) &&
      p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/** Convex polygons overlap with positive area (touching edges or corners does not count). */
export function convexPolygonsOverlap(a: readonly Vec2[], b: readonly Vec2[], eps: number): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const axis = perp(sub(poly[(i + 1) % poly.length]!, poly[i]!));
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const p of a) {
        const d = dot(p, axis);
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const p of b) {
        const d = dot(p, axis);
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      const axisLen = Math.hypot(axis.x, axis.y);
      if (Math.min(maxA, maxB) - Math.max(minA, minB) <= eps * axisLen) {
        return false;
      }
    }
  }
  return true;
}
