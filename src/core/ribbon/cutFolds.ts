import { add, dist, dot, scale, segmentSegmentIntersection, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { lerpRibbonPoint, ribbonPoint } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";

/** A path; `folds[i]` tells whether the stretch from point `i` to the next runs backward. */
export interface FoldedPath {
  readonly points: readonly RibbonPoint[];
  readonly folds: readonly boolean[];
  readonly closed: boolean;
}

export interface CutPath {
  readonly points: readonly RibbonPoint[];
  /** For each point of the folded path, the index of the point that stands for it in `points`. */
  readonly indexOf: readonly number[];
}

interface PathNode {
  readonly pt: RibbonPoint;
  /** Whether the stretch to the next node runs backward. */
  readonly isFold: boolean;
  /** Null only at the ends of an open path, as is `next`. */
  prev: PathNode | null;
  next: PathNode | null;
  /** The cut that took this node off the path. */
  replacedBy: PathNode | null;
}

/** The point that replaces a fold, and the nodes on either side of it that stay, if any. */
interface Cut {
  readonly pt: RibbonPoint;
  readonly before: PathNode | null;
  readonly after: PathNode | null;
}

function linkPath({ points, folds, closed }: FoldedPath): PathNode[] {
  const nodes = points.map((pt, i): PathNode => ({
    pt,
    isFold: folds[i]! && (closed || i + 1 < points.length),
    prev: null,
    next: null,
    replacedBy: null,
  }));
  nodes.forEach((node, i) => {
    const next = nodes[i + 1] ?? (closed ? nodes[0]! : null);
    node.next = next;
    if (next) next.prev = node;
  });
  return nodes;
}

/** The nearest crossing of the paths leading away from a fold, which has `outside` more nodes around it. */
function findCrossing(first: PathNode, last: PathNode, outside: number, maxReach: number): Cut | null {
  const back = { path: [first], walked: 0 };
  const ahead = { path: [last], walked: 0 };
  while (back.path.length + ahead.path.length < outside + 2) {
    const [tail, head] = [back.path[back.path.length - 1]!, ahead.path[ahead.path.length - 1]!];
    const isBack = !head.next || (tail.prev !== null && back.walked <= ahead.walked);
    const [grown, other] = isBack ? [back, ahead] : [ahead, back];
    const from = isBack ? tail : head;
    const to = isBack ? from.prev : from.next;
    if (!to || grown.walked >= maxReach) break;
    grown.path.push(to);
    grown.walked += dist(from.pt, to.pt);
    if ((isBack ? to : from).isFold) continue;
    for (let k = 1; k < other.path.length; k++) {
      const near = other.path[k - 1]!;
      const far = other.path[k]!;
      if ((isBack ? near : far).isFold) continue;
      const hit = segmentSegmentIntersection(from.pt, to.pt, near.pt, far.pt);
      const pt = hit && ribbonPoint(hit, lerpRibbonPoint(first.pt, last.pt, 0.5).widthScale);
      if (pt) return { pt, before: isBack ? to : far, after: isBack ? far : to };
    }
  }
  return null;
}

/** The open end beyond `node`, or `node` itself when at least `room` of path is left before the end. */
function skipToNearEnd(node: PathNode, direction: "prev" | "next", room: number): PathNode {
  let end = node;
  let walked = 0;
  for (let to = end[direction]; to; to = end[direction]) {
    walked += dist(end.pt, to.pt);
    if (walked >= room) return node;
    end = to;
  }
  return end;
}

/** One point for a whole fold, less the nodes on either side that overshoot it. The ends of an open path stay put. */
function shrinkFold(foldStart: PathNode, foldEnd: PathNode): Cut {
  const foldLength = dist(foldStart.pt, foldEnd.pt);
  const first = skipToNearEnd(foldStart, "prev", foldLength);
  const last = skipToNearEnd(foldEnd, "next", foldLength);
  const pt = !first.prev ? first.pt : !last.next ? last.pt : lerpRibbonPoint(first.pt, last.pt, 0.5);
  const overshoots = (node: PathNode, farther: PathNode): boolean =>
    dot(sub(pt, node.pt), sub(node.pt, farther.pt)) < 0 && dist(pt, node.pt) < dist(first.pt, last.pt);
  let before = first.prev;
  let after = last.next;
  while (before?.prev && before !== after && overshoots(before, before.prev)) before = before.prev;
  while (after?.next && after !== before && overshoots(after, after.next)) after = after.next;
  return { pt, before, after };
}

/** Put a cut on the path in place of the nodes between its sides, `inside` among them; returns how many it replaced. */
function spliceCut({ pt, before, after }: Cut, inside: PathNode): number {
  const node: PathNode = { pt, isFold: false, prev: before, next: after, replacedBy: null };
  let first = inside;
  while (first.prev && first.prev !== before) first = first.prev;
  let replaced = 0;
  for (let old: PathNode | null = first; old && old !== after; old = old.next) {
    old.replacedBy = node;
    replaced++;
  }
  if (before) before.next = node;
  if (after) after.prev = node;
  return replaced;
}

function survivorOf(node: PathNode): PathNode {
  let survivor = node;
  while (survivor.replacedBy) survivor = survivor.replacedBy;
  return survivor;
}

/** Cut each fold of a path off where the paths beside it cross within `maxReach`, or else down to one point. */
export function cutFolds(path: FoldedPath, maxReach: number): CutPath {
  const { points } = path;
  const nodes = linkPath(path);
  let remaining = nodes.length;

  for (const node of nodes) {
    if (!node.isFold || node.replacedBy) continue;
    let first = node;
    let last = node.next!;
    let size = 2;
    for (; last.isFold && last !== node; size++) last = last.next!;
    for (; first.prev?.isFold && first.prev !== last; size++) first = first.prev;
    if (size >= remaining) {
      const middle = ribbonPoint(scale(points.reduce((sum: Vec2, p) => add(sum, p), { x: 0, y: 0 }), 1 / points.length), first.pt.widthScale);
      return { points: [middle], indexOf: points.map(() => 0) };
    }
    const cut = findCrossing(first, last, remaining - size, maxReach) ?? shrinkFold(first, last);
    remaining += 1 - spliceCut(cut, first);
  }

  const out: RibbonPoint[] = [];
  const indices = new Map<PathNode, number>();
  if (nodes.length > 0) {
    const start = survivorOf(nodes[0]!);
    let node: PathNode | null = start;
    do {
      indices.set(node, out.push(node.pt) - 1);
      node = node.next;
    } while (node && node !== start);
  }
  return { points: out, indexOf: nodes.map((node) => indices.get(survivorOf(node))!) };
}
