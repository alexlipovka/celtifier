import type { KnotTopology, Strand, StrandStep } from "../knot/index.ts";
import {
  add,
  approxCubicBezierLength,
  clamp,
  cross,
  dist,
  dot,
  evalCubicBezier,
  len,
  lerp,
  lineLineIntersection,
  neg,
  normalize,
  perp,
  pointInPolygon,
  pointToSegmentDistance,
  scale,
  splitCubicBezier,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh, TurnPosition, Vertex } from "../mesh/index.ts";
import { hasAutoCrossingAngles, resolveRibbonParams } from "./params.ts";
import { estimatePassScales, getStrandWidths, taperSegments } from "./strandWidths.ts";
import type { StrandWidths } from "./strandWidths.ts";
import { isInHalfPlane, nearestAllowedTurnPoint } from "./turnRegion.ts";
import type { HalfPlane, TurnFrame } from "./turnRegion.ts";
import type { CornerStyle, RibbonParams, StrandCurve, VertexCornerStyle } from "./types.ts";

const HANDLE_SCALE = Math.SQRT1_2;
/** Farthest a vertex corner sits from its vertex, relative to the inset of the strand from the walls. */
const MAX_CORNER_REACH_RATIO = 2.5;
const SHARP_HANDLE_SCALE = 0.2;
const PIKE_HANDLE_SCALE = 0.6;
const PIKE_FORWARD_WEIGHT = 0.25;
const PINCHED_HANDLE_SCALE = 0.9;
/** Pike/pinched cusp reach from the vertex, relative to the inset corner point's. */
const CUSP_REACH_RATIO = 0.5;
const WALL_CLAMP_FACTOR = 0.4;
const STRAIGHT_CLAMP_FACTOR = 0.35;
/** Least offset of a link's threads from the middle of the edge, relative to its length: halfway to either end. */
const LINK_SPREAD_FACTOR = 0.25;
/** Sagitta of a quarter circle relative to its chord. */
export const ARC_SAGITTA_RATIO = (Math.SQRT2 - 1) / 2;
const PARALLEL_EPS = 1e-6;
const CORNER_MARGIN_RATIO = 1e-6;
const CLAMP_BISECTION_STEPS = 40;
// Caps arc handles at a 240 degree arc so near-reversing tangents cannot blow up.
const MIN_ARC_HALF_COS_SQ = 0.25;
/** A moved turn stays this far short of the tip of a wall corner beside it, relative to its edge's length. */
const CORNER_STANDOFF_RATIO = 0.02;
/** Tangent of 22.5 degrees: outside its face, a moved turn keeps an arc to a corner tip within 135 degrees. */
const MAX_ARC_RUN_RATIO = Math.SQRT2 - 1;
/** In edge lengths: far beyond any allowed point, and small enough that distances from it do not overflow. */
const MAX_TURN_POSITION_REACH = 1e6;
/** Neither smoothing nor automatic angles may make two strands cross at a shallower angle than this. */
const MIN_CROSSING_ANGLE_RAD = Math.PI / 6;

/** Runs turning less than about a degree are near parallel and stay a curve. */
const MIN_BEND_SIN = 0.02;
/** Shortest straight run beside a crossing, relative to the step's chord; in manual mode, beside walls and uncrossed edges too. */
const MIN_RUN_RATIO = 0.05;
/** Shortest run along a wall or uncrossed edge in automatic mode, relative to the ribbon's inset from it. */
const MIN_TURN_RUN_RATIO = 0.2;
/** Run along a wall, relative to the ribbon width, given to a strand that would meet it too late. More crowds wide ribbons at the crossing. */
const AIMED_TURN_RUN_RATIO = 0.35;

interface TransitionTangents {
  readonly tIn: Vec2;
  readonly tOut: Vec2;
  readonly inScale: number;
  readonly outScale: number;
  /** A tip that a curve runs straight into, from wherever its other end sends it; the tangents only stand in for that. */
  readonly isAimed?: boolean;
}

interface CrossingPass {
  /** Angle of the strand's tangent off the edge: 0 runs along the edge, PI/2 straight across it. */
  readonly lean: number;
  readonly handleScale: number;
}

/** One end of a step that may bend; `tangent` points along travel. */
interface RunEnd {
  readonly point: Vec2;
  readonly tangent: Vec2;
  readonly minRun: number;
}

interface AnchorTriple {
  readonly prev: Vec2;
  readonly curr: Vec2;
  readonly next: Vec2;
}

function weaveAngleRad(params: RibbonParams): number {
  return (params.weaveAngleDeg * Math.PI) / 180;
}

function halfSeparation(params: RibbonParams, widthScale: number): number {
  return (params.ribbonWidth * widthScale + params.crossingGap) / 2;
}

function getEdgeFrame(
  mesh: HalfEdgeMesh,
  halfEdgeId: string,
): { edgeDir: Vec2; inNormal: Vec2; outNormal: Vec2; edgeLen: number } {
  const he = mesh.requireHalfEdge(halfEdgeId);
  const origin = mesh.requireVertex(he.origin);
  const dest = mesh.getHalfEdgeDest(he.id);
  const edgeVec = sub(dest, origin);
  const edgeLen = len(edgeVec);
  const edgeDir = normalize(edgeVec);
  const inNormal = perp(edgeDir);
  const outNormal = neg(inNormal);
  return { edgeDir, inNormal, outNormal, edgeLen };
}

function computeCrossTangents(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  { lean, handleScale }: CrossingPass,
): TransitionTangents {
  const { edgeDir, outNormal } = getEdgeFrame(mesh, step.targetHalfEdgeId);
  const tangent = normalize(
    add(
      scale(edgeDir, step.dir * Math.cos(lean)),
      scale(outNormal, Math.sin(lean)),
    ),
  );
  return {
    tIn: tangent,
    tOut: tangent,
    inScale: handleScale,
    outScale: handleScale,
  };
}

/** Stays at the weave angle when `direction` is zero. */
function blendedLeanAngle(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  direction: Vec2,
  thetaRad: number,
  turnRatio: number,
): number {
  if (len(direction) <= 1e-12) {
    return thetaRad;
  }
  const { edgeDir, outNormal } = getEdgeFrame(mesh, step.targetHalfEdgeId);
  const targetLean = Math.atan2(dot(direction, outNormal), step.dir * dot(direction, edgeDir));
  return thetaRad + turnRatio * (targetLean - thetaRad);
}

/** 1 where the strand passes straight through `curr`, falling to 0 where it reverses there. */
function cornerDamping({ prev, curr, next }: AnchorTriple): number {
  return (dot(normalize(sub(next, curr)), normalize(sub(curr, prev))) + 1) / 2;
}

/**
 * Direction through the middles of the neighbouring crossings, else of the neighbouring uncrossed edges; zero between
 * two walls. Skipping the rest puts the bend at the edge where the strand really turns.
 */
function directionThroughNeighbours(mesh: HalfEdgeMesh, before: StrandStep, step: StrandStep, after: StrandStep): Vec2 {
  const target = before.transition === "cross" || after.transition === "cross" ? "cross" : "straight";
  const middle = (neighbour: StrandStep): Vec2 =>
    mesh.getEdgeMidpoint((neighbour.transition === target ? neighbour : step).targetEdgeId);
  return sub(middle(after), middle(before));
}

/** Whether a strand leaving `from` along `direction` meets the wall line early enough to run along it up to `wallAnchor`. */
function meetsWallInTime(from: Vec2, direction: Vec2, wallAnchor: Vec2, wallForward: Vec2, halfSep: number): boolean {
  const toLatestBend = sub(sub(wallAnchor, scale(wallForward, halfSep * MIN_TURN_RUN_RATIO)), from);
  const sinTurn = cross(direction, wallForward);
  return cross(toLatestBend, wallForward) * sinTurn > 0 && cross(direction, toLatestBend) * sinTurn >= 0;
}

