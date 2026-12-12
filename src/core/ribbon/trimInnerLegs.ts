import { add, dist, dot, lineLineIntersection, pointToSegmentDistance, segmentSegmentIntersection, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { CutPath, FoldedPath } from "./cutFolds.ts";
import { lerpRibbonPoint, ribbonPoint } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";

/** A free end of a rail that runs on the inside of the first corner from that end. */
export interface InnerEnd {
  /** Index of the point just before the fold that the corner leaves in the path. */
  readonly fold: number;
  /** From the rail to its edge on the inside of the corner, at the free end. */
  readonly toInnerEdge: Vec2;
}

/** Where a rail starts instead of at its free end: at `pt`, just before point `next` of the stretch beyond the corner. */
interface TrimmedEnd {
  readonly pt: RibbonPoint;
  readonly next: number;
}

function findMeeting(
  beyond: readonly RibbonPoint[],
  maxReach: number,
  meet: (a: Vec2, b: Vec2) => Vec2 | null,
): TrimmedEnd | null {
  let walked = 0;
  for (let next = 1; next < beyond.length && walked < maxReach; next++) {
    const a = beyond[next - 1]!;
    const b = beyond[next]!;
    const hit = meet(a, b);
    if (hit) return { pt: ribbonPoint(hit, lerpRibbonPoint(a, b, 0.5).widthScale), next };
    walked += dist(a, b);
  }
  return null;
}

/** Whether the rail that starts at `start` covers `target` within `reach` of its start. */
function covers(start: TrimmedEnd, beyond: readonly RibbonPoint[], target: Vec2, halfWidth: number, reach: number): boolean {
  let from = start.pt;
  let walked = 0;
  for (let i = start.next; i < beyond.length && walked < reach; i++) {
    const to = beyond[i]!;
    if (pointToSegmentDistance(target, from, to) < halfWidth) return true;
    walked += dist(from, to);
    from = to;
  }
  return false;
}

/** The new start of a rail whose `leg` from the free end to the corner has no room; null when it has. Both stretches lead away from the end. */
function trimLeg(
  leg: readonly RibbonPoint[],
  beyond: readonly RibbonPoint[],
  toInnerEdge: Vec2,
  maxReach: number,
): TrimmedEnd | null {
  const end = leg[0]!;
  const inward = leg[1];
  if (!inward) return null;

  const corner = findMeeting(beyond, maxReach, (a, b) => {
    for (let k = 1; k < leg.length; k++) {
      const hit = segmentSegmentIntersection(leg[k - 1]!, leg[k]!, a, b);
      if (hit) return hit;
    }
    return null;
  });
  if (corner) {
    const halfWidth = Math.hypot(toInnerEdge.x, toInnerEdge.y);
    const isCovered = covers(corner, beyond, add(end, toInnerEdge), halfWidth, dist(end, corner.pt) + halfWidth);
    return isCovered ? corner : null;
  }
  return findMeeting(beyond, maxReach, (a, b) => {
    const hit = lineLineIntersection(end, inward, a, b);
    const isBehindEnd = hit !== null && dot(sub(hit, end), sub(inward, end)) <= 0;
    return isBehindEnd && dot(sub(hit, a), sub(hit, b)) <= 0 ? hit : null;
  });
}

/**
 * Start an open inner rail at the corner beside its free end when the leg up to that corner has no room: it stops short
 * of the stretch beyond the corner, or its end lies on top of that stretch.
 */
export function trimInnerLegs(
  path: FoldedPath,
  start: InnerEnd | null,
  end: InnerEnd | null,
  maxReach: number,
): CutPath & FoldedPath {
  const { points, folds } = path;
  const atStart =
    start && trimLeg(points.slice(0, start.fold + 1), points.slice(start.fold + 1), start.toInnerEdge, maxReach);
  const atEnd =
    end &&
    trimLeg(points.slice(end.fold + 1).reverse(), points.slice(0, end.fold + 1).reverse(), end.toInnerEdge, maxReach);
  const first = atStart ? start.fold + 1 + atStart.next : 0;
  const last = atEnd ? end.fold - atEnd.next : points.length - 1;
  if ((!atStart && !atEnd) || first > last) {
    return { ...path, indexOf: points.map((_, i) => i) };
  }
  const added = atStart ? 1 : 0;
  const kept = last - first + 1;
  return {
    points: [...(atStart ? [atStart.pt] : []), ...points.slice(first, last + 1), ...(atEnd ? [atEnd.pt] : [])],
    folds: [...(atStart ? [false] : []), ...folds.slice(first, last), false, ...(atEnd ? [false] : [])],
    closed: false,
    indexOf: points.map((_, i) => (i < first ? 0 : i > last ? kept + added : i - first + added)),
  };
}
