import { dist, dot, lerp, segmentSegmentIntersection, sub } from "../math/index.ts";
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

/** The point that replaces a fold, and the points on either side of it that stay. */
interface Cut {
  readonly pt: Vec2;
  readonly before: number;
  readonly after: number;
}

/**
 * Cut each fold of a closed path off where the path into it crosses the path out of it, leaving a single turn.
 * A fold whose sides do not cross within `maxReach` shrinks to one point.
 */
export function cutFolds({ points, folds }: FoldedPath, maxReach: number): CutPath {
  const count = points.length;
  const pts = [...points];
  const isFold = [...folds];
  const next = points.map((_, i) => (i + 1) % count);
  const prev = points.map((_, i) => (i - 1 + count) % count);
  /** The cut that replaced each point, or the point itself. */
  const keptAs = points.map((_, i) => i);

  let remaining = count;

  /** The nearest crossing of the paths leading away from a fold of `size` points. */
  const findCrossing = (first: number, last: number, size: number): Cut | null => {
    const back = { path: [first], walked: 0 };
    const on = { path: [last], walked: 0 };
    while (Math.min(back.walked, on.walked) < maxReach && size - 2 + back.path.length + on.path.length < remaining) {
      const isBack = back.walked <= on.walked;
      const [grown, other] = isBack ? [back, on] : [on, back];
      const from = grown.path[grown.path.length - 1]!;
      const to = isBack ? prev[from]! : next[from]!;
      grown.path.push(to);
      grown.walked += dist(pts[from]!, pts[to]!);
      if (isFold[isBack ? to : from]) continue;
      for (let k = 1; k < other.path.length; k++) {
        const near = other.path[k - 1]!;
        const far = other.path[k]!;
        if (isFold[isBack ? near : far]) continue;
        const pt = segmentSegmentIntersection(pts[from]!, pts[to]!, pts[near]!, pts[far]!);
        if (pt) return { pt, before: isBack ? to : far, after: isBack ? far : to };
      }
    }
    return null;
  };

  /** One point for a whole fold, less the points on either side that overshoot it. */
  const shrink = (first: number, last: number): Cut => {
    const pt = lerp(pts[first]!, pts[last]!, 0.5);
    const overshoots = (i: number, farther: number): boolean =>
      dot(sub(pt, pts[i]!), sub(pts[i]!, pts[farther]!)) < 0 && dist(pt, pts[i]!) < dist(pts[first]!, pts[last]!);
    let before = prev[first]!;
    let after = next[last]!;
    while (before !== after && overshoots(before, prev[before]!)) before = prev[before]!;
    while (after !== before && overshoots(after, next[after]!)) after = next[after]!;
    return { pt, before, after };
  };

  for (let i = 0; i < count; i++) {
    if (!isFold[i] || keptAs[i] !== i) continue;
    let first = i;
    let last = next[i]!;
    let size = 2;
    for (; isFold[last] && last !== i; size++) last = next[last]!;
    for (; isFold[prev[first]!] && prev[first] !== last; size++) first = prev[first]!;
    const { pt, before, after } = findCrossing(first, last, size) ?? shrink(first, last);
    const cut = pts.push(pt) - 1;
    for (let k = next[before]!; k !== after; k = next[k]!) {
      keptAs[k] = cut;
      remaining--;
    }
    remaining++;
    keptAs.push(cut);
    isFold.push(false);
    next.push(after);
    prev.push(before);
    next[before] = cut;
    prev[after] = cut;
  }

  const resolve = (i: number): number => (keptAs[i] === i ? i : resolve(keptAs[i]!));
  const out: Vec2[] = [];
  const outIndex = new Array<number>(pts.length);
  if (count > 0) {
    const start = resolve(0);
    let i = start;
    do {
      outIndex[i] = out.push(pts[i]!) - 1;
      i = next[i]!;
    } while (i !== start);
  }
  return { points: out, indexOf: points.map((_, i) => outIndex[resolve(i)]!) };
}
