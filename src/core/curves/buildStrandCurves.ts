import type { KnotTopology, Strand, StrandStep } from "../knot/index.ts";
import {
  add,
  cross,
  dist,
  dot,
  len,
  lerp,
  lineLineIntersection,
  neg,
  normalize,
  perp,
  pointInPolygon,
  pointToSegmentDistance,
  scale,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh, Vertex } from "../mesh/index.ts";
import { DEFAULT_MITER_LIMIT } from "../style/params.ts";
import { hasAutoCrossingAngles, resolveRibbonParams } from "./params.ts";
import type { CornerStyle, RibbonParams, StrandCurve, VertexCornerStyle } from "./types.ts";

const HANDLE_SCALE = Math.SQRT1_2;
const SHARP_HANDLE_SCALE = 0.2;
const PIKE_HANDLE_SCALE = 0.6;
const PIKE_FORWARD_WEIGHT = 0.25;
const PINCHED_HANDLE_SCALE = 0.9;
/** Pike/pinched cusp reach from the vertex, relative to the inset corner point's. */
const CUSP_REACH_RATIO = 0.5;
const WALL_CLAMP_FACTOR = 0.4;
const STRAIGHT_CLAMP_FACTOR = 0.35;
/** Sagitta of a quarter circle relative to its chord. */
export const ARC_SAGITTA_RATIO = (Math.SQRT2 - 1) / 2;
const PARALLEL_EPS = 1e-6;
const CORNER_MARGIN_RATIO = 1e-6;
const CLAMP_BISECTION_STEPS = 40;
// Caps arc handles at a 240 degree arc so near-reversing tangents cannot blow up.
const MIN_ARC_HALF_COS_SQ = 0.25;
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

function halfSeparation(params: RibbonParams): number {
  return (params.ribbonWidth + params.crossingGap) / 2;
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
  { steps }: Strand,
  { anchors, shaped }: StrandAnchors,
  stepIndex: number,
  params: RibbonParams,
): number {
  const n = steps.length;
  const before = steps[(stepIndex - 1 + n) % n]!;
  const step = steps[stepIndex]!;
  const after = steps[(stepIndex + 1) % n]!;
  let direction = directionThroughNeighbours(mesh, before, step, after);
  const isWallAfter = after.transition === "wall";
  const wallIndex = (stepIndex + (isWallAfter ? 2 : 0)) % n;
  if (isWallAfter !== (before.transition === "wall") && !shaped[wallIndex]) {
    // Looking from the crossing to the wall, which is against the direction of travel when the wall comes first.
    const travel = isWallAfter ? 1 : -1;
    const wall = isWallAfter ? after : before;
    const wallForward = scale(getEdgeFrame(mesh, wall.targetHalfEdgeId).edgeDir, wall.dir * travel);
    const crossing = anchors[(stepIndex + 1) % n]!;
    const wallAnchor = anchors[wallIndex]!;
    if (!meetsWallInTime(crossing, scale(direction, travel), wallAnchor, wallForward, halfSeparation(params))) {
      const bend = sub(wallAnchor, scale(wallForward, params.ribbonWidth * AIMED_TURN_RUN_RATIO));
      direction = scale(sub(bend, crossing), travel);
    }
  }
  return blendedLeanAngle(mesh, step, direction, weaveAngleRad(params), 1);
}