function autoLean(
  mesh: HalfEdgeMesh,
  strand: Strand,
  { anchors, shaped, scales }: StrandAnchors,
  stepIndex: number,
  params: RibbonParams,
): number {
  const { steps, closed } = strand;
  const n = steps.length;
  const step = steps[stepIndex]!;
  const after = steps[closed ? (stepIndex + 1) % n : stepIndex + 1]!;
  const hasBeforeStep = closed || stepIndex > 0;
  const before = hasBeforeStep ? steps[(stepIndex - 1 + n) % n]! : undefined;
  const target = (before?.transition === "cross" || after.transition === "cross") ? "cross" : "straight";
  const entryEdgeId = before && mesh.requireHalfEdge(before.linkedHalfEdgeId ?? before.targetHalfEdgeId).edge;
  let direction = sub(
    mesh.getEdgeMidpoint((after.transition === target ? after : step).targetEdgeId),
    mesh.getEdgeMidpoint(before?.transition === target ? entryEdgeId! : step.targetEdgeId),
  );

  const isWallBefore = before === undefined || (before.transition === "wall" && !mesh.isEdgeCut(before.targetEdgeId));
  const isWallAfter = after.transition === "wall" && !mesh.isEdgeCut(after.targetEdgeId);
  const wallIndex = closed ? (stepIndex + (isWallAfter ? 2 : 0)) % n : stepIndex + (isWallAfter ? 2 : 0);
  if (isWallAfter !== isWallBefore && !shaped[wallIndex]) {
    // Looking from the crossing to the wall, which is against the direction of travel when the wall comes first.
    const travel = isWallAfter ? 1 : -1;
    const wallHalfEdgeId = isWallAfter ? after.targetHalfEdgeId : (before?.targetHalfEdgeId ?? steps[0]!.halfEdgeId);
    const wallDir = isWallAfter ? after.dir : (before?.dir ?? steps[0]!.dir);
    const wallForward = scale(getEdgeFrame(mesh, wallHalfEdgeId).edgeDir, wallDir * travel);
    const crossing = anchors[closed ? (stepIndex + 1) % n : stepIndex + 1]!;
    const wallAnchor = anchors[wallIndex]!;
    const wallScale = scales[wallIndex]!;
    const halfSep = halfSeparation(params, wallScale);
    if (!meetsWallInTime(crossing, scale(direction, travel), wallAnchor, wallForward, halfSep)) {
      const bend = sub(wallAnchor, scale(wallForward, params.ribbonWidth * wallScale * AIMED_TURN_RUN_RATIO));
      direction = scale(sub(bend, crossing), travel);
    }
  }
  return blendedLeanAngle(mesh, step, direction, weaveAngleRad(params), 1);
}

function smoothedLean(
  mesh: HalfEdgeMesh,
  { steps, closed }: Strand,
  { anchors, stepEnds }: StrandAnchors,
  stepIndex: number,
  params: RibbonParams,
): number {
  const n = steps.length;
  const around: AnchorTriple = {
    prev: anchors[stepIndex]!,
    curr: anchors[closed ? (stepIndex + 1) % n : stepIndex + 1]!,
    next: stepEnds[closed ? (stepIndex + 1) % n : stepIndex + 1]!,
  };
  const flow = sub(around.next, around.prev);
  return blendedLeanAngle(mesh, steps[stepIndex]!, flow, weaveAngleRad(params), params.smoothing * cornerDamping(around));
}

/** Keep a crossing no shallower than the minimum or the weave angle allows: both leans drop equally, then each is clamped on its own. */
function guardCrossing(leanA: number, leanB: number, thetaRad: number): readonly [number, number] {
  // The strands lean opposite ways, so the angle facing the edge midline is PI - leanA - leanB.
  const minAngle = Math.min(MIN_CROSSING_ANGLE_RAD, 2 * thetaRad, Math.PI - 2 * thetaRad);
  const minLean = minAngle / 2;
  const maxSum = Math.PI - minAngle;
  const excess = Math.max(0, leanA + leanB - maxSum) / 2;
  const clampLean = (lean: number): number => Math.min(maxSum - minLean, Math.max(minLean, lean - excess));
  return [clampLean(leanA), clampLean(leanB)];
}

/** Passes by the step they close; empty when every crossing keeps the weave angle. */
function adjustCrossingPasses(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  anchorsByStrand: ReadonlyMap<string, StrandAnchors>,
  params: RibbonParams,
): Map<StrandStep, CrossingPass> {
  const isAuto = hasAutoCrossingAngles(params);
  if (!isAuto && params.smoothing === 0) {
    return new Map();
  }
  const thetaRad = weaveAngleRad(params);
  const leanAt = isAuto ? autoLean : smoothedLean;
  const handleShrink = isAuto ? 1 : params.smoothing;
  const strandById = new Map(topology.strands.map((strand) => [strand.id, strand]));
  const passAt = (strandId: string, stepIndex: number): { step: StrandStep; lean: number } => {
    const strand = strandById.get(strandId)!;
    const lean = leanAt(mesh, strand, anchorsByStrand.get(strandId)!, stepIndex, params);
    return { step: strand.steps[stepIndex]!, lean };
  };

  const passes = new Map<StrandStep, CrossingPass>();
  for (const crossing of topology.crossings) {
    const over = passAt(crossing.overStrandId, crossing.overStepIndex);
    const under = passAt(crossing.underStrandId, crossing.underStepIndex);
    const [overLean, underLean] = guardCrossing(over.lean, under.lean, thetaRad);
    const leanSum = overLean + underLean;
    const crossingAngle = Math.min(leanSum, Math.PI - leanSum);
    const handleScale = 1 + handleShrink * (crossingAngle / (Math.PI / 2) - 1);
    passes.set(over.step, { lean: overLean, handleScale });
    passes.set(under.step, { lean: underLean, handleScale });
  }
  return passes;
}

function computeWallTangents(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  pPrev: Vec2,
  pCurr: Vec2,
  pNext: Vec2,
  cornerStyle: CornerStyle,
): TransitionTangents {
  const { edgeDir, inNormal, outNormal } = getEdgeFrame(mesh, step.targetHalfEdgeId);
  const wallForward = scale(edgeDir, step.dir);

  if (cornerStyle === "sharp") {
    const chordIn = sub(pCurr, pPrev);
    const chordOut = sub(pNext, pCurr);
    return {
      tIn: len(chordIn) > 1e-12 ? normalize(chordIn) : wallForward,
      tOut: len(chordOut) > 1e-12 ? normalize(chordOut) : wallForward,
      inScale: SHARP_HANDLE_SCALE,
      outScale: SHARP_HANDLE_SCALE,
      isAimed: true,
    };
  }

  if (cornerStyle === "pinched") {
    return {
      tIn: outNormal,
      tOut: inNormal,
      inScale: PINCHED_HANDLE_SCALE,
      outScale: PINCHED_HANDLE_SCALE,
    };
  }

  if (cornerStyle === "pike") {
    const forwardBias = scale(wallForward, PIKE_FORWARD_WEIGHT);
    return {
      tIn: normalize(add(outNormal, forwardBias)),
      tOut: normalize(add(inNormal, forwardBias)),
      inScale: PIKE_HANDLE_SCALE,
      outScale: PIKE_HANDLE_SCALE,
    };
  }

  return {
    tIn: wallForward,
    tOut: wallForward,
    inScale: 1,
    outScale: 1,
  };
}

