import type { KnotTopology, Strand, StrandStep } from "../knot/index.ts";
import { add, dist, dot, len, neg, normalize, perp, scale, sub } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh } from "../mesh/index.ts";
import { resolveRibbonParams } from "./params.ts";
import type { CornerStyle, RibbonParams, StrandCurve } from "./types.ts";

const HANDLE_SCALE = Math.SQRT1_2;
const SHARP_HANDLE_SCALE = 0.2;
const PIKE_HANDLE_SCALE = 0.6;
const PIKE_FORWARD_WEIGHT = 0.25;
const PINCHED_HANDLE_SCALE = 0.9;
const WALL_CLAMP_FACTOR = 0.4;
const STRAIGHT_CLAMP_FACTOR = 0.35;

function getFaceCentroid(mesh: HalfEdgeMesh, faceId: string): Vec2 {
  const verts = mesh.getFaceVertices(faceId);
  let sx = 0;
  let sy = 0;
  for (const v of verts) {
    sx += v.x;
    sy += v.y;
  }
  return { x: sx / verts.length, y: sy / verts.length };
}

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

function computeTransitionTangents(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  pPrev: Vec2,
  pCurr: Vec2,
  pNext: Vec2,
  params: RibbonParams,
): TransitionTangents {
  if (step.transition === "cross") {
    return computeCrossTangents(mesh, step, params.weaveAngleDeg);
  }
  if (step.transition === "straight") {
    return computeStraightTangents(mesh, step, pPrev, pCurr, pNext);
  }
  const cornerStyle = mesh.getEdgeCornerStyle(step.targetEdgeId) ?? params.cornerStyle;
  return computeWallTangents(mesh, step, pPrev, pCurr, pNext, cornerStyle);
}

function computeStepAnchor(
  mesh: HalfEdgeMesh,
  step: StrandStep,
  prevStep: StrandStep,
  halfSep: number,
): Vec2 {
  const startHe = mesh.requireHalfEdge(step.halfEdgeId);
  const midpoint = mesh.getEdgeMidpoint(startHe.edge);

  if (prevStep.transition === "wall" && !mesh.isBoundaryEdge(startHe.edge)) {
    const { inNormal } = getEdgeFrame(mesh, startHe.id);
    const faceCentroid = getFaceCentroid(mesh, step.faceId);
    const h = dot(sub(faceCentroid, midpoint), inNormal);
    const offset = Math.min(halfSep, Math.max(0, WALL_CLAMP_FACTOR * h));
    return add(midpoint, scale(inNormal, offset));
  }

  if (prevStep.transition === "straight") {
    const { edgeDir, edgeLen } = getEdgeFrame(mesh, startHe.id);
    const offset = Math.min(halfSep, STRAIGHT_CLAMP_FACTOR * edgeLen);
    return add(midpoint, scale(edgeDir, step.dir * offset));
  }

  return midpoint;
}

function buildCurveForStrand(
  mesh: HalfEdgeMesh,
  strand: Strand,
  params: RibbonParams,
): StrandCurve {
  const steps = strand.steps;
  const n = steps.length;
  if (n === 0) {
    return { strandId: strand.id, segments: [] };
  }

  const halfSep = (params.ribbonWidth + params.crossingGap) / 2;
  const points: Vec2[] = new Array<Vec2>(n);
  for (let i = 0; i < n; i++) {
    points[i] = computeStepAnchor(mesh, steps[i]!, steps[(i - 1 + n) % n]!, halfSep);
  }

  const startTangents: Vec2[] = new Array<Vec2>(n);
  const endTangents: Vec2[] = new Array<Vec2>(n);
  const startScales: number[] = new Array<number>(n);
  const endScales: number[] = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const step = steps[i]!;
    const nextIdx = (i + 1) % n;
    const afterNextIdx = (i + 2) % n;
    const trans = computeTransitionTangents(
      mesh,
      step,
      points[i]!,
      points[nextIdx]!,
      points[afterNextIdx]!,
      params,
    );
    endTangents[i] = trans.tIn;
    endScales[i] = trans.inScale;
    startTangents[nextIdx] = trans.tOut;
    startScales[nextIdx] = trans.outScale;
  }

  const segments: CubicBezier[] = new Array<CubicBezier>(n);
  for (let i = 0; i < n; i++) {
    const nextIdx = (i + 1) % n;
    const p0 = points[i]!;
    const p3 = points[nextIdx]!;
    const chordLen = dist(p0, p3);
    if (chordLen <= 1e-12) {
      segments[i] = { p0, p1: p0, p2: p3, p3 };
      continue;
    }
    const baseHandle = chordLen * params.tension * HANDLE_SCALE;
    const h0 = baseHandle * startScales[i]!;
    const h1 = baseHandle * endScales[i]!;
    const p1 = add(p0, scale(startTangents[i]!, h0));
    const p2 = sub(p3, scale(endTangents[i]!, h1));
    segments[i] = { p0, p1, p2, p3 };
  }

  return {
    strandId: strand.id,
    segments,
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