function smoothedLean(
  mesh: HalfEdgeMesh,
  { steps }: Strand,
  { anchors }: StrandAnchors,
  stepIndex: number,
  params: RibbonParams,
): number {
  const n = steps.length;
  const around: AnchorTriple = {
    prev: anchors[stepIndex]!,
    curr: anchors[(stepIndex + 1) % n]!,
    next: anchors[(stepIndex + 2) % n]!,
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

function computeStepAnchor(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  prevStep: StrandStep,
  halfSep: number,
): Vec2 {
  const startHe = mesh.requireHalfEdge(step.halfEdgeId);
  const midpoint = mesh.getEdgeMidpoint(startHe.edge);

  if (prevStep.transition === "wall") {
    const { inNormal } = getEdgeFrame(mesh, startHe.id);
    const faceCentroid = mesh.getFaceCentroid(step.faceId);
    const centroidInwardDist = dot(sub(faceCentroid, midpoint), inNormal);
    const offset = Math.min(halfSep, Math.max(0, WALL_CLAMP_FACTOR * centroidInwardDist));
    return add(midpoint, scale(inNormal, offset));
  }

  if (prevStep.transition === "straight") {
    const { edgeDir, edgeLen } = getEdgeFrame(mesh, startHe.id);
    const offset = Math.min(halfSep, STRAIGHT_CLAMP_FACTOR * edgeLen);
    return add(midpoint, scale(edgeDir, step.dir * offset));
  }

  return midpoint;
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
  readonly vertex: Vec2;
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
  const maxReach = DEFAULT_MITER_LIMIT * halfSep;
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

function buildVertexCorner(
  style: VertexCornerStyle,
  frame: CornerFrame,
  onVertex: boolean,
  a1: Vec2,
  a1Bowed: boolean,
  a2: Vec2,
  a2Bowed: boolean,
  tension: number,
): CubicBezier[] {
  const { vertex, wallForward1, wallForward2 } = frame;
  if (style === "round") {
    return [makeCubic(a1, wallForward1, 1, a2, wallForward2, 1, tension)];
  }
  if (style === "bevel") {
    return [makeBevel(a1, a1Bowed ? wallForward1 : null, a2, a2Bowed ? wallForward2 : null)];
  }

  const inset = insetCornerPoint(frame);
  if (style === "sharp") {
    const corner = onVertex ? vertex : clampCornerPoint(frame, inset);
    return [
      a1Bowed ? makeCircularArc(a1, corner, wallForward1, true) : makeBevel(a1, wallForward1, corner, null),
      a2Bowed ? makeCircularArc(corner, a2, wallForward2, false) : makeBevel(corner, null, a2, wallForward2),
    ];
  }

  const inwardBisector = sub(wallForward2, wallForward1);
  const bisectorIn =
    len(inwardBisector) > PARALLEL_EPS ? normalize(inwardBisector) : perp(wallForward1);
  const cusp = clampCornerPoint(frame, add(vertex, scale(bisectorIn, CUSP_REACH_RATIO * dist(inset, vertex))));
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
    a1Bowed ? makeCircularArc(a1, cusp, wallForward1, true) : makeCubic(a1, wallForward1, 1, cusp, tIn, tipScale, tension),
    a2Bowed ? makeCircularArc(cusp, a2, wallForward2, false) : makeCubic(cusp, tOut, tipScale, a2, wallForward2, 1, tension),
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
  const steps = strand.steps;
  const n = steps.length;
  const isWall = (i: number): boolean => steps[(i + n) % n]!.transition === "wall";
  const isCorner = (i: number): boolean => isWall(i - 1) && isWall(i);
  const isBoundaryWall = (i: number): boolean => isWall(i) && mesh.isBoundaryEdge(steps[(i + n) % n]!.targetEdgeId);
  const isBowedWall = (i: number): boolean =>
    isWall(i) && resolveWallCornerStyle(mesh, steps[(i + n) % n]!.targetEdgeId, params) === "arc";
  const isSharpBoundaryCorner = (i: number): boolean =>
    isCorner(i) &&
    isBoundaryWall(i - 1) &&
    isBoundaryWall(i) &&
    resolveVertexCornerStyle(mesh, sharedCornerVertex(mesh, steps[(i + n) % n]!).id, params) === "sharp";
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
  readonly bowed: readonly boolean[];
  /** Anchors on the edge itself or with a wall corner shape of their own, which no straight run leads up to. */
  readonly shaped: readonly boolean[];
}

function computeStrandAnchors(mesh: HalfEdgeMesh, strand: Strand, params: RibbonParams): StrandAnchors {
  const steps = strand.steps;
  const n = steps.length;
  const walls = classifyWalls(mesh, strand, params);
  const { isWall, isBoundaryWall, isBowedWall, isSharpBoundaryCorner } = walls;
  const halfSep = halfSeparation(params);
  const insetAnchors: Vec2[] = new Array<Vec2>(n);
  const anchors: Vec2[] = new Array<Vec2>(n);
  const bowed: boolean[] = new Array<boolean>(n).fill(false);
  const shaped: boolean[] = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    insetAnchors[i] = computeStepAnchor(mesh, steps[i]!, steps[(i - 1 + n) % n]!, halfSep);
    anchors[i] = insetAnchors[i]!;
  }
  // Sharp tips on the boundary touch the boundary: their wall anchors stay on the edge, uninset.
  for (let i = 0; i < n; i++) {
    if (!isBoundaryWall(i)) {
      continue;
    }
    const singleBounce = !isWall(i - 1) && !isWall(i + 1);
    const onEdge = singleBounce
      ? resolveWallCornerStyle(mesh, steps[i]!.targetEdgeId, params) === "sharp"
      : isSharpBoundaryCorner(i) || isSharpBoundaryCorner(i + 1);
    if (onEdge) {
      const nextIdx = (i + 1) % n;
      insetAnchors[nextIdx] = mesh.getEdgeMidpoint(steps[i]!.targetEdgeId);
      anchors[nextIdx] = insetAnchors[nextIdx]!;
      shaped[nextIdx] = true;
    }
  }
  for (let i = 0; i < n; i++) {
    if (!isWall(i)) {
      continue;
    }
    const step = steps[i]!;
    const nextIdx = (i + 1) % n;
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
  return { walls, insetAnchors, anchors, bowed, shaped };
}

function buildCurveForStrand(
  mesh: HalfEdgeMesh,
  strand: Strand,
  { walls, insetAnchors, anchors, bowed, shaped }: StrandAnchors,
  adjustedPasses: ReadonlyMap<StrandStep, CrossingPass>,
  params: RibbonParams,
): StrandCurve {
  const steps = strand.steps;
  const n = steps.length;
  if (n === 0) {
    return { strandId: strand.id, segments: [], stepEndSegmentIndices: [] };
  }

  const { isWall, isCorner, isSharpBoundaryCorner } = walls;
  const halfSep = halfSeparation(params);
  const fixedPass: CrossingPass = { lean: weaveAngleRad(params), handleScale: 1 };
  const startTangents: Vec2[] = new Array<Vec2>(n);
  const endTangents: Vec2[] = new Array<Vec2>(n);
  const startScales: number[] = new Array<number>(n);
  const endScales: number[] = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const step = steps[i]!;
    const nextIdx = (i + 1) % n;
    const afterNextIdx = (i + 2) % n;
    let trans: TransitionTangents;
    if (step.transition === "cross") {
      trans = computeCrossTangents(mesh, step, adjustedPasses.get(step) ?? fixedPass);
    } else if (step.transition === "straight") {
      trans = computeStraightTangents(mesh, step, anchors[i]!, anchors[nextIdx]!, anchors[afterNextIdx]!);
    } else {
      const inVertexCorner = isWall(i - 1) || isWall(i + 1);
      const edgeStyle = resolveWallCornerStyle(mesh, step.targetEdgeId, params);
      const style: CornerStyle = inVertexCorner || edgeStyle === "arc" ? "round" : edgeStyle;
      trans = computeWallTangents(mesh, step, anchors[i]!, anchors[nextIdx]!, anchors[afterNextIdx]!, style);
    }
    endTangents[i] = trans.tIn;
    endScales[i] = trans.inScale;
    startTangents[nextIdx] = trans.tOut;
    startScales[nextIdx] = trans.outScale;
  }

  const isAuto = hasAutoCrossingAngles(params);
  const minRunAt = (boundary: number, chordLen: number): number =>
    isAuto && steps[(boundary + n) % n]!.transition !== "cross" ? halfSep * MIN_TURN_RUN_RATIO : chordLen * MIN_RUN_RATIO;
  const segments: CubicBezier[] = [];
  const stepEndSegmentIndices: number[] = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const nextIdx = (i + 1) % n;
    if (isCorner(i)) {
      const step = steps[i]!;
      const vertex = sharedCornerVertex(mesh, step);
      const frame: CornerFrame = {
        vertex,
        u1: insetAnchors[i]!,
        u2: insetAnchors[nextIdx]!,
        wallForward1: startTangents[i]!,
        wallForward2: endTangents[i]!,
        face: mesh.getFaceVertices(step.faceId),
        faceCentroid: mesh.getFaceCentroid(step.faceId),
        halfSep,
      };
      segments.push(
        ...buildVertexCorner(
          resolveVertexCornerStyle(mesh, vertex.id, params),
          frame,
          isSharpBoundaryCorner(i),
          anchors[i]!,
          bowed[i]!,
          anchors[nextIdx]!,
          bowed[nextIdx]!,
          params.tension,
        ),
      );
    } else {
      const chordLen = dist(anchors[i]!, anchors[nextIdx]!);
      const runs =
        params.strandStyle === "straight" && !shaped[i] && !shaped[nextIdx]
          ? makeStraightRuns(
              { point: anchors[i]!, tangent: startTangents[i]!, minRun: minRunAt(i - 1, chordLen) },
              { point: anchors[nextIdx]!, tangent: endTangents[i]!, minRun: minRunAt(i, chordLen) },
              mesh.getFaceVertices(steps[i]!.faceId),
            )
          : null;
      segments.push(
        ...(runs ?? [
          makeCubic(
            anchors[i]!,
            startTangents[i]!,
            startScales[i]!,
            anchors[nextIdx]!,
            endTangents[i]!,
            endScales[i]!,
            params.tension,
          ),
        ]),
      );
    }
    stepEndSegmentIndices[i] = segments.length - 1;
  }

  return {
    strandId: strand.id,
    segments,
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