function computeStraightTangents(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  pPrev: Vec2,
  pCurr: Vec2,
  pNext: Vec2,
): TransitionTangents {
  const dirIn = normalize(sub(pCurr, pPrev));
  const dirOut = normalize(sub(pNext, pCurr));
  const bisector = add(dirIn, dirOut);
  const tangent =
    len(bisector) > 1e-9
      ? normalize(bisector)
      : getEdgeFrame(mesh, step.targetHalfEdgeId).outNormal;
  return {
    tIn: tangent,
    tOut: tangent,
    inScale: 1,
    outScale: 1,
  };
}

function computeWallInsetAnchor(
  mesh: HalfEdgeMesh,
  halfEdgeId: string,
  faceId: string,
  halfSep: number,
): Vec2 {
  const he = mesh.requireHalfEdge(halfEdgeId);
  const midpoint = mesh.getEdgeMidpoint(he.edge);
  const { inNormal } = getEdgeFrame(mesh, he.id);
  const faceCentroid = mesh.getFaceCentroid(faceId);
  const centroidInwardDist = dot(sub(faceCentroid, midpoint), inNormal);
  const offset = Math.min(halfSep, Math.max(0, WALL_CLAMP_FACTOR * centroidInwardDist));
  return add(midpoint, scale(inNormal, offset));
}

function computeStepAnchor(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  prevStep: StrandStep,
  halfSep: number,
): Vec2 {
  const startHe = mesh.requireHalfEdge(step.halfEdgeId);
  const midpoint = mesh.getEdgeMidpoint(startHe.edge);

  if (prevStep.linkedHalfEdgeId !== undefined) {
    return computeLinkAnchor(mesh, prevStep.linkedHalfEdgeId, prevStep.dir, 1, halfSep);
  }

  if (prevStep.transition === "wall") {
    return computeWallInsetAnchor(mesh, startHe.id, step.faceId, halfSep);
  }

  if (prevStep.transition === "straight") {
    const { edgeDir, edgeLen } = getEdgeFrame(mesh, startHe.id);
    const offset = Math.min(halfSep, STRAIGHT_CLAMP_FACTOR * edgeLen);
    return add(midpoint, scale(edgeDir, step.dir * offset));
  }

  return midpoint;
}

/** Where the strand going along `halfEdgeId` in direction `dir` passes the linked edge; `side` is 1 coming in, -1 going out. */
function computeLinkAnchor(mesh: HalfEdgeMesh, halfEdgeId: string, dir: 1 | -1, side: 1 | -1, halfSep: number): Vec2 {
  const { edgeDir, edgeLen } = getEdgeFrame(mesh, halfEdgeId);
  const offset = clamp(halfSep, LINK_SPREAD_FACTOR * edgeLen, STRAIGHT_CLAMP_FACTOR * edgeLen);
  return add(mesh.getEdgeMidpoint(mesh.requireHalfEdge(halfEdgeId).edge), scale(edgeDir, side * dir * offset));
}

/** The thread from the end of `step`, at a linked edge, to the other edge of the link; null when `step` ends at no link. */
export function buildLinkThread(
  mesh: HalfEdgeMesh,
  step: Pick<StrandStep, "targetHalfEdgeId" | "linkedHalfEdgeId" | "dir">,
  params: RibbonParams,
  widthScale: number = 1,
): CubicBezier | null {
  if (step.linkedHalfEdgeId === undefined) {
    return null;
  }
  const halfSep = halfSeparation(params, widthScale);
  return makeCubic(
    computeLinkAnchor(mesh, step.targetHalfEdgeId, step.dir, -1, halfSep),
    getEdgeFrame(mesh, step.targetHalfEdgeId).outNormal,
    1,
    computeLinkAnchor(mesh, step.linkedHalfEdgeId, step.dir, 1, halfSep),
    getEdgeFrame(mesh, step.linkedHalfEdgeId).inNormal,
    1,
    params.tension,
  );
}

function resolveVertexCornerStyle(
  mesh: HalfEdgeMesh,
  vertexId: string,
  params: RibbonParams,
): VertexCornerStyle {
  const override = mesh.getVertexCornerStyle(vertexId);
  if (override !== undefined) {
    return override;
  }
  if (params.vertexCornerStyle !== "inherit") {
    return params.vertexCornerStyle;
  }
  return params.cornerStyle === "arc" ? "round" : params.cornerStyle;
}

function resolveWallCornerStyle(mesh: HalfEdgeMesh, edgeId: string, params: RibbonParams): CornerStyle {
  if (mesh.isEdgeCut(edgeId)) {
    return "round";
  }
  const style = mesh.getEdgeCornerStyle(edgeId) ?? params.cornerStyle;
  return style === "arc" && !mesh.isBoundaryEdge(edgeId) ? "round" : style;
}

function makeCubic(
  p0: Vec2,
  t0: Vec2,
  s0: number,
  p3: Vec2,
  t3: Vec2,
  s3: number,
  tension: number,
): CubicBezier {
  const chordLen = dist(p0, p3);
  if (chordLen <= 1e-12) {
    return { p0, p1: p0, p2: p3, p3 };
  }
  const baseHandle = chordLen * tension * HANDLE_SCALE;
  return { p0, p1: add(p0, scale(t0, baseHandle * s0)), p2: sub(p3, scale(t3, baseHandle * s3)), p3 };
}

/** `curve` with the handles of its aimed ends, as long as before, in line with the handle at the other end. */
function aimTips(curve: CubicBezier, isStartAimed: boolean, isEndAimed: boolean): CubicBezier {
  if (isStartAimed === isEndAimed) {
    return curve;
  }
  const { p0, p1, p2, p3 } = curve;
  const aim = (tip: Vec2, handle: Vec2, from: Vec2): Vec2 => add(tip, scale(normalize(sub(from, tip)), dist(handle, tip)));
  return isStartAimed ? { p0, p1: aim(p0, p1, p2), p2, p3 } : { p0, p1, p2: aim(p3, p2, p1), p3 };
}

/** Line-like cubic from `p0` to `p3`; an end given a tangent leaves (or arrives) along it instead of the chord. */
function makeBevel(p0: Vec2, t0: Vec2 | null, p3: Vec2, t3: Vec2 | null): CubicBezier {
  const chordLen = dist(p0, p3);
  if (chordLen <= 1e-12) {
    return { p0, p1: p0, p2: p3, p3 };
  }
  const chordDir = scale(sub(p3, p0), 1 / chordLen);
  const h = chordLen / 3;
  return { p0, p1: add(p0, scale(t0 ?? chordDir, h)), p2: sub(p3, scale(t3 ?? chordDir, h)), p3 };
}

function makeLine(p0: Vec2, p3: Vec2): CubicBezier {
  return makeBevel(p0, null, p3, null);
}

/** Two straight runs along the tangents at `start` and `end` that bend once inside `face`, or null when no clean bend exists. */
function makeStraightRuns(start: RunEnd, end: RunEnd, face: readonly Vec2[]): readonly [CubicBezier, CubicBezier] | null {
  const sinTurn = cross(start.tangent, end.tangent);
  if (Math.abs(sinTurn) < MIN_BEND_SIN) {
    return null;
  }
  const chord = sub(end.point, start.point);
  const chordLen = len(chord);
  const runIn = cross(chord, end.tangent) / sinTurn;
  const runOut = cross(start.tangent, chord) / sinTurn;
  if (runIn < start.minRun || runOut < end.minRun || Math.max(runIn, runOut) > chordLen) {
    return null;
  }
  const bend = add(start.point, scale(start.tangent, runIn));
  if (!isStrictlyInsidePolygon(bend, face, chordLen * CORNER_MARGIN_RATIO)) {
    return null;
  }
  return [makeLine(start.point, bend), makeLine(bend, end.point)];
}

