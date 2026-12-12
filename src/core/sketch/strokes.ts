import {
  closestPointOnSegment,
  dist,
  pointToSegmentDistance,
  segmentSegmentIntersection,
} from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { SketchStroke } from "./types.ts";

/** Bends shallower than this share of a stroke's end-to-end length are hand shake, not shape. */
const STRAIGHT_RATIO = 0.1;
/** Bends kept in a curved stroke stand out at least this far, as a share of its length. */
const BEND_RATIO = 0.04;
/** A path back to its own start is a loop only when it is this many merge distances long. */
const MIN_LOOP_TOLERANCES = 4;
/** A loose end past a crossing is a drawing slip when shorter than this many merge distances. */
const OVERHANG_TOLERANCES = 2;
const TOUCH_EPS = 1e-7;

type Path = readonly Vec2[];

/** A place on a path: `at` grows along it, one unit per segment. */
interface PathSpot {
  readonly at: number;
  readonly point: Vec2;
  readonly distance: number;
}

interface PathSplit {
  readonly at: number;
  readonly junction: Vec2;
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

function pathLength(path: Path): number {
  return path.slice(1).reduce((sum, p, i) => sum + dist(path[i]!, p), 0);
}

function nearestSpot(path: Path, p: Vec2): PathSpot {
  let best: PathSpot = { at: 0, point: path[0]!, distance: dist(path[0]!, p) };
  for (let i = 0; i + 1 < path.length; i++) {
    const [a, b] = [path[i]!, path[i + 1]!];
    const point = closestPointOnSegment(p, a, b);
    const distance = dist(point, p);
    if (distance < best.distance) {
      best = { at: i + (samePoint(a, b) ? 0 : dist(a, point) / dist(a, b)), point, distance };
    }
  }
  return best;
}

/** Ramer-Douglas-Peucker: the fewest points of `path` that stay within `tolerance` of it. */
function reducePath(path: Path, tolerance: number): Vec2[] {
  const [first, last] = [path[0]!, path.at(-1)!];
  let farthest = 0;
  let farthestDistance = tolerance;
  for (let i = 1; i < path.length - 1; i++) {
    const d = pointToSegmentDistance(path[i]!, first, last);
    if (d > farthestDistance) {
      farthest = i;
      farthestDistance = d;
    }
  }
  return farthest === 0
    ? [first, last]
    : [...reducePath(path.slice(0, farthest + 1), tolerance).slice(0, -1), ...reducePath(path.slice(farthest), tolerance)];
}

function isNearlyStraight(path: Path): boolean {
  const [first, last] = [path[0]!, path.at(-1)!];
  const reach = STRAIGHT_RATIO * dist(first, last);
  return path.every((p) => pointToSegmentDistance(p, first, last) <= reach);
}

function simplifyPath(path: Path, tolerance: number): Vec2[] {
  if (isNearlyStraight(path)) {
    return [path[0]!, path.at(-1)!];
  }
  return reducePath(path, Math.max(BEND_RATIO * pathLength(path), tolerance / 2));
}

function crossingPoints(path: Path, other: Path): Vec2[] {
  const points: Vec2[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    for (let j = 0; j + 1 < other.length; j++) {
      const p = segmentSegmentIntersection(path[i]!, path[i + 1]!, other[j]!, other[j + 1]!);
      if (p !== null) {
        points.push(p);
      }
    }
  }
  return points;
}

/** `path` cut at `splits`, each piece ending exactly on the junctions; bends right next to one are dropped. */
function splitPath(path: Path, splits: readonly PathSplit[], tolerance: number): Vec2[][] {
  const sorted = [...splits].sort((a, b) => a.at - b.at);
  return sorted.slice(1).flatMap((end, i) => {
    const start = sorted[i]!;
    const bends = path.filter(
      (p, at) => at > start.at && at < end.at && dist(p, start.junction) > tolerance && dist(p, end.junction) > tolerance,
    );
    const piece = [start.junction, ...bends, end.junction];
    if (!samePoint(start.junction, end.junction)) {
      return [piece];
    }
    const isLoop = bends.length >= 2 && pathLength(piece) >= MIN_LOOP_TOLERANCES * tolerance;
    return isLoop ? [piece] : [];
  });
}

/** `pieces` of one path without a short first or last piece that hangs loose, touching none of `others`. */
function withoutOverhangs(pieces: readonly Vec2[][], others: readonly Path[], tolerance: number): readonly Vec2[][] {
  const isLoose = (end: Vec2): boolean => !others.some((path) => samePoint(path[0]!, end) || samePoint(path.at(-1)!, end));
  const isOverhang = (piece: Path, end: Vec2): boolean =>
    pathLength(piece) < OVERHANG_TOLERANCES * tolerance && isLoose(end);
  return pieces.filter(
    (piece, i) =>
      pieces.length === 1 ||
      !((i === 0 && isOverhang(piece, piece[0]!)) || (i === pieces.length - 1 && isOverhang(piece, piece.at(-1)!))),
  );
}

function isSameEdge(a: Path, b: Path, tolerance: number): boolean {
  const [a0, a1, b0, b1] = [a[0]!, a.at(-1)!, b[0]!, b.at(-1)!];
  const sameEnds = (samePoint(a0, b0) && samePoint(a1, b1)) || (samePoint(a0, b1) && samePoint(a1, b0));
  const follows = (p: Path, q: Path): boolean => p.every((v) => nearestSpot(q, v).distance <= tolerance);
  return sameEnds && follows(a, b) && follows(b, a);
}

/** Whether two strokes touch anywhere but at a junction they share. */
function strokesCollide(a: Path, b: Path): boolean {
  const shared = [a[0]!, a.at(-1)!].filter((p) => samePoint(p, b[0]!) || samePoint(p, b.at(-1)!));
  const touches = [
    ...crossingPoints(a, b),
    ...a.filter((p) => nearestSpot(b, p).distance <= TOUCH_EPS),
    ...b.filter((p) => nearestSpot(a, p).distance <= TOUCH_EPS),
  ];
  return touches.some((p) => !shared.some((s) => dist(s, p) <= TOUCH_EPS * (1 + Math.hypot(p.x, p.y))));
}

/**
 * Add a drawn path (Kaplan & Cohen 3.1), splitting strokes where they meet and joining ends within
 * `tolerance`. Returns `strokes` itself when nothing is left to add; throws when it runs too close to one.
 */
export function addSketchStroke(
  strokes: readonly SketchStroke[],
  drawn: readonly Vec2[],
  tolerance: number,
): readonly SketchStroke[] {
  if (drawn.length < 2 || drawn.every((p) => dist(p, drawn[0]!) <= tolerance)) {
    return strokes;
  }
  const path = simplifyPath(drawn, tolerance);

  const junctions: Vec2[] = [];
  for (const { points } of strokes) {
    for (const end of [points[0]!, points.at(-1)!]) {
      if (!junctions.some((j) => samePoint(j, end))) {
        junctions.push(end);
      }
    }
  }
  const existingJunctions = [...junctions];
  const nearJunction = (p: Vec2): Vec2 | null => {
    const near = junctions.filter((j) => dist(j, p) <= tolerance).sort((a, b) => dist(a, p) - dist(b, p));
    return near[0] ?? null;
  };
  const strokeSplits: PathSplit[][] = strokes.map(() => []);
  /** The junction at `p`, made on the spot if there is none, splitting the strokes it lands on. */
  const joinAt = (p: Vec2, hitStrokes: readonly number[]): Vec2 => {
    let junction = nearJunction(p);
    if (junction === null) {
      junction = p;
      junctions.push(p);
    }
    for (const i of hitStrokes) {
      const { points } = strokes[i]!;
      const known = strokeSplits[i]!.some((s) => samePoint(s.junction, junction));
      if (!known && !samePoint(junction, points[0]!) && !samePoint(junction, points.at(-1)!)) {
        strokeSplits[i]!.push({ at: nearestSpot(points, junction).at, junction });
      }
    }
    return junction;
  };

  const pathSplits: PathSplit[] = [0, path.length - 1].map((at) => {
    const end = path[at]!;
    if (nearJunction(end) !== null) {
      return { at, junction: joinAt(end, []) };
    }
    const spots = strokes
      .map(({ points }, i) => ({ i, spot: nearestSpot(points, end) }))
      .filter(({ spot }) => spot.distance <= tolerance)
      .sort((a, b) => a.spot.distance - b.spot.distance);
    const hit = spots[0];
    return { at, junction: hit ? joinAt(hit.spot.point, [hit.i]) : joinAt(end, []) };
  });
  for (const junction of existingJunctions) {
    const spot = nearestSpot(path, junction);
    if (spot.distance <= tolerance) {
      pathSplits.push({ at: spot.at, junction });
    }
  }
  strokes.forEach(({ points }, i) => {
    for (const p of crossingPoints(path, points)) {
      pathSplits.push({ at: nearestSpot(path, p).at, junction: joinAt(p, [i]) });
    }
  });
  for (let i = 0; i + 1 < path.length; i++) {
    for (let j = i + 2; j + 1 < path.length; j++) {
      const p = segmentSegmentIntersection(path[i]!, path[i + 1]!, path[j]!, path[j + 1]!);
      if (p !== null) {
        const junction = joinAt(p, []);
        for (const k of [i, j]) {
          pathSplits.push({ at: k + dist(path[k]!, p) / dist(path[k]!, path[k + 1]!), junction });
        }
      }
    }
  }

  const pathPieces = splitPath(path, pathSplits, tolerance);
  // Splitting can drop the bends that kept two strokes apart, leaving the same edge twice.
  const untouched = strokes.filter((_, i) => strokeSplits[i]!.length === 0);
  const kept: SketchStroke[] = [];
  strokes.forEach((stroke, i) => {
    const splits = strokeSplits[i]!;
    if (splits.length === 0) {
      kept.push(stroke);
      return;
    }
    const { points } = stroke;
    const atEnds = [
      { at: 0, junction: points[0]! },
      { at: points.length - 1, junction: points.at(-1)! },
    ];
    const otherPaths = strokes.filter((other) => other !== stroke).map((other) => other.points);
    const pieces = splitPath(points, [...atEnds, ...splits], tolerance);
    for (const piece of withoutOverhangs(pieces, [...otherPaths, ...pathPieces], tolerance)) {
      if (![...untouched, ...kept].some((other) => isSameEdge(piece, other.points, tolerance))) {
        kept.push({ ...stroke, points: piece });
      }
    }
  });
  const added: SketchStroke[] = [];
  const keptPaths = kept.map(({ points }) => points);
  for (const piece of withoutOverhangs(pathPieces, keptPaths, tolerance)) {
    const others = [...kept, ...added].map(({ points }) => points);
    const straight = [piece[0]!, piece.at(-1)!];
    const canStraighten =
      piece.length > 2 && isNearlyStraight(piece) && !others.some((other) => strokesCollide(straight, other));
    const points = canStraighten ? straight : piece;
    if (!others.some((other) => isSameEdge(points, other, tolerance))) {
      added.push({ points });
    }
  }
  if (added.length === 0) {
    return strokes;
  }

  const result = [...kept, ...added];
  const changed = result.filter((stroke) => !strokes.includes(stroke));
  for (const stroke of changed) {
    if (result.some((other) => other !== stroke && strokesCollide(stroke.points, other.points))) {
      throw new Error("Stroke runs too close to another one; leave more room between them");
    }
  }
  return result;
}

/** Index of the stroke nearest to `p` within `maxDistance`, or null. */
export function findSketchStrokeAt(strokes: readonly SketchStroke[], p: Vec2, maxDistance: number): number | null {
  let best: number | null = null;
  let bestDistance = maxDistance;
  strokes.forEach(({ points }, i) => {
    const { distance } = nearestSpot(points, p);
    if (distance <= bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}
