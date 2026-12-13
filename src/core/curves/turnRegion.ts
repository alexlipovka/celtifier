import { add, closestPointOnSegment, cross, dist, dot, lerp, pointInPolygon, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

/** One side of a wall edge: `edgeDir` runs along its half-edge and `inNormal` points into its face. */
export interface TurnFrame {
  readonly middle: Vec2;
  readonly edgeDir: Vec2;
  readonly inNormal: Vec2;
  readonly edgeLen: number;
}

/** The points `p` with `dot(p, normal) <= limit`. */
export interface HalfPlane {
  readonly normal: Vec2;
  readonly limit: number;
}

export function isInHalfPlane(point: Vec2, { normal, limit }: HalfPlane): boolean {
  return dot(point, normal) <= limit;
}

/** A boundary turn may sit this far outside its face, in edge lengths from the edge. */
export const MAX_OUTWARD_TURN_REACH = 1;

const MIN_REGION_AREA_RATIO = 1e-12;

function clipConvex(polygon: readonly Vec2[], { normal, limit }: HalfPlane): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const da = dot(a, normal) - limit;
    const db = dot(b, normal) - limit;
    if (da <= 0) {
      out.push(a);
    }
    if (da < 0 !== db < 0 && da !== 0 && db !== 0) {
      out.push(lerp(a, b, da / (da - db)));
    }
  }
  return out;
}

function area(polygon: readonly Vec2[]): number {
  let twice = 0;
  for (let i = 0; i < polygon.length; i++) {
    twice += cross(polygon[i]!, polygon[(i + 1) % polygon.length]!);
  }
  return Math.abs(twice) / 2;
}

/**
 * The point nearest `point` where a turn may be: in its convex `face` or, on a boundary edge, up to an edge length
 * outside it, and within every one of `limits`. Null when they leave no room at all.
 */
export function nearestAllowedTurnPoint(
  { middle, edgeDir, inNormal, edgeLen }: TurnFrame,
  face: readonly Vec2[],
  isBoundary: boolean,
  limits: readonly HalfPlane[],
  point: Vec2,
): Vec2 | null {
  const regions: (readonly Vec2[])[] = [face];
  if (isBoundary) {
    const from = sub(middle, scale(edgeDir, edgeLen / 2));
    const to = add(middle, scale(edgeDir, edgeLen / 2));
    const out = scale(inNormal, -MAX_OUTWARD_TURN_REACH * edgeLen);
    regions.push([from, to, add(to, out), add(from, out)]);
  }
  let nearest: Vec2 | null = null;
  for (const region of regions) {
    const allowed = limits.reduce<readonly Vec2[]>(clipConvex, region);
    if (allowed.length < 3 || area(allowed) <= MIN_REGION_AREA_RATIO * edgeLen * edgeLen) {
      continue;
    }
    if (pointInPolygon(point, allowed, 0)) {
      return point;
    }
    for (let i = 0; i < allowed.length; i++) {
      const candidate = closestPointOnSegment(point, allowed[i]!, allowed[(i + 1) % allowed.length]!);
      if (nearest === null || dist(candidate, point) < dist(nearest, point)) {
        nearest = candidate;
      }
    }
  }
  return nearest;
}