/**
 * Cubic approximation of the circular arc from `p0` to `p3` whose travel tangent at one end is
 * `tangent` (at `p0` when `tangentAtStart`, else at `p3`).
 */
function makeCircularArc(p0: Vec2, p3: Vec2, tangent: Vec2, tangentAtStart: boolean): CubicBezier {
  const chordLen = dist(p0, p3);
  if (chordLen <= 1e-12) {
    return { p0, p1: p0, p2: p3, p3 };
  }
  const chordDir = scale(sub(p3, p0), 1 / chordLen);
  const cosPhi = dot(tangent, chordDir);
  const mirrored = sub(scale(chordDir, 2 * cosPhi), tangent);
  // h = (4/3) tan(theta/4) r with theta = 2 phi, r = chord / (2 sin phi).
  const h = chordLen / (3 * Math.max(MIN_ARC_HALF_COS_SQ, (1 + cosPhi) / 2));
  const t0 = tangentAtStart ? tangent : mirrored;
  const t3 = tangentAtStart ? mirrored : tangent;
  return { p0, p1: add(p0, scale(t0, h)), p2: sub(p3, scale(t3, h)), p3 };
}

function isStrictlyInsidePolygon(p: Vec2, polygon: readonly Vec2[], margin: number): boolean {
  if (!pointInPolygon(p, polygon, 0)) {
    return false;
  }
  for (let i = 0; i < polygon.length; i++) {
    if (pointToSegmentDistance(p, polygon[i]!, polygon[(i + 1) % polygon.length]!) <= margin) {
      return false;
    }
  }
  return true;
}

interface CornerFrame {
  readonly vertex: Vertex;
  readonly u1: Vec2;
  readonly u2: Vec2;
  readonly wallForward1: Vec2;
  readonly wallForward2: Vec2;
  readonly face: readonly Vec2[];
  readonly faceCentroid: Vec2;
  readonly halfSep: number;
}

/** Intersection of the two inset wall lines, or the anchor midpoint when they are (near) parallel. */
function insetCornerPoint(frame: CornerFrame): Vec2 {
  const { u1, u2, wallForward1, wallForward2 } = frame;
  if (Math.abs(cross(wallForward1, wallForward2)) > PARALLEL_EPS) {
    const hit = lineLineIntersection(u1, add(u1, wallForward1), u2, add(u2, wallForward2), 0);
    if (hit) {
      return hit;
    }
  }
  return lerp(u1, u2, 0.5);
}

/** The point on `from -> to` nearest `to` that satisfies `accept`, given that `from` does. */
function bisectToward(from: Vec2, to: Vec2, accept: (p: Vec2) => boolean): Vec2 {
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < CLAMP_BISECTION_STEPS; k++) {
    const t = (lo + hi) / 2;
    if (accept(lerp(from, to, t))) {
      lo = t;
    } else {
      hi = t;
    }
  }
  return lerp(from, to, lo);
}

/**
 * Pull `candidate` back within the miter reach, strictly inside the face and strictly between `u1`
 * and `u2` along the walls; when no point fits that wall ordering, only the face bound is kept.
 */
function clampCornerPoint(frame: CornerFrame, candidate: Vec2): Vec2 {
  const { vertex, u1, u2, wallForward1, wallForward2, face, faceCentroid, halfSep } = frame;
  const maxReach = MAX_CORNER_REACH_RATIO * halfSep;
  const reach = dist(candidate, vertex);
  const target = reach > maxReach ? add(vertex, scale(sub(candidate, vertex), maxReach / reach)) : candidate;

  const span = dist(u1, u2);
  const margin = span * CORNER_MARGIN_RATIO;
  const isInsideFace = (p: Vec2): boolean => isStrictlyInsidePolygon(p, face, margin);
  const isValid = (p: Vec2): boolean =>
    dot(sub(p, u1), wallForward1) > margin && dot(sub(u2, p), wallForward2) > margin && isInsideFace(p);

  if (isValid(target)) {
    return target;
  }
  const validStart = [lerp(u1, u2, 0.5), faceCentroid].find(isValid);
  if (validStart) {
    return bisectToward(validStart, target, isValid);
  }
  return bisectToward(faceCentroid, target, isInsideFace);
}

function inwardBisector({ wallForward1, wallForward2 }: CornerFrame): Vec2 {
  const bisector = sub(wallForward2, wallForward1);
  return len(bisector) > PARALLEL_EPS ? normalize(bisector) : perp(wallForward1);
}

/** Where the two legs of a corner meet; for a corner drawn in one piece, where its inset wall lines do. */
function cornerTip(style: VertexCornerStyle, frame: CornerFrame, onVertex: boolean): Vec2 {
  const inset = insetCornerPoint(frame);
  if (style === "pike" || style === "pinched") {
    const reach = CUSP_REACH_RATIO * dist(inset, frame.vertex);
    return clampCornerPoint(frame, add(frame.vertex, scale(inwardBisector(frame), reach)));
  }
  return style === "sharp" && onVertex ? frame.vertex : clampCornerPoint(frame, inset);
}

function buildVertexCorner(
  style: VertexCornerStyle,
  frame: CornerFrame,
  onVertex: boolean,
  a1: Vec2,
  a1Bowed: boolean,
  a2: Vec2,
  a2Bowed: boolean,
  { tension, earReach }: RibbonParams,
): CubicBezier[] {
  const { vertex, wallForward1, wallForward2 } = frame;
  if (style === "round") {
    return [makeCubic(a1, wallForward1, 1, a2, wallForward2, 1, tension)];
  }
  if (style === "catsEar") {
    const round = makeCubic(a1, wallForward1, 1, a2, wallForward2, 1, tension);
    const side = cross(wallForward1, wallForward2) > 0 ? -1 : 1;
    return [earReach > 0 ? { ...round, ear: { vertex, side, reach: earReach } } : round];
  }
  if (style === "bevel") {
    return [makeBevel(a1, a1Bowed ? wallForward1 : null, a2, a2Bowed ? wallForward2 : null)];
  }

  const tip = cornerTip(style, frame, onVertex);
  if (style === "sharp") {
    return [
      a1Bowed ? makeCircularArc(a1, tip, wallForward1, true) : makeBevel(a1, wallForward1, tip, null),
      a2Bowed ? makeCircularArc(tip, a2, wallForward2, false) : makeBevel(tip, null, a2, wallForward2),
    ];
  }

  const bisectorIn = inwardBisector(frame);
  const tipOut = neg(bisectorIn);
  let tIn = tipOut;
  let tOut = bisectorIn;
  let tipScale = PINCHED_HANDLE_SCALE;
  if (style === "pike") {
    const forwardBias = scale(normalize(sub(a2, a1)), PIKE_FORWARD_WEIGHT);
    tIn = normalize(add(tipOut, forwardBias));
    tOut = normalize(add(bisectorIn, forwardBias));
    tipScale = PIKE_HANDLE_SCALE;
  }
  return [
    a1Bowed ? makeCircularArc(a1, tip, wallForward1, true) : makeCubic(a1, wallForward1, 1, tip, tIn, tipScale, tension),
    a2Bowed ? makeCircularArc(tip, a2, wallForward2, false) : makeCubic(tip, tOut, tipScale, a2, wallForward2, 1, tension),
  ];
}

function sharedCornerVertex(mesh: HalfEdgeMesh, step: StrandStep): Vertex {
  const startHe = mesh.requireHalfEdge(step.halfEdgeId);
  return step.dir === 1 ? mesh.getHalfEdgeDest(startHe.id) : mesh.requireVertex(startHe.origin);
}

