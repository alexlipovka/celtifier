import { add, dist, dot, lerp, scale, segmentSegmentIntersection, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

/** A closed path; `folds[i]` tells whether the stretch from point `i` to the next runs backward. */
export interface FoldedPath {
  readonly points: readonly Vec2[];
  readonly folds: readonly boolean[];
}

export interface CutPath {
  readonly points: readonly Vec2[];
  /** For each point of the folded path, the index of the point that stands for it in `points`. */
  readonly indexOf: readonly number[];
}

interface PathNode {
  readonly pt: Vec2;
  /** Whether the stretch to the next node runs backward. */
  readonly isFold: boolean;
  prev: PathNode;
  next: PathNode;
  /** The cut that took this node off the path. */
  replacedBy: PathNode | null;
}

/** The point that replaces a fold, and the nodes on either side of it that stay. */
interface Cut {
  readonly pt: Vec2;
  readonly before: PathNode;
  readonly after: PathNode;
}

function linkPath({ points, folds }: FoldedPath): PathNode[] {
  const nodes = points.map((pt, i) => ({ pt, isFold: folds[i], replacedBy: null }) as PathNode);
  nodes.forEach((node, i) => {
    node.next = nodes[(i + 1) % nodes.length]!;
    node.next.prev = node;
  });
  return nodes;
}

/** The nearest crossing of the paths leading away from a fold, which has `outside` more nodes around it. */
function findCrossing(first: PathNode, last: PathNode, outside: number, maxReach: number): Cut | null {
  const back = { path: [first], walked: 0 };
  const ahead = { path: [last], walked: 0 };
  while (
    Math.min(back.walked, ahead.walked) < maxReach &&
    back.path.length + ahead.path.length < outside + 2
  ) {
    const isBack = back.walked <= ahead.walked;
    const [grown, other] = isBack ? [back, ahead] : [ahead, back];
    const from = grown.path[grown.path.length - 1]!;
    const to = isBack ? from.prev : from.next;
    grown.path.push(to);
    grown.walked += dist(from.pt, to.pt);
    if ((isBack ? to : from).isFold) continue;
    for (let k = 1; k < other.path.length; k++) {
      const near = other.path[k - 1]!;
      const far = other.path[k]!;
      if ((isBack ? near : far).isFold) continue;
      const pt = segmentSegmentIntersection(from.pt, to.pt, near.pt, far.pt);
      if (pt) return { pt, before: isBack ? to : far, after: isBack ? far : to };
    }
  }
  return null;
}

/** One point for a whole fold, less the nodes on either side that overshoot it. */
function shrinkFold(first: PathNode, last: PathNode): Cut {
  const pt = lerp(first.pt, last.pt, 0.5);
  const overshoots = (node: PathNode, farther: PathNode): boolean =>
    dot(sub(pt, node.pt), sub(node.pt, farther.pt)) < 0 && dist(pt, node.pt) < dist(first.pt, last.pt);
  let before = first.prev;
  let after = last.next;
  while (before !== after && overshoots(before, before.prev)) before = before.prev;
  while (after !== before && overshoots(after, after.next)) after = after.next;
  return { pt, before, after };
}

/** Put a cut on the path in place of the nodes between its sides; returns how many nodes it replaced. */
function spliceCut({ pt, before, after }: Cut): number {
  const node: PathNode = { pt, isFold: false, prev: before, next: after, replacedBy: null };
  let replaced = 0;
  for (let old = before.next; old !== after; old = old.next) {
    old.replacedBy = node;
    replaced++;
  }
  before.next = node;
  after.prev = node;
  return replaced;
}

function survivorOf(node: PathNode): PathNode {
  let survivor = node;
  while (survivor.replacedBy) survivor = survivor.replacedBy;
  return survivor;
}

/** Cut each fold of a closed path off where the paths beside it cross within `maxReach`, or else down to one point. */
export function cutFolds(path: FoldedPath, maxReach: number): CutPath {
  const { points } = path;
  const nodes = linkPath(path);
  let remaining = nodes.length;

  for (const node of nodes) {
    if (!node.isFold || node.replacedBy) continue;
    let first = node;
    let last = node.next;
    let size = 2;
    for (; last.isFold && last !== node; size++) last = last.next;
    for (; first.prev.isFold && first.prev !== last; size++) first = first.prev;
    if (size >= remaining) {
      const middle = scale(points.reduce(add), 1 / points.length);
      return { points: [middle], indexOf: points.map(() => 0) };
    }
    const cut = findCrossing(first, last, remaining - size, maxReach) ?? shrinkFold(first, last);
    remaining += 1 - spliceCut(cut);
  }

  const out: Vec2[] = [];
  const indices = new Map<PathNode, number>();
  if (nodes.length > 0) {
    const start = survivorOf(nodes[0]!);
    let node = start;
    do {
      indices.set(node, out.push(node.pt) - 1);
      node = node.next;
    } while (node !== start);
  }
  return { points: out, indexOf: nodes.map((node) => indices.get(survivorOf(node))!) };
}
