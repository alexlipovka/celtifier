import { add, clamp, cross, dist, dot, normalize, perp, rotate, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { DEFAULT_MITER_LIMIT } from "../style/index.ts";
import type { CornerJoin } from "../style/index.ts";

/** The path on one side of a corner, with `tan` and `norm` along travel. */
export interface CornerSide {
  readonly tan: Vec2;
  readonly norm: Vec2;
  /** Signed curvature along travel, positive where the path turns toward `norm`; straight when omitted. */
  readonly curvature?: number;
}

/** A stroke edge running on from the corner: a circle, or a line when `curvature` is 0. */
interface Edge {
  readonly start: Vec2;
  readonly dir: Vec2;
  readonly curvature: number;
}

/** Turns gentler than this belong to a flattened curve; sharper ones are corners. */
const MIN_CORNER_COS = Math.cos(Math.PI / 6);

/** How much longer than the next a chord of the same flattened curve can be. */
const MAX_CHORD_RATIO = 3;

const square = (v: number): number => v * v;

export function isCornerTurn(before: Vec2, after: Vec2): boolean {
  return dot(before, after) < MIN_CORNER_COS;
}

/**
 * Direction and signed curvature of a curve where it leaves a corner, from its flattened points: `pointAt(0)` is the
 * corner and higher numbers lead away. The first chord alone points where the curve does halfway along it, not at the corner.
 */
export function leaveCorner(pointAt: (k: number) => Vec2 | undefined): { readonly dir: Vec2; readonly curvature: number } {
  const points = [pointAt(0)!, pointAt(1)!];
  const firstDir = normalize(sub(points[1]!, points[0]!));
  // Heading relative to the first chord, at the middle of each chord.
  const headings = [{ at: dist(points[0]!, points[1]!) / 2, angle: 0 }];
  let walked = 2 * headings[0]!.at;
  let dir = firstDir;
  for (let k = 2; k <= 3; k++) {
    const [from, to] = [points[k - 1]!, pointAt(k)];
    if (!to) break;
    const nextDir = normalize(sub(to, from));
    if (isCornerTurn(dir, nextDir)) break;
    const length = dist(from, to);
    // Flattening spaces points evenly along a curve, so a far longer chord is a straight run up to it.
    if (walked > MAX_CHORD_RATIO * (k - 1) * length) break;
    const angle = headings.at(-1)!.angle + Math.asin(clamp(cross(dir, nextDir), -1, 1));
    headings.push({ at: walked + length / 2, angle });
    points.push(to);
    walked += length;
    dir = nextDir;
  }
  const [first, second, third] = headings;
  if (!second) return { dir: firstDir, curvature: 0 };
  const slope = second.angle / (second.at - first!.at);
  let curvature = slope;
  let back = -slope * first!.at;
  if (third) {
    const bend = ((third.angle - second.angle) / (third.at - second.at) - slope) / (third.at - first!.at);
    const extrapolated = slope - bend * (first!.at + second.at);
    // Curvature that changes sign before the corner is past what three chords can tell.
    if (extrapolated * slope > 0 && Math.abs(extrapolated) < 3 * Math.abs(slope)) {
      curvature = extrapolated;
      back += bend * first!.at * second.at;
    }
  }
  return { dir: rotate(firstDir, back), curvature };
}

/** Where two edges meet nearest to `corner`, or null when they never do. */
function meetEdges(a: Edge, b: Edge, corner: Vec2): Vec2 | null {
  if (a.curvature === 0) return b.curvature === 0 ? null : meetEdges(b, a, corner);
  const center = add(a.start, scale(perp(a.dir), 1 / a.curvature));
  const radius = Math.abs(1 / a.curvature);
  let foot: Vec2;
  let along: Vec2;
  let halfChordSq: number;
  if (b.curvature === 0) {
    foot = add(b.start, scale(b.dir, dot(sub(center, b.start), b.dir)));
    along = b.dir;
    halfChordSq = square(radius) - square(dist(foot, center));
  } else {
    const otherCenter = add(b.start, scale(perp(b.dir), 1 / b.curvature));
    const apart = dist(center, otherCenter);
    if (apart < 1e-9) return null;
    const axis = scale(sub(otherCenter, center), 1 / apart);
    const toFoot = (square(apart) + square(radius) - square(1 / b.curvature)) / (2 * apart);
    foot = add(center, scale(axis, toFoot));
    along = perp(axis);
    halfChordSq = square(radius) - square(toFoot);
  }
  if (halfChordSq < 0) return null;
  const halfChord = Math.sqrt(halfChordSq);
  const [p, q] = [add(foot, scale(along, halfChord)), sub(foot, scale(along, halfChord))];
  return dist(p, corner) <= dist(q, corner) ? p : q;
}

/** Points along `edge` from its start to `end`, both included; null when `end` lies behind the start. */
function traceEdge({ start, dir, curvature }: Edge, end: Vec2, stepAngle: (radius: number) => number): Vec2[] | null {
  const chord = sub(end, start);
  if (dot(chord, dir) <= 0) return null;
  if (curvature === 0) return [start, end];
  const center = add(start, scale(perp(dir), 1 / curvature));
  const spoke = sub(start, center);
  const sweep = 2 * Math.atan2(cross(dir, chord), dot(dir, chord));
  const steps = clamp(Math.ceil(Math.abs(sweep) / stepAngle(1 / Math.abs(curvature))), 1, 24);
  return Array.from({ length: steps + 1 }, (_, k) => (k === steps ? end : add(center, rotate(spoke, (sweep * k) / steps))));
}

/** The start of `points` up to where it crosses the line through `origin` square to `dir`. */
function clipPast(points: readonly Vec2[], origin: Vec2, dir: Vec2): Vec2[] {
  const past = points.map((p) => dot(sub(p, origin), dir));
  const end = past.findIndex((d) => d > 0);
  if (end < 0) return [...points];
  if (end === 0) return [points[0]!];
  const [a, b] = [points[end - 1]!, points[end]!];
  const t = past[end - 1]! / (past[end - 1]! - past[end]!);
  return [...points.slice(0, end), add(a, scale(sub(b, a), t))];
}

/** The arcs join of the SVG strokes specification; null when its edges never meet. */
function buildArcsCorner(
  corner: Vec2,
  before: CornerSide,
  after: CornerSide,
  offset: number,
  outward: Vec2,
  maxReach: number,
  stepAngle: (radius: number) => number,
): Vec2[] | null {
  const edgeCurvature = ({ curvature = 0 }: CornerSide): number => {
    const shrink = 1 - curvature * offset;
    const onEdge = curvature / shrink;
    return shrink <= 0.05 || Math.abs(onEdge * offset) < 1e-4 ? 0 : onEdge;
  };
  const edgeIn: Edge = { start: add(corner, scale(before.norm, offset)), dir: before.tan, curvature: edgeCurvature(before) };
  const edgeOut: Edge = { start: add(corner, scale(after.norm, offset)), dir: scale(after.tan, -1), curvature: -edgeCurvature(after) };
  const tip = meetEdges(edgeIn, edgeOut, corner);
  const pathIn = tip && traceEdge(edgeIn, tip, stepAngle);
  const pathOut = tip && traceEdge(edgeOut, tip, stepAngle);
  if (!pathIn || !pathOut) return null;

  // The limit is measured along the arc that leaves the corner along its bisector and ends at the tip.
  const toTip = sub(tip, corner);
  const lean = Math.atan2(cross(outward, toTip), dot(outward, toTip));
  const chord = Math.hypot(toTip.x, toTip.y);
  const isStraight = Math.abs(lean) < 1e-6;
  const length = isStraight ? chord : (chord * lean) / Math.sin(lean);
  if (length <= maxReach) {
    return [...pathIn.slice(1), ...pathOut.slice(1, -1).reverse()];
  }
  const turn = (2 * lean * maxReach) / length;
  const reach = isStraight ? maxReach : (2 * maxReach * Math.sin(turn / 2)) / turn;
  const clipAt = add(corner, scale(rotate(outward, turn / 2), reach));
  const clipDir = rotate(outward, turn);
  return [...clipPast(pathIn, clipAt, clipDir).slice(1), ...clipPast(pathOut, clipAt, clipDir).slice(1).reverse()];
}

/**
 * Points that fill the gap between the offsets on the outside of a corner, in order of travel and without the offsets
 * themselves. A miter longer than `miterLimit` times the width becomes a bevel, or is cut there by `miter-clip` and `arcs`.
 */
export function buildOuterCorner(
  corner: Vec2,
  before: CornerSide,
  after: CornerSide,
  offset: number,
  cornerJoin: CornerJoin,
  chordTolerance: number,
  miterLimit: number = DEFAULT_MITER_LIMIT,
): Vec2[] {
  const radius = Math.abs(offset);
  if (cornerJoin === "bevel" || radius <= 1e-9) {
    return [];
  }
  const cosTheta = clamp(dot(before.tan, after.tan), -1, 1);
  const turnAngle = Math.acos(cosTheta);
  const stepAngle = (r: number): number => Math.max(0.05, 2 * Math.acos(clamp(1 - chordTolerance / r, -1, 1)));
  const spoke = scale(before.norm, offset);
  const spokeAt = (share: number): Vec2 => rotate(spoke, -Math.sign(offset) * share * turnAngle);

  if (cornerJoin === "round") {
    const steps = clamp(Math.ceil(turnAngle / stepAngle(radius)), 2, 24);
    return Array.from({ length: steps - 1 }, (_, k) => add(corner, spokeAt((k + 1) / steps)));
  }

  const outward = scale(spokeAt(0.5), 1 / radius);
  if (cornerJoin === "arcs" && (before.curvature || after.curvature)) {
    const arcs = buildArcsCorner(corner, before, after, offset, outward, miterLimit * radius, stepAngle);
    if (arcs) return arcs;
  }
  const miterFactor = cosTheta > -1 + 1e-9 ? 1 / Math.cos(turnAngle * 0.5) : Infinity;
  if (miterFactor <= miterLimit) {
    return [add(corner, scale(add(before.norm, after.norm), offset / (1 + cosTheta)))];
  }
  if (cornerJoin === "miter") {
    return [];
  }
  const run = (radius * (miterLimit - Math.cos(turnAngle / 2))) / Math.sin(turnAngle / 2);
  return [
    add(corner, add(spoke, scale(before.tan, run))),
    add(corner, sub(scale(after.norm, offset), scale(after.tan, run))),
  ];
}