interface StrandWalls {
  readonly isWall: (i: number) => boolean;
  readonly isCorner: (i: number) => boolean;
  readonly isBoundaryWall: (i: number) => boolean;
  readonly isBowedWall: (i: number) => boolean;
  readonly isSharpBoundaryCorner: (i: number) => boolean;
}

function classifyWalls(mesh: HalfEdgeMesh, strand: Strand, params: RibbonParams): StrandWalls {
  const { steps, closed } = strand;
  const n = steps.length;
  const stepAt = (i: number): StrandStep | undefined => {
    if (closed) {
      return steps[((i % n) + n) % n];
    }
    return i >= 0 && i < n ? steps[i] : undefined;
  };
  const isWall = (i: number): boolean => {
    const s = stepAt(i);
    if (s === undefined || s.transition !== "wall") {
      return false;
    }
    return (closed || i < n - 1) && !mesh.isEdgeCut(s.targetEdgeId);
  };
  const isCorner = (i: number): boolean => isWall(i - 1) && isWall(i);
  const isBoundaryWall = (i: number): boolean => isWall(i) && mesh.isBoundaryEdge(stepAt(i)!.targetEdgeId);
  const isBowedWall = (i: number): boolean =>
    isWall(i) && resolveWallCornerStyle(mesh, stepAt(i)!.targetEdgeId, params) === "arc";
  const isSharpBoundaryCorner = (i: number): boolean =>
    isCorner(i) &&
    isBoundaryWall(i - 1) &&
    isBoundaryWall(i) &&
    resolveVertexCornerStyle(mesh, sharedCornerVertex(mesh, stepAt(i)!).id, params) === "sharp";
  return { isWall, isCorner, isBoundaryWall, isBowedWall, isSharpBoundaryCorner };
}

/**
 * For each step of `strand`, the mesh vertex it turns around if its corner styling deliberately reaches
 * for that vertex, or null: pike and pinched cusps, sharp tips on the boundary, and arcs bowing past it.
 */
export function getReachedVertices(
  mesh: HalfEdgeMesh,
  strand: Strand,
  params?: Partial<RibbonParams>,
): (Vertex | null)[] {
  const resolved = resolveRibbonParams(params);
  const { isCorner, isBowedWall, isSharpBoundaryCorner } = classifyWalls(mesh, strand, resolved);
  return strand.steps.map((step, i) => {
    const vertex = sharedCornerVertex(mesh, step);
    const style = resolveVertexCornerStyle(mesh, vertex.id, resolved);
    const hasCusp = isCorner(i) && (style === "pike" || style === "pinched" || isSharpBoundaryCorner(i));
    return hasCusp || isBowedWall(i - 1) || isBowedWall(i) ? vertex : null;
  });
}

interface StrandAnchors {
  readonly walls: StrandWalls;
  /** insetAnchors[i] is the unbowed anchor at the start of step i; anchors[i] adds "arc" bowing. */
  readonly insetAnchors: readonly Vec2[];
  readonly anchors: readonly Vec2[];
  /** The anchors as they are while no turn is moved. */
  readonly restAnchors: readonly Vec2[];
  /** Where each step ends: the next step's anchor, except before a link, whose thread lies between the two. */
  readonly stepEnds: readonly Vec2[];
  readonly bowed: readonly boolean[];
  /** Anchors on the edge itself or with a wall corner shape of their own, which no straight run leads up to. */
  readonly shaped: readonly boolean[];
  readonly widths: StrandWidths | null;
  /** Ribbon width scale at each anchor. */
  readonly scales: readonly number[];
}

function computeRestAnchors(mesh: HalfEdgeMesh, strand: Strand, params: RibbonParams): StrandAnchors {
  const { steps, closed } = strand;
  const n = steps.length;
  const anchorCount = closed ? n : n + 1;
  const walls = classifyWalls(mesh, strand, params);
  const { isWall, isBoundaryWall, isSharpBoundaryCorner } = walls;
  const widths = getStrandWidths(mesh, strand);
  const scales = estimatePassScales(mesh, strand, widths);
  const halfSepAt = (anchor: number): number => halfSeparation(params, scales[anchor]!);
  const insetAnchors: Vec2[] = new Array<Vec2>(anchorCount);
  const anchors: Vec2[] = new Array<Vec2>(anchorCount);
  const bowed: boolean[] = new Array<boolean>(anchorCount).fill(false);
  const shaped: boolean[] = new Array<boolean>(anchorCount).fill(false);
  for (let i = 0; i < n; i++) {
    insetAnchors[i] =
      !closed && i === 0
        ? computeWallInsetAnchor(mesh, steps[0]!.halfEdgeId, steps[0]!.faceId, halfSepAt(0))
        : computeStepAnchor(mesh, steps[i]!, steps[(i - 1 + n) % n]!, halfSepAt(i));
    anchors[i] = insetAnchors[i]!;
  }
  if (!closed && n > 0) {
    insetAnchors[n] = computeWallInsetAnchor(mesh, steps[n - 1]!.targetHalfEdgeId, steps[n - 1]!.faceId, halfSepAt(n));
    anchors[n] = insetAnchors[n]!;
  }
  const wallLimit = closed ? n : n - 1;
  // Sharp tips on the boundary touch the boundary: their wall anchors stay on the edge, uninset.
  for (let i = 0; i < wallLimit; i++) {
    if (!isBoundaryWall(i)) {
      continue;
    }
    const singleBounce = !isWall(i - 1) && !isWall(i + 1);
    const onEdge = singleBounce
      ? resolveWallCornerStyle(mesh, steps[i]!.targetEdgeId, params) === "sharp"
      : isSharpBoundaryCorner(i) || isSharpBoundaryCorner(i + 1);
    if (onEdge) {
      const nextIdx = closed ? (i + 1) % n : i + 1;
      insetAnchors[nextIdx] = mesh.getEdgeMidpoint(steps[i]!.targetEdgeId);
      anchors[nextIdx] = insetAnchors[nextIdx]!;
      shaped[nextIdx] = true;
    }
  }
  for (let i = 0; i < wallLimit; i++) {
    if (!isWall(i)) {
      continue;
    }
    const step = steps[i]!;
    const nextIdx = closed ? (i + 1) % n : i + 1;
    const style = resolveWallCornerStyle(mesh, step.targetEdgeId, params);
    if (style !== "arc") {
      const inVertexCorner = isWall(i - 1) || isWall(i + 1);
      shaped[nextIdx] ||= style !== "round" && !inVertexCorner;
      continue;
    }
    const { outNormal, edgeLen } = getEdgeFrame(mesh, step.targetHalfEdgeId);
    anchors[nextIdx] = add(insetAnchors[nextIdx]!, scale(outNormal, ARC_SAGITTA_RATIO * edgeLen));
    bowed[nextIdx] = true;
    shaped[nextIdx] = true;
  }
  const stepEnds = steps.map((step, i) =>
    step.linkedHalfEdgeId !== undefined
      ? computeLinkAnchor(mesh, step.targetHalfEdgeId, step.dir, -1, halfSepAt(closed ? (i + 1) % n : i + 1))
      : anchors[closed ? (i + 1) % n : i + 1]!,
  );
  return { walls, insetAnchors, anchors, restAnchors: anchors, stepEnds, bowed, shaped, widths, scales };
}

function endAnchorIndex({ steps, closed }: Strand, stepIndex: number): number {
  return closed ? (stepIndex + 1) % steps.length : stepIndex + 1;
}

