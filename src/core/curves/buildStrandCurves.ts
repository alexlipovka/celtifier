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
import { resolveRibbonParams } from "./params.ts";
import type { CornerStyle, RibbonParams, StrandCurve, VertexCornerStyle } from "./types.ts";

const HANDLE_SCALE = Math.SQRT1_2;
const SHARP_HANDLE_SCALE = 0.2;
const PIKE_HANDLE_SCALE = 0.6;
const PIKE_FORWARD_WEIGHT = 0.25;
const PINCHED_HANDLE_SCALE = 0.9;
const WALL_CLAMP_FACTOR = 0.4;
const STRAIGHT_CLAMP_FACTOR = 0.35;
/** Sagitta of a quarter circle relative to its chord. */
export const ARC_SAGITTA_RATIO = (Math.SQRT2 - 1) / 2;
const PARALLEL_EPS = 1e-6;
const CORNER_MARGIN_RATIO = 1e-6;
const CLAMP_BISECTION_STEPS = 40;
// Caps arc handles at a 240 degree arc so near-reversing tangents cannot blow up.
const MIN_ARC_HALF_COS_SQ = 0.25;

interface TransitionTangents {
  readonly tIn: Vec2;
  readonly tOut: Vec2;
  readonly inScale: number;
  readonly outScale: number;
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
  weaveAngleDeg: number,
): TransitionTangents {
  const { edgeDir, outNormal } = getEdgeFrame(mesh, step.targetHalfEdgeId);
  const thetaRad = (weaveAngleDeg * Math.PI) / 180;
  const tangent = normalize(
    add(
      scale(edgeDir, step.dir * Math.cos(thetaRad)),
      scale(outNormal, Math.sin(thetaRad)),
    ),
  );
  return {
    tIn: tangent,
    tOut: tangent,
    inScale: 1,
    outScale: 1,
  };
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

function makeLine(p0: Vec2, p3: Vec2): CubicBezier {
  return { p0, p1: lerp(p0, p3, 1 / 3), p2: lerp(p0, p3, 2 / 3), p3 };
}

/** Line-like cubic that leaves (or reaches) the wall anchor along `wallTangent` and aims straight at the other end. */
function makeWallLeg(anchor: Vec2, wallTangent: Vec2, other: Vec2, anchorIsStart: boolean): CubicBezier {
  const chordLen = dist(anchor, other);
  if (chordLen <= 1e-12) {
    return { p0: anchor, p1: anchor, p2: other, p3: other };
  }
  const h = chordLen / 3;
  const chordDir = normalize(sub(other, anchor));
  if (anchorIsStart) {
    return { p0: anchor, p1: add(anchor, scale(wallTangent, h)), p2: sub(other, scale(chordDir, h)), p3: other };
  }
  return { p0: other, p1: sub(other, scale(chordDir, h)), p2: sub(anchor, scale(wallTangent, h)), p3: anchor };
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

/**
 * Pull `candidate` back so its reach from the vertex stays within the miter limit and it lies
 * strictly inside the face, strictly past `u1` and strictly before `u2` along the walls.
 */
function clampCornerPoint(frame: CornerFrame, candidate: Vec2): Vec2 {
  const { vertex, u1, u2, wallForward1, wallForward2, face, halfSep } = frame;
  const maxReach = DEFAULT_MITER_LIMIT * halfSep;
  const reach = dist(candidate, vertex);
  const target = reach > maxReach ? add(vertex, scale(sub(candidate, vertex), maxReach / reach)) : candidate;

  const span = dist(u1, u2);
  const margin = span * CORNER_MARGIN_RATIO;
  const isValid = (p: Vec2): boolean =>
    dot(sub(p, u1), wallForward1) > margin &&
    dot(sub(u2, p), wallForward2) > margin &&
    isStrictlyInsidePolygon(p, face, margin);

  if (isValid(target)) {
    return target;
  }
  const mid = lerp(u1, u2, 0.5);
  if (!isValid(mid)) {
    return mid;
  }
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < CLAMP_BISECTION_STEPS; k++) {
    const t = (lo + hi) / 2;
    if (isValid(lerp(mid, target, t))) {
      lo = t;
    } else {
      hi = t;
    }
  }
  return lerp(mid, target, lo);
}

function buildVertexCorner(
  style: VertexCornerStyle,
  frame: CornerFrame,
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
    return [makeLine(a1, a2)];
  }

  const inset = insetCornerPoint(frame);
  if (style === "sharp") {
    const corner = clampCornerPoint(frame, inset);
    return [
      a1Bowed ? makeCircularArc(a1, corner, wallForward1, true) : makeWallLeg(a1, wallForward1, corner, true),
      a2Bowed ? makeCircularArc(corner, a2, wallForward2, false) : makeWallLeg(a2, wallForward2, corner, false),
    ];
  }

  const inwardBisector = sub(wallForward2, wallForward1);
  const bisectorIn =
    len(inwardBisector) > PARALLEL_EPS ? normalize(inwardBisector) : perp(wallForward1);
  const cusp = clampCornerPoint(frame, add(vertex, scale(bisectorIn, dist(inset, vertex))));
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
    makeCubic(a1, wallForward1, 1, cusp, tIn, tipScale, tension),
    makeCubic(cusp, tOut, tipScale, a2, wallForward2, 1, tension),
  ];
}

