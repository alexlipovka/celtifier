import { add, cross, dist, dot, normalize, perp, rotate, scale, sub } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { CornerJoin } from "../style/index.ts";
import { buildOuterCorner } from "./interlacedRails.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";
import type { KnotGeometry } from "./types.ts";

export interface TaperedOutlineOptions {
  readonly closed: boolean;
  readonly cornerJoin: CornerJoin;
  readonly chordTolerance: number;
  readonly miterLimit?: number;
  /** Round off both ends of an open path, which are cut square otherwise. */
  readonly roundCaps?: boolean;
}

type Ring = readonly Vec2[];

/** Turns gentler than this share one outline point per side; sharper ones get a corner join. */
const SMOOTH_TURN_COS = Math.cos(Math.PI / 18);
const MIN_SPACING = 1e-9;

/** Whether the ribbon along `points` is more than a stroke of one width and one corner join. */
export function needsOutline(points: readonly RibbonPoint[]): boolean {
  return points.some((p) => p.widthScale !== undefined || p.isTip);
}

/** The largest width scale anywhere on `geometry`'s strands, at least 1. */
export function maxWidthScale({ strands }: Pick<KnotGeometry, "strands">): number {
  const ofSegment = ({ taper }: CubicBezier): number => (taper ? Math.max(...taper) : 1);
  return strands.reduce((max, { segments }) => segments.reduce((m, s) => Math.max(m, ofSegment(s)), max), 1);
}

function withoutRepeats(points: readonly RibbonPoint[], closed: boolean): RibbonPoint[] {
  const out = points.filter((p, i) => i === 0 || dist(p, points[i - 1]!) > MIN_SPACING);
  while (closed && out.length > 1 && dist(out[0]!, out.at(-1)!) <= MIN_SPACING) {
    out.pop();
  }
  return out;
}

/** Counter-clockwise convex hull, or null when the points are in line. */
function convexHull(points: readonly Vec2[]): Ring | null {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const chain = (ordered: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of ordered) {
      while (out.length > 1 && cross(sub(out.at(-1)!, out.at(-2)!), sub(p, out.at(-1)!)) <= 0) {
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...chain(sorted), ...chain(sorted.toReversed())];
  return hull.length >= 3 ? hull : null;
}

/** Points of a half circle about `center` strictly between `from` and its opposite, counter-clockwise. */
function roundCap(center: Vec2, from: Vec2, chordTolerance: number): Vec2[] {
  const spoke = sub(from, center);
  const radius = Math.hypot(spoke.x, spoke.y);
  if (radius <= MIN_SPACING) {
    return [];
  }
  const stepAngle = 2 * Math.acos(Math.max(0, 1 - chordTolerance / radius));
  const steps = Math.min(64, Math.max(8, Math.ceil(Math.PI / stepAngle)));
  return Array.from({ length: steps - 1 }, (_, k) => add(center, rotate(spoke, ((k + 1) / steps) * Math.PI)));
}

/**
 * Outline of a ribbon whose width follows the scales of `points`, as rings to fill together by the nonzero rule.
 * `halfWidthAt` gives half the width at a scale. Rings overlap where the ribbon does.
 */
export function buildTaperedOutline(
  points: readonly RibbonPoint[],
  halfWidthAt: (widthScale: number) => number,
  { closed, cornerJoin, chordTolerance, miterLimit, roundCaps = false }: TaperedOutlineOptions,
): Ring[] {
  const path = withoutRepeats(points, closed);
  const n = path.length;
  if (n < 2) {
    return [];
  }
  const directions = Array.from({ length: closed ? n : n - 1 }, (_, i) => normalize(sub(path[(i + 1) % n]!, path[i]!)));
  const left: Vec2[][] = [];
  const right: Vec2[][] = [];
  // Where the ribbon turns tighter than it is wide, an edge runs backward and takes winding away from what is under it.
  // Adding those places twice over leaves the winding positive all over the ribbon.
  const patches: Ring[] = [];
  const patch = (corners: readonly Vec2[]): void => {
    const hull = convexHull(corners);
    if (hull) patches.push(hull, hull);
  };

  path.forEach((center, i) => {
    const halfWidth = Math.max(0, halfWidthAt(center.widthScale ?? 1));
    const after = directions[i] ?? directions[i - 1]!;
    const before = directions[i - 1] ?? (closed ? directions[n - 1]! : after);
    const cosTurn = dot(before, after);
    const [normIn, normOut] = [perp(before), perp(after)];
    if (cosTurn >= SMOOTH_TURN_COS) {
      const lateral = scale(add(normIn, normOut), halfWidth / (1 + cosTurn));
      left.push([add(center, lateral)]);
      right.push([sub(center, lateral)]);
      return;
    }
    const inner = cross(before, after) >= 0 ? 1 : -1;
    const edgePoint = (normal: Vec2, side: 1 | -1): Vec2 => add(center, scale(normal, side * halfWidth));
    const outer = -inner as 1 | -1;
    const innerPoints = [edgePoint(normIn, inner), edgePoint(normOut, inner)];
    const fill = buildOuterCorner(
      center,
      { tan: before, norm: normIn },
      { tan: after, norm: normOut },
      outer * halfWidth,
      center.isTip ? "miter" : cornerJoin,
      chordTolerance,
      center.isTip ? Infinity : miterLimit,
    );
    const outerPoints = [edgePoint(normIn, outer), ...fill, edgePoint(normOut, outer)];
    left.push(inner === 1 ? innerPoints : outerPoints);
    right.push(inner === 1 ? outerPoints : innerPoints);
    patch([center, ...innerPoints]);
  });

  directions.forEach((direction, i) => {
    const next = (i + 1) % n;
    const [leftStart, leftEnd] = [left[i]!.at(-1)!, left[next]![0]!];
    const [rightStart, rightEnd] = [right[i]!.at(-1)!, right[next]![0]!];
    if (dot(sub(leftEnd, leftStart), direction) < 0 || dot(sub(rightEnd, rightStart), direction) < 0) {
      patch([leftStart, leftEnd, rightEnd, rightStart]);
    }
  });

  const rightEdge = right.flat();
  const leftEdge = left.flat().reverse();
  if (closed) {
    return [rightEdge, leftEdge, ...patches];
  }
  const endCap = roundCaps ? roundCap(path[n - 1]!, rightEdge.at(-1)!, chordTolerance) : [];
  const startCap = roundCaps ? roundCap(path[0]!, leftEdge.at(-1)!, chordTolerance) : [];
  return [[...rightEdge, ...endCap, ...leftEdge, ...startCap], ...patches];
}