function cornerFrameAt(
  mesh: HalfEdgeMesh,
  strand: Strand,
  { insetAnchors, scales }: StrandAnchors,
  cornerStep: number,
  wallForward1: Vec2,
  wallForward2: Vec2,
  params: RibbonParams,
): CornerFrame {
  const step = strand.steps[cornerStep]!;
  const nextIdx = endAnchorIndex(strand, cornerStep);
  return {
    vertex: sharedCornerVertex(mesh, step),
    u1: insetAnchors[cornerStep]!,
    u2: insetAnchors[nextIdx]!,
    wallForward1,
    wallForward2,
    face: mesh.getFaceVertices(step.faceId),
    faceCentroid: mesh.getFaceCentroid(step.faceId),
    halfSep: Math.max(halfSeparation(params, scales[cornerStep]!), halfSeparation(params, scales[nextIdx]!)),
  };
}

function turnFrame(mesh: HalfEdgeMesh, halfEdgeId: string): TurnFrame {
  const { edgeDir, inNormal, edgeLen } = getEdgeFrame(mesh, halfEdgeId);
  return { middle: mesh.getEdgeMidpoint(mesh.requireHalfEdge(halfEdgeId).edge), edgeDir, inNormal, edgeLen };
}

/** Where `position` lies for the turn on the side of `halfEdgeId`. */
export function turnPositionToPoint(mesh: HalfEdgeMesh, halfEdgeId: string, { along, inward }: TurnPosition): Vec2 {
  const { middle, edgeDir, inNormal, edgeLen } = turnFrame(mesh, halfEdgeId);
  return add(middle, add(scale(edgeDir, along * edgeLen), scale(inNormal, inward * edgeLen)));
}

/** The position that puts the turn on the side of `halfEdgeId` at `point`. */
export function pointToTurnPosition(mesh: HalfEdgeMesh, halfEdgeId: string, point: Vec2): TurnPosition {
  const { middle, edgeDir, inNormal, edgeLen } = turnFrame(mesh, halfEdgeId);
  const offset = sub(point, middle);
  return { along: dot(offset, edgeDir) / edgeLen, inward: dot(offset, inNormal) / edgeLen };
}

/**
 * What the wall corners beside the turn that ends `wallStep` allow: short of each corner's tip along the edge, on its
 * own wall's side of the corner's bisector through the tip, and no further out than a leg can reach without hooking.
 */
function turnCornerLimits(
  mesh: HalfEdgeMesh,
  strand: Strand,
  rest: StrandAnchors,
  wallStep: number,
  params: RibbonParams,
): HalfPlane[] {
  const { steps } = strand;
  const n = steps.length;
  const { walls, restAnchors } = rest;
  const step = steps[wallStep]!;
  const nextIdx = endAnchorIndex(strand, wallStep);
  const { edgeDir, outNormal, edgeLen } = getEdgeFrame(mesh, step.targetHalfEdgeId);
  const wallForward = scale(edgeDir, step.dir);
  const forwardAt = (wall: StrandStep): Vec2 => scale(getEdgeFrame(mesh, wall.targetHalfEdgeId).edgeDir, wall.dir);
  const standoff = CORNER_STANDOFF_RATIO * edgeLen;
  const restAnchor = restAnchors[nextIdx]!;
  const limits: HalfPlane[] = [];
  /** `towardTip` is the way along the wall from the turn to the corner. */
  const addCorner = (cornerStep: number, forwardIn: Vec2, forwardOut: Vec2, towardTip: Vec2): void => {
    const frame = cornerFrameAt(mesh, strand, rest, cornerStep, forwardIn, forwardOut, params);
    const style = resolveVertexCornerStyle(mesh, frame.vertex.id, params);
    const tip = cornerTip(style, frame, walls.isSharpBoundaryCorner(cornerStep));
    const acrossBisector = perp(inwardBisector(frame));
    const pastBisector = dot(sub(restAnchor, tip), acrossBisector) < 0 ? acrossBisector : neg(acrossBisector);
    const outwardRun = add(towardTip, scale(outNormal, MAX_ARC_RUN_RATIO));
    limits.push(
      { normal: towardTip, limit: dot(tip, towardTip) - standoff },
      { normal: pastBisector, limit: dot(tip, pastBisector) },
      { normal: outwardRun, limit: dot(tip, outwardRun) },
    );
  };
  if (walls.isCorner(wallStep)) {
    addCorner(wallStep, forwardAt(steps[(wallStep - 1 + n) % n]!), wallForward, neg(wallForward));
  }
  if (walls.isCorner(wallStep + 1)) {
    addCorner(nextIdx, wallForward, forwardAt(steps[nextIdx]!), wallForward);
  }
  // A limit the rest position itself breaks, in a corner too tight for its own tip, cannot be kept.
  return limits.filter((limit) => isInHalfPlane(restAnchor, limit));
}

/** Where `position` lies, pulled in to the bound: a stored position may be any finite size, a point must not overflow. */
function requestedTurnPoint(mesh: HalfEdgeMesh, halfEdgeId: string, { along, inward }: TurnPosition): Vec2 {
  const bounded = (distance: number): number => clamp(distance, -MAX_TURN_POSITION_REACH, MAX_TURN_POSITION_REACH);
  return turnPositionToPoint(mesh, halfEdgeId, { along: bounded(along), inward: bounded(inward) });
}

/** The allowed point nearest `point` for the turn that ends `wallStep`. */
function allowedTurnPoint(
  mesh: HalfEdgeMesh,
  strand: Strand,
  rest: StrandAnchors,
  wallStep: number,
  point: Vec2,
  params: RibbonParams,
): Vec2 {
  const step = strand.steps[wallStep]!;
  const allowed = nearestAllowedTurnPoint(
    turnFrame(mesh, step.targetHalfEdgeId),
    mesh.getFaceVertices(step.faceId),
    mesh.isBoundaryEdge(step.targetEdgeId),
    turnCornerLimits(mesh, strand, rest, wallStep, params),
    point,
  );
  return allowed ?? rest.restAnchors[endAnchorIndex(strand, wallStep)]!;
}

function wallSteps({ steps, closed }: Strand, { isWall }: StrandWalls): number[] {
  const wallLimit = closed ? steps.length : steps.length - 1;
  return Array.from({ length: Math.max(0, wallLimit) }, (_, i) => i).filter(isWall);
}

function computeStrandAnchors(mesh: HalfEdgeMesh, strand: Strand, params: RibbonParams): StrandAnchors {
  const rest = computeRestAnchors(mesh, strand, params);
  const { steps } = strand;
  const nextOf = (i: number): number => endAnchorIndex(strand, i);
  const moved = wallSteps(strand, rest.walls).filter((i) => mesh.getTurnPosition(steps[i]!.targetHalfEdgeId) !== undefined);
  if (moved.length === 0) {
    return rest;
  }
  const anchors = [...rest.restAnchors];
  for (const i of moved) {
    const { targetHalfEdgeId } = steps[i]!;
    const requested = requestedTurnPoint(mesh, targetHalfEdgeId, mesh.getTurnPosition(targetHalfEdgeId)!);
    anchors[nextOf(i)] = allowedTurnPoint(mesh, strand, rest, i, requested, params);
  }
  const stepEnds = rest.stepEnds.map((end, i) => (steps[i]!.linkedHalfEdgeId !== undefined ? end : anchors[nextOf(i)]!));
  return { ...rest, anchors, stepEnds };
}

/**
 * For each step of `strand`, the vertices at the ends of a moved turn's edge that the turn, at either end of the step,
 * is nearer to than at its rest position.
 */