function sharedCornerVertex(mesh: HalfEdgeMesh, step: StrandStep): Vertex {
  const startHe = mesh.requireHalfEdge(step.halfEdgeId);
  return step.dir === 1 ? mesh.getHalfEdgeDest(startHe.id) : mesh.requireVertex(startHe.origin);
}

function buildCurveForStrand(
  mesh: HalfEdgeMesh,
  strand: Strand,
  params: RibbonParams,
): StrandCurve {
  const steps = strand.steps;
  const n = steps.length;
  if (n === 0) {
    return { strandId: strand.id, segments: [], stepEndSegmentIndices: [] };
  }

  const isWall = (i: number): boolean => steps[(i + n) % n]!.transition === "wall";
  const isCorner = (i: number): boolean => isWall(i - 1) && isWall(i);

  const halfSep = (params.ribbonWidth + params.crossingGap) / 2;
  // insetAnchors[i] is the unbowed anchor at the start of step i; anchors[i] adds "arc" bowing.
  const insetAnchors: Vec2[] = new Array<Vec2>(n);
  const anchors: Vec2[] = new Array<Vec2>(n);
  const bowed: boolean[] = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    insetAnchors[i] = computeStepAnchor(mesh, steps[i]!, steps[(i - 1 + n) % n]!, halfSep);
    anchors[i] = insetAnchors[i]!;
  }
  for (let i = 0; i < n; i++) {
    const step = steps[i]!;
    if (step.transition !== "wall" || resolveWallCornerStyle(mesh, step.targetEdgeId, params) !== "arc") {
      continue;
    }
    const nextIdx = (i + 1) % n;
    const { outNormal, edgeLen } = getEdgeFrame(mesh, step.targetHalfEdgeId);
    anchors[nextIdx] = add(insetAnchors[nextIdx]!, scale(outNormal, ARC_SAGITTA_RATIO * edgeLen));
    bowed[nextIdx] = true;
  }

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
      trans = computeCrossTangents(mesh, step, params.weaveAngleDeg);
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
        halfSep,
      };
      segments.push(
        ...buildVertexCorner(
          resolveVertexCornerStyle(mesh, vertex.id, params),
          frame,
          anchors[i]!,
          bowed[i]!,
          anchors[nextIdx]!,
          bowed[nextIdx]!,
          params.tension,
        ),
      );
    } else {
      segments.push(
        makeCubic(
          anchors[i]!,
          startTangents[i]!,
          startScales[i]!,
          anchors[nextIdx]!,
          endTangents[i]!,
          endScales[i]!,
          params.tension,
        ),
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
  return topology.strands.map((strand) => buildCurveForStrand(mesh, strand, resolved));
}