export function getApproachedVertices(
  mesh: HalfEdgeMesh,
  strand: Strand,
  params?: Partial<RibbonParams>,
): (readonly Vertex[])[] {
  const { steps } = strand;
  const approached: Vertex[][] = steps.map(() => []);
  if (steps.every((step) => step.transition !== "wall" || mesh.getTurnPosition(step.targetHalfEdgeId) === undefined)) {
    return approached;
  }
  const { walls, anchors, restAnchors } = computeStrandAnchors(mesh, strand, resolveRibbonParams(params));
  for (const i of wallSteps(strand, walls)) {
    const anchor = endAnchorIndex(strand, i);
    if (anchors[anchor] === restAnchors[anchor]) {
      continue;
    }
    for (const vertex of mesh.getEdgeEndpoints(steps[i]!.targetEdgeId)) {
      if (dist(anchors[anchor]!, vertex) < dist(restAnchors[anchor]!, vertex)) {
        approached[i]!.push(vertex);
        approached[anchor]!.push(vertex);
      }
    }
  }
  return approached;
}

/** A place where a strand bounces off one side of an uncut wall. */
export interface Turn {
  /** The half-edge of the turn's own face along its wall: the key of its position in the mesh. */
  readonly halfEdgeId: string;
  readonly edgeId: string;
  readonly strandId: string;
  /** The step of that strand which ends at the turn. */
  readonly stepIndex: number;
  readonly bendStyle: CornerStyle;
  readonly isMoved: boolean;
  /** Where the strand turns, with the limits applied. */
  readonly point: Vec2;
  readonly position: TurnPosition;
  readonly restPoint: Vec2;
}

/** Every turn of the knot, where it is drawn and where it would be at rest. */
export function getTurns(mesh: HalfEdgeMesh, topology: KnotTopology, params?: Partial<RibbonParams>): Turn[] {
  const resolved = resolveRibbonParams(params);
  return topology.strands.flatMap((strand) => {
    const { steps } = strand;
    const { walls, anchors, restAnchors } = computeStrandAnchors(mesh, strand, resolved);
    return wallSteps(strand, walls).map((stepIndex): Turn => {
      const { targetHalfEdgeId: halfEdgeId, targetEdgeId: edgeId } = steps[stepIndex]!;
      const anchor = endAnchorIndex(strand, stepIndex);
      const stored = mesh.getTurnPosition(halfEdgeId);
      const point = anchors[anchor]!;
      const isAsStored = stored !== undefined && dist(point, turnPositionToPoint(mesh, halfEdgeId, stored)) === 0;
      return {
        halfEdgeId,
        edgeId,
        strandId: strand.id,
        stepIndex,
        bendStyle: resolveWallCornerStyle(mesh, edgeId, resolved),
        isMoved: stored !== undefined,
        point,
        position: isAsStored ? stored : pointToTurnPosition(mesh, halfEdgeId, point),
        restPoint: restAnchors[anchor]!,
      };
    });
  });
}

/**
 * The position nearest `requested` that the turn on the side of `halfEdgeId` may take: inside its own face or, on a
 * boundary edge, up to an edge length outside it, and short of the tip of any wall corner beside it. Curves are built
 * with the same limits. Throws when no strand turns there.
 */
export function getAllowedTurnPosition(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  halfEdgeId: string,
  requested: TurnPosition,
  params?: Partial<RibbonParams>,
): TurnPosition {
  const resolved = resolveRibbonParams(params);
  for (const strand of topology.strands) {
    if (!strand.steps.some((step) => step.targetHalfEdgeId === halfEdgeId)) {
      continue;
    }
    const rest = computeRestAnchors(mesh, strand, resolved);
    const wallStep = wallSteps(strand, rest.walls).find((i) => strand.steps[i]!.targetHalfEdgeId === halfEdgeId);
    if (wallStep === undefined) {
      continue;
    }
    const point = requestedTurnPoint(mesh, halfEdgeId, requested);
    const allowed = allowedTurnPoint(mesh, strand, rest, wallStep, point, resolved);
    return allowed === point ? requested : pointToTurnPosition(mesh, halfEdgeId, allowed);
  }
  throw new Error(`No strand turns on the side of half-edge "${halfEdgeId}"`);
}

const TRIM_LENGTH_STEPS = 48;

function paramAtDistanceFromStart(b: CubicBezier, distance: number): number {
  const segLen = approxCubicBezierLength(b, TRIM_LENGTH_STEPS);
  if (segLen <= 1e-12 || distance <= 0) {
    return 0;
  }
  if (distance >= segLen) {
    return 1;
  }
  let acc = 0;
  let prev = b.p0;
  for (let i = 1; i <= TRIM_LENGTH_STEPS; i++) {
    const tCurr = i / TRIM_LENGTH_STEPS;
    const curr = evalCubicBezier(b, tCurr);
    const stepLen = dist(prev, curr);
    if (acc + stepLen >= distance) {
      const frac = stepLen > 1e-12 ? (distance - acc) / stepLen : 0;
      return clamp((i - 1 + frac) / TRIM_LENGTH_STEPS, 0, 1);
    }
    acc += stepLen;
    prev = curr;
  }
  return 1;
}

function trimChainStart(
  segments: readonly CubicBezier[],
  trimDist: number,
  maxTrimIndex: number,
): { segments: CubicBezier[]; dropped: number } {
  let remaining = trimDist;
  let i = 0;
  while (i < maxTrimIndex && remaining > 1e-9) {
    const segLen = approxCubicBezierLength(segments[i]!, TRIM_LENGTH_STEPS);
    if (remaining < segLen - 1e-9) {
      break;
    }
    remaining -= segLen;
    i++;
  }
  const out = segments.slice(i);
  if (out.length > 0 && remaining > 1e-9) {
    const t = paramAtDistanceFromStart(out[0]!, remaining);
    if (t > 1e-9 && t < 1 - 1e-9) {
      out[0] = splitCubicBezier(out[0]!, t).right;
    }
  }
  return { segments: out, dropped: i };
}

function trimChainEnd(
  segments: readonly CubicBezier[],
  trimDist: number,
  minTrimIndex: number,
): CubicBezier[] {
  let remaining = trimDist;
  let last = segments.length - 1;
  while (last > minTrimIndex && remaining > 1e-9) {
    const segLen = approxCubicBezierLength(segments[last]!, TRIM_LENGTH_STEPS);
    if (remaining < segLen - 1e-9) {
      break;
    }
    remaining -= segLen;
    last--;
  }
  const out = segments.slice(0, last + 1);
  if (out.length > 0 && remaining > 1e-9) {
    const tail = out[out.length - 1]!;
    const segLen = approxCubicBezierLength(tail, TRIM_LENGTH_STEPS);
    const t = paramAtDistanceFromStart(tail, Math.max(0, segLen - remaining));
    if (t > 1e-9 && t < 1 - 1e-9) {
      out[out.length - 1] = splitCubicBezier(tail, t).left;
    }
  }
  return out;
}

/**
 * Pull both free ends of an open `StrandCurve` inward along the curve by `trimDist`.
 * Returns `null` if the total arc length is not strictly greater than `2 * trimDist`.
 */
export function trimStrandCurveEnds(curve: StrandCurve, trimDist: number): StrandCurve | null {
  if (curve.closed || trimDist <= 1e-9 || curve.segments.length === 0) {
    return curve;
  }
  let totalLen = 0;
  for (const seg of curve.segments) {
    totalLen += approxCubicBezierLength(seg, TRIM_LENGTH_STEPS);
  }
  if (totalLen <= 2 * trimDist + 1e-6) {
    return null;
  }
  const startTrimmed = trimChainStart(curve.segments, trimDist, curve.segments.length - 1);
  const endTrimmed = trimChainEnd(startTrimmed.segments, trimDist, 0);
  if (endTrimmed.length === 0) {
    return null;
  }
  return {
    strandId: curve.strandId,
    closed: false,
    segments: endTrimmed,
  };
}

function buildCurveForStrand(
  mesh: HalfEdgeMesh,
  strand: Strand,
  strandAnchors: StrandAnchors,
  adjustedPasses: ReadonlyMap<StrandStep, CrossingPass>,
  params: RibbonParams,
): StrandCurve {
  const { steps, closed } = strand;
  const n = steps.length;
  if (n === 0) {
    return { strandId: strand.id, closed, segments: [], stepEndSegmentIndices: [] };
  }

  const { walls, anchors, stepEnds, bowed, shaped, widths, scales } = strandAnchors;
  const { isWall, isCorner, isSharpBoundaryCorner } = walls;
  const halfSepAt = (anchor: number): number => halfSeparation(params, scales[anchor]!);
  const fixedPass: CrossingPass = { lean: weaveAngleRad(params), handleScale: 1 };
  const startTangents: Vec2[] = new Array<Vec2>(n);
  const endTangents: Vec2[] = new Array<Vec2>(n);
  const startScales: number[] = new Array<number>(n);
  const endScales: number[] = new Array<number>(n);
  const isAimed: boolean[] = new Array<boolean>(n + 1).fill(false);

  if (!closed) {
    const startFrame = getEdgeFrame(mesh, steps[0]!.halfEdgeId);
    startTangents[0] = scale(startFrame.edgeDir, steps[0]!.dir);
    startScales[0] = 1;
    const endFrame = getEdgeFrame(mesh, steps[n - 1]!.targetHalfEdgeId);
    endTangents[n - 1] = scale(endFrame.edgeDir, steps[n - 1]!.dir);
    endScales[n - 1] = 1;
  }

  const transLimit = closed ? n : n - 1;
  for (let i = 0; i < transLimit; i++) {
    const step = steps[i]!;
    const nextIdx = closed ? (i + 1) % n : i + 1;
    const afterNext = stepEnds[nextIdx]!;
    let trans: TransitionTangents;
    if (step.transition === "cross") {
      trans = computeCrossTangents(mesh, step, adjustedPasses.get(step) ?? fixedPass);
    } else if (step.linkedHalfEdgeId !== undefined) {
      const tIn = getEdgeFrame(mesh, step.targetHalfEdgeId).outNormal;
      const tOut = getEdgeFrame(mesh, step.linkedHalfEdgeId).inNormal;
      trans = { tIn, tOut, inScale: 1, outScale: 1 };
    } else if (step.transition === "straight") {
      trans = computeStraightTangents(mesh, step, anchors[i]!, anchors[nextIdx]!, afterNext);
    } else {
      const inVertexCorner = isWall(i - 1) || isWall(i + 1);
      const edgeStyle = resolveWallCornerStyle(mesh, step.targetEdgeId, params);
      const style: CornerStyle = inVertexCorner || edgeStyle === "arc" ? "round" : edgeStyle;
      trans = computeWallTangents(mesh, step, anchors[i]!, anchors[nextIdx]!, afterNext, style);
    }
    endTangents[i] = trans.tIn;
    endScales[i] = trans.inScale;
    startTangents[nextIdx] = trans.tOut;
    startScales[nextIdx] = trans.outScale;
    isAimed[nextIdx] = trans.isAimed ?? false;
  }

  const isAuto = hasAutoCrossingAngles(params);
  const minRunAt = (boundary: number, anchor: number, chordLen: number): number => {
    const isWallBoundary = !closed && (boundary < 0 || boundary >= n);
    const nonCross = isWallBoundary || steps[(boundary + n) % n]!.transition !== "cross";
    return isAuto && nonCross ? halfSepAt(anchor) * MIN_TURN_RUN_RATIO : chordLen * MIN_RUN_RATIO;
  };
  let segments: CubicBezier[] = [];
  let stepEndSegmentIndices: number[] = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const nextIdx = closed ? (i + 1) % n : i + 1;
    if (isCorner(i)) {
      const step = steps[i]!;
      const frame = cornerFrameAt(mesh, strand, strandAnchors, i, startTangents[i]!, endTangents[i]!, params);
      segments.push(
        ...buildVertexCorner(
          resolveVertexCornerStyle(mesh, frame.vertex.id, params),
          frame,
          isSharpBoundaryCorner(i),
          anchors[i]!,
          bowed[i]!,
          anchors[nextIdx]!,
          bowed[nextIdx]!,
          params,
        ),
      );
    } else {
      const end = stepEnds[i]!;
      const chordLen = dist(anchors[i]!, end);
      const runs =
        params.strandStyle === "straight" && !shaped[i] && !shaped[nextIdx]
          ? makeStraightRuns(
              { point: anchors[i]!, tangent: startTangents[i]!, minRun: minRunAt(i - 1, i, chordLen) },
              { point: end, tangent: endTangents[i]!, minRun: minRunAt(i, nextIdx, chordLen) },
              mesh.getFaceVertices(steps[i]!.faceId),
            )
          : null;
      segments.push(
        ...(runs ?? [
          aimTips(
            makeCubic(
              anchors[i]!,
              startTangents[i]!,
              startScales[i]!,
              end,
              endTangents[i]!,
              endScales[i]!,
              params.tension,
            ),
            isAimed[i]!,
            isAimed[nextIdx]!,
          ),
        ]),
      );
    }
    const thread = buildLinkThread(mesh, steps[i]!, params, scales[nextIdx]);
    if (thread) {
      segments.push(thread);
    }
    stepEndSegmentIndices[i] = segments.length - 1;
  }

  if (!closed && segments.length > 0) {
    const firstEnd = stepEndSegmentIndices[0]!;
    const lastStart = n > 1 ? stepEndSegmentIndices[n - 2]! + 1 : 0;
    const sumLen = (from: number, to: number): number => {
      let acc = 0;
      for (let k = from; k <= to; k++) {
        acc += approxCubicBezierLength(segments[k]!, TRIM_LENGTH_STEPS);
      }
      return acc;
    };
    const trimStart = Math.min(halfSepAt(0), 0.4 * sumLen(0, firstEnd));
    const trimEnd = Math.min(halfSepAt(n), 0.4 * sumLen(lastStart, segments.length - 1));
    const startTrimmed = trimChainStart(segments, trimStart, firstEnd);
    const shiftedLastStart = lastStart - startTrimmed.dropped;
    segments = trimChainEnd(startTrimmed.segments, trimEnd, shiftedLastStart);
    stepEndSegmentIndices = stepEndSegmentIndices.map((idx, stepIdx) =>
      stepIdx === n - 1 ? segments.length - 1 : idx - startTrimmed.dropped,
    );
  }

  return {
    strandId: strand.id,
    closed,
    segments: taperSegments(segments, strand, stepEndSegmentIndices, widths),
    stepEndSegmentIndices,
  };
}

/** Build closed cubic Bezier strand centerlines for every strand in `topology`. */
export function buildStrandCurves(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  params?: Partial<RibbonParams>,
): StrandCurve[] {
  const resolved = resolveRibbonParams(params);
  const anchorsByStrand = new Map(
    topology.strands.map((strand) => [strand.id, computeStrandAnchors(mesh, strand, resolved)]),
  );
  const adjustedPasses = adjustCrossingPasses(mesh, topology, anchorsByStrand, resolved);
  return topology.strands.map((strand) =>
    buildCurveForStrand(mesh, strand, anchorsByStrand.get(strand.id)!, adjustedPasses, resolved),
  );
}
