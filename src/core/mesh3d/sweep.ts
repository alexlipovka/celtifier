import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  approxCubicBezierLength,
  clamp,
  collectFlatParams,
  cubicBezierTangent,
  evalCubicBezier,
  evalCubicBezierDerivative,
  splitCubicBezier,
  widthScaleAt,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { hasEar, resolveBridgeSegmentIndices, sampleEar, stepCount, stepSegmentRange } from "../ribbon/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import type { EndCapStyle } from "../style/index.ts";
import { miterSection, planBendSections } from "./bends.ts";
import type { Bend, BendRun, BendSection } from "./bends.ts";
import { fitShellToEars } from "./earSweep.ts";
import type { EarSample, EarShell } from "./earSweep.ts";
import type { MeshQualityConfig } from "./params.ts";
import { buildCrossSectionProfile, type ProfileVertex2d } from "./profiles.ts";
import type { BoundingBox3d, ExtrusionProfile, TriangleMesh } from "./types.ts";

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SpanSample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  /** Forward shift of the cross-section per unit of lateral offset; 0 when omitted. */
  readonly skew?: number;
  /** Width scale of the strand here; 1 when omitted. */
  readonly width?: number;
  readonly ear?: EarSample;
  /** A corner here is mitered however sharp it is. */
  readonly isTip?: boolean;
}

export interface SweepRing {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Horizontal lateral vector (scaled by miter factor at miter corners). */
  readonly nx: number;
  readonly ny: number;
  /** Orthonormal up vector. */
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** True when this ring is an explicit miter ring (exempt from curvature clamping). */
  readonly isMiter: boolean;
  /** Width scale of the strand here; 1 when omitted. */
  readonly width?: number;
  readonly ear?: EarSample;
  /** Scale of the cross-section: `width`, or less where a tight turn needs it inner-safe. */
  widthScale: number;
}

const MAX_ADAPTIVE_DEPTH = 8;
const CORNER_COS_THRESHOLD = 1 - 1e-4;
const MITER_MAX_ANGLE_RAD = (115 * Math.PI) / 180;
const MIN_WIDTH_SCALE = 0.04;

export function computeBounds3d(positions: Float32Array): BoundingBox3d {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function mergeBounds3d(
  a: BoundingBox3d | null,
  b: BoundingBox3d | null,
): BoundingBox3d | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

/** Compute signed volume of a closed triangle mesh (positive when normals face outward). */
export function computeTriangleMeshSignedVolume(mesh: TriangleMesh): number {
  const { positions, indices } = mesh;
  let sum6 = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t]! * 3;
    const i1 = indices[t + 1]! * 3;
    const i2 = indices[t + 2]! * 3;
    const x0 = positions[i0]!;
    const y0 = positions[i0 + 1]!;
    const z0 = positions[i0 + 2]!;
    const x1 = positions[i1]!;
    const y1 = positions[i1 + 1]!;
    const z1 = positions[i1 + 2]!;
    const x2 = positions[i2]!;
    const y2 = positions[i2 + 1]!;
    const z2 = positions[i2 + 2]!;

    sum6 +=
      x0 * (y1 * z2 - z1 * y2) -
      y0 * (x1 * z2 - z1 * x2) +
      z0 * (x1 * y2 - y1 * x2);
  }
  return sum6 / 6;
}

/**
 * Resolve junction Z elevations per strand.
 * `zTargets[i]` is the Z height at `strand.segments[i].p0` where a strand step starts there, and 0 inside a step.
 */
export function resolveStrandZTargets(
  geometry: KnotGeometry,
  topology: KnotTopology | undefined,
  weaveHeight: number,
): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const strand of geometry.strands) {
    const len = strand.closed ? strand.segments.length : strand.segments.length + 1;
    result.set(strand.strandId, new Array<number>(len).fill(0));
  }

  if (weaveHeight === 0 || geometry.bridges.length === 0) {
    return result;
  }

  for (const entry of resolveBridgeSegmentIndices(geometry, topology)) {
    const { bridge, overStrand, underStrand, overSegmentIndex, underSegmentIndex } = entry;
    if (!overStrand || !underStrand) {
      continue;
    }

    if (overSegmentIndex >= 0 && overStrand.segments.length > 0) {
      const overTargets = result.get(bridge.overStrandId)!;
      const idx = overStrand.closed ? (overSegmentIndex + 1) % overStrand.segments.length : overSegmentIndex + 1;
      overTargets[idx] = weaveHeight;
    }
    if (underSegmentIndex >= 0 && underStrand.segments.length > 0) {
      const underTargets = result.get(bridge.underStrandId)!;
      const idx = underStrand.closed ? (underSegmentIndex + 1) % underStrand.segments.length : underSegmentIndex + 1;
      underTargets[idx] = -weaveHeight;
    }
  }

  return result;
}

/** The part `u0`..`u1` of one step's eased climb from `z0` to `z1` that a span covers. */
interface SpanRamp {
  readonly z0: number;
  readonly z1: number;
  readonly u0: number;
  readonly u1: number;
}

/** Ramps per segment: each strand step climbs once, so a bent step shares its climb between its runs by length. */
function buildSpanRamps(strand: StrandCurve, zTargets: readonly number[]): SpanRamp[] {
  const { segments, closed } = strand;
  const n = segments.length;
  const ramps: SpanRamp[] = [];
  for (let step = 0; step < stepCount(strand); step++) {
    const [first, last] = stepSegmentRange(strand, step);
    const z0 = zTargets[first]!;
    const z1 = closed ? zTargets[(last + 1) % n]! : zTargets[last + 1]!;
    const lengths = segments.slice(first, last + 1).map((seg) => approxCubicBezierLength(seg));
    const total = lengths.reduce((sum, l) => sum + l, 0);
    let covered = 0;
    lengths.forEach((l, k) => {
      const u0 = k === 0 ? 0 : covered / total;
      covered += l;
      ramps.push({ z0, z1, u0, u1: k === lengths.length - 1 ? 1 : covered / total });
    });
  }
  return ramps;
}

function sampleSpan3d(
  seg: CubicBezier,
  { z0, z1, u0, u1 }: SpanRamp,
  chordTolerance: number,
  minSamples: number,
  ribbonHalfWidth: number,
): SpanSample[] {
  const tolSq = chordTolerance * chordTolerance;
  let tValues: number[] = [0];

  // Uniform baseline intervals ensure smooth Z-wave sampling even on straight XY spans.
  const baseSteps = Math.max(2, minSamples);
  let rem = seg;
  for (let s = 0; s < baseSteps; s++) {
    const tStart = s / baseSteps;
    const tEnd = (s + 1) / baseSteps;
    let piece: CubicBezier;
    if (s === baseSteps - 1) {
      piece = rem;
    } else {
      const localSplit = 1 / (baseSteps - s);
      const split = splitCubicBezier(rem, localSplit);
      piece = split.left;
      rem = split.right;
    }
    collectFlatParams(piece, tStart, tEnd, tolSq, MAX_ADAPTIVE_DEPTH, tValues);
  }

  if (hasEar(seg)) {
    const earParams = sampleEar(seg, ribbonHalfWidth, chordTolerance);
    tValues = [...new Set([...tValues, ...earParams])].sort((a, b) => a - b);
  }

  const samples: SpanSample[] = new Array<SpanSample>(tValues.length);
  for (let i = 0; i < tValues.length; i++) {
    const t = tValues[i]!;
    const xy = evalCubicBezier(seg, t);
    const u = u0 + (u1 - u0) * t;
    const s = 0.5 * (1 - Math.cos(Math.PI * u));
    const z = z0 + (z1 - z0) * s;

    let tx: number;
    let ty: number;
    let tz: number;
    const isLevel = u <= 1e-9 || u >= 1 - 1e-9 || z0 === z1;
    if ((t <= 1e-9 || t >= 1 - 1e-9) && isLevel) {
      const tan2 = cubicBezierTangent(seg, t);
      tx = tan2.x;
      ty = tan2.y;
      tz = 0;
    } else {
      const dxy = evalCubicBezierDerivative(seg, t);
      const dz = (z1 - z0) * (u1 - u0) * 0.5 * Math.PI * Math.sin(Math.PI * u);
      const mag = Math.hypot(dxy.x, dxy.y, dz);
      if (mag > 1e-12) {
        tx = dxy.x / mag;
        ty = dxy.y / mag;
        tz = dz / mag;
      } else {
        const tan2 = cubicBezierTangent(seg, t);
        tx = tan2.x;
        ty = tan2.y;
        tz = 0;
      }
    }

    const ear = hasEar(seg) ? { segment: seg, params: tValues, index: i } : undefined;
    const sample = { x: xy.x, y: xy.y, z, tx, ty, tz, ear };
    samples[i] = seg.taper ? { ...sample, width: widthScaleAt(seg, t) } : sample;
  }
  return samples;
}

function makeFrameFromTangent(sample: SpanSample, isMiter = false): SweepRing {
  const horizLen = Math.hypot(sample.tx, sample.ty);
  const nx = horizLen > 1e-12 ? -sample.ty / horizLen : 0;
  const ny = horizLen > 1e-12 ? sample.tx / horizLen : 1;
  // B = T x N where Nz = 0
  const bx = -sample.tz * ny;
  const by = sample.tz * nx;
  const bz = sample.tx * ny - sample.ty * nx;
  const bLen = Math.hypot(bx, by, bz);
  const skew = sample.skew ?? 0;

  return {
    cx: sample.x,
    cy: sample.y,
    cz: sample.z,
    nx: nx + skew * ny,
    ny: ny - skew * nx,
    bx: bLen > 1e-12 ? bx / bLen : 0,
    by: bLen > 1e-12 ? by / bLen : 0,
    bz: bLen > 1e-12 ? bz / bLen : 1,
    isMiter,
    width: sample.width,
    ear: sample.ear,
    widthScale: sample.width ?? 1,
  };
}

function spanArcLength(samples: readonly SpanSample[]): number {
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return total;
}

function trimSpanTail(samples: SpanSample[], trimDist: number): SpanSample[] {
  if (samples.length <= 2) {
    return samples.slice(0, 1);
  }
  let acc = 0;
  let cutIdx = samples.length - 1;
  for (let i = samples.length - 1; i >= 1; i--) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    acc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (acc >= trimDist || i === 1) {
      cutIdx = i - 1;
      break;
    }
  }
  return samples.slice(0, Math.max(1, cutIdx + 1));
}

function trimSpanHead(samples: SpanSample[], trimDist: number): SpanSample[] {
  if (samples.length <= 2) {
    return samples.slice(samples.length - 1);
  }
  let acc = 0;
  let cutIdx = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i]!;
    const b = samples[i + 1]!;
    acc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (acc >= trimDist || i === samples.length - 2) {
      cutIdx = i + 1;
      break;
    }
  }
  return samples.slice(Math.min(samples.length - 1, cutIdx));
}

function buildCornerFilletSamples(
  a: SpanSample,
  b: SpanSample,
  cornerPt: SpanSample,
  steps: number,
  minTurnExtent: number,
): SpanSample[] {
  const tInLen = Math.hypot(a.tx, a.ty) || 1;
  const tInX = a.tx / tInLen;
  const tInY = a.ty / tInLen;
  const tOutLen = Math.hypot(b.tx, b.ty) || 1;
  const tOutX = b.tx / tOutLen;
  const tOutY = b.ty / tOutLen;

  const chordAB = Math.hypot(b.x - a.x, b.y - a.y);
  const dIn = Math.hypot(cornerPt.x - a.x, cornerPt.y - a.y);
  const dOut = Math.hypot(b.x - cornerPt.x, b.y - cornerPt.y);

  // For hairpin/cusp turns where A and B are close, ensure handle pushes smoothly into the turn
  const handleIn = Math.max(0.55 * dIn, 0.35 * chordAB, minTurnExtent);
  const handleOut = Math.max(0.55 * dOut, 0.35 * chordAB, minTurnExtent);

  const p0: Vec2 = { x: a.x, y: a.y };
  const p1: Vec2 = { x: a.x + tInX * handleIn, y: a.y + tInY * handleIn };
  const p2: Vec2 = { x: b.x - tOutX * handleOut, y: b.y - tOutY * handleOut };
  const p3: Vec2 = { x: b.x, y: b.y };
  const bez: CubicBezier = { p0, p1, p2, p3 };

  const out: SpanSample[] = [];
  const k = Math.max(2, steps);
  for (let i = 1; i < k; i++) {
    const t = i / k;
    const pt = evalCubicBezier(bez, t);
    const tan = cubicBezierTangent(bez, t);
    const z = a.z + (b.z - a.z) * 0.5 * (1 - Math.cos(Math.PI * t));
    out.push({
      x: pt.x,
      y: pt.y,
      z,
      tx: tan.x,
      ty: tan.y,
      tz: 0,
      width: (a.width ?? 1) + ((b.width ?? 1) - (a.width ?? 1)) * t,
    });
  }
  return out;
}

type CornerKind =
  | { readonly type: "smooth" }
  | { readonly type: "miter"; readonly ring: SweepRing }
  | { readonly type: "fillet"; readonly trimIn: number; readonly trimOut: number; readonly corner: SpanSample };

/** Share of a straight strand's span that a corner with a fillet keeps clear of the next bend. */
const FILLET_RESERVE_RATIO = 0.55;

function toMiterRing({ center, lateral }: BendSection, { z, width }: SpanSample): SweepRing {
  return {
    cx: center.x,
    cy: center.y,
    cz: z,
    nx: lateral.x,
    ny: lateral.y,
    bx: 0,
    by: 0,
    bz: 1,
    isMiter: true,
    width,
    widthScale: width ?? 1,
  };
}

/** The bend at the start of span `j`, or null where the strand runs on smoothly (never at open start). */
function bendAt(rawSpans: readonly (readonly SpanSample[])[], j: number, closed: boolean): Bend | null {
  if (!closed && j === 0) {
    return null;
  }
  const sIn = rawSpans[(j - 1 + rawSpans.length) % rawSpans.length]!;
  const endIn = sIn[sIn.length - 1]!;
  const startOut = rawSpans[j]![0]!;
  const tInLen = Math.hypot(endIn.tx, endIn.ty) || 1;
  const tOutLen = Math.hypot(startOut.tx, startOut.ty) || 1;
  const tangentIn = { x: endIn.tx / tInLen, y: endIn.ty / tInLen };
  const tangentOut = { x: startOut.tx / tOutLen, y: startOut.ty / tOutLen };
  if (bendCos({ tangentIn, tangentOut }) >= CORNER_COS_THRESHOLD) {
    return null;
  }
  return { point: { x: startOut.x, y: startOut.y }, tangentIn, tangentOut };
}

function bendCos({ tangentIn, tangentOut }: Pick<Bend, "tangentIn" | "tangentOut">): number {
  return clamp(tangentIn.x * tangentOut.x + tangentIn.y * tangentOut.y, -1, 1);
}

function isStraight(span: readonly SpanSample[]): boolean {
  const { tx, ty } = span[0]!;
  return span.every((s) => Math.abs(s.tx * ty - s.ty * tx) < 1e-6);
}

/** Sections for every bend of a strand planned together, so that runs shorter than the ribbon is wide stay clean. */
function planStrandBends(
  bends: readonly (Bend | null)[],
  spanLengths: readonly number[],
  /** Half the ribbon's width at the start of each span. */
  halfWidths: readonly number[],
  closed: boolean,
): (BendSection | null)[] {
  const n = bends.length;
  const corners = bends.flatMap((bend, j) => (bend ? [j] : []));
  if (corners.length === 0) {
    return new Array<BendSection | null>(n).fill(null);
  }
  const sections = new Array<BendSection | null>(n).fill(null);
  if (!closed) {
    const sumRange = (from: number, to: number): number => {
      let acc = 0;
      for (let k = from; k < to; k++) acc += spanLengths[k]!;
      return acc;
    };
    const virtualBends: (Bend | null)[] = [
      ...corners.map((j) => (Math.acos(bendCos(bends[j]!)) <= MITER_MAX_ANGLE_RAD ? bends[j]! : null)),
      null,
    ];
    const runs: BendRun[] = corners.map((j, i) => {
      const startSpan = i === 0 ? 0 : corners[i - 1]!;
      return {
        length: sumRange(startSpan, j),
        reservedAtStart: i === 0 ? 0 : FILLET_RESERVE_RATIO * spanLengths[startSpan]!,
        reservedAtEnd: FILLET_RESERVE_RATIO * spanLengths[j - 1]!,
      };
    });
    const lastCorner = corners[corners.length - 1]!;
    runs.push({
      length: sumRange(lastCorner, n),
      reservedAtStart: FILLET_RESERVE_RATIO * spanLengths[lastCorner]!,
      reservedAtEnd: 0,
    });
    const planned = planBendSections(virtualBends, runs, [...corners.map((j) => halfWidths[j]!), halfWidths[0]!]);
    corners.forEach((j, i) => {
      sections[j] = planned[i]!;
    });
    return sections;
  }

  const runs = corners.map((j, i): BendRun => {
    const prev = corners[(i - 1 + corners.length) % corners.length]!;
    let length = 0;
    for (let k = prev; length === 0 || k !== j; k = (k + 1) % n) {
      length += spanLengths[k]!;
    }
    return {
      length,
      reservedAtStart: FILLET_RESERVE_RATIO * spanLengths[prev]!,
      reservedAtEnd: FILLET_RESERVE_RATIO * spanLengths[(j - 1 + n) % n]!,
    };
  });
  const planned = planBendSections(
    corners.map((j) => (Math.acos(bendCos(bends[j]!)) <= MITER_MAX_ANGLE_RAD ? bends[j]! : null)),
    runs,
    corners.map((j) => halfWidths[j]!),
  );
  corners.forEach((j, i) => {
    sections[j] = planned[i]!;
  });
  return sections;
}

function buildSweepRingsForStrand(
  strand: StrandCurve,
  zTargets: readonly number[],
  ribbonWidth: number,
  halfThickness: number,
  quality: MeshQualityConfig,
  planBends: boolean,
): SweepRing[] {
  const n = strand.segments.length;
  const chordTol = Math.max(1e-6, ribbonWidth * quality.chordRatio);
  const ramps = buildSpanRamps(strand, zTargets);
  const rawSpans: SpanSample[][] = new Array<SpanSample[]>(n);
  for (let i = 0; i < n; i++) {
    rawSpans[i] = sampleSpan3d(
      strand.segments[i]!,
      ramps[i]!,
      chordTol,
      quality.minSamplesPerSpan,
      ribbonWidth / 2,
    );
  }
  return buildSweepRingsForSpans(rawSpans, ribbonWidth, quality, {
    planBends,
    // Only a bend inside a step can sit on a slope, where rings lean toward the miter plane.
    leanReaches: ramps.map((ramp) => (ramp.u0 > 0 ? halfThickness : 0)),
    closed: strand.closed,
  });
}

interface SweepBendOptions {
  /** Plan all bends together, so that runs shorter than the ribbon is wide stay clean. */
  readonly planBends?: boolean;
  /** How far rings lean toward the miter plane at the bend starting each span. */
  readonly leanReaches?: readonly number[];
  /** Whether the spans form a closed loop (default `true`). */
  readonly closed?: boolean;
}

/** Join consecutive spans of a sweep path, mitering or filleting the corners between them. */
export function buildSweepRingsForSpans(
  rawSpans: readonly (readonly SpanSample[])[],
  ribbonWidth: number,
  quality: MeshQualityConfig,
  { planBends = false, leanReaches = [], closed = true }: SweepBendOptions = {},
): SweepRing[] {
  const n = rawSpans.length;
  if (n === 0) {
    return [];
  }
  const maxLateralReach = ribbonWidth * 0.5;
  const spanLengths = rawSpans.map(spanArcLength);
  const bends = rawSpans.map((_, j) => bendAt(rawSpans, j, closed));
  const halfWidths = rawSpans.map((span) => maxLateralReach * (span[0]!.width ?? 1));
  const planned = planBends ? planStrandBends(bends, spanLengths, halfWidths, closed) : [];

  // Corner handling at each junction `j` (between end of span `j-1` and start of span `j`).
  const corners = bends.map((bend, j): CornerKind => {
    if (!bend) {
      return { type: "smooth" };
    }
    const corner = rawSpans[j]![0]!;
    const section = planned[j];
    if (section) {
      return { type: "miter", ring: toMiterRing(section, corner) };
    }
    const turnAngle = Math.acos(bendCos(bend));
    const lenIn = spanLengths[(j - 1 + n) % n]!;
    const lenOut = spanLengths[j]!;
    if (turnAngle <= MITER_MAX_ANGLE_RAD || corner.isTip) {
      // Check how much span remains behind/ahead of the miter plane
      const minClearance = Math.max(1e-4 * ribbonWidth, halfWidths[j]! * Math.tan(turnAngle * 0.5) * 1.05);
      if (minClearance <= 0.45 * lenIn && minClearance <= 0.45 * lenOut) {
        return { type: "miter", ring: toMiterRing(miterSection(bend), corner) };
      }
    }
    const trimIn = Math.min(0.35 * lenIn, Math.max(0.25 * halfWidths[j]!, 0.08 * lenIn));
    const trimOut = Math.min(0.35 * lenOut, Math.max(0.25 * halfWidths[j]!, 0.08 * lenOut));
    return { type: "fillet", trimIn, trimOut, corner };
  });

  // Trim spans according to junction rules
  const trimmedSpans: SpanSample[][] = rawSpans.map((s) => s.slice());
  planned.forEach((section, j) => {
    for (let k = j; section?.fansToNext && (k === j || !bends[k]); ) {
      trimmedSpans[k] = [];
      if (!closed && k + 1 >= n) break;
      k = (k + 1) % n;
    }
  });
  const cornerStart = closed ? 0 : 1;
  for (let j = cornerStart; j < n; j++) {
    const corner = corners[j]!;
    const prevIdx = (j - 1 + n) % n;
    if (corner.type === "miter") {
      const { ring } = corner;
      const lateralLen = Math.hypot(ring.nx, ring.ny);
      const planeX = ring.ny / lateralLen;
      const planeY = -ring.nx / lateralLen;
      const planeEps = 1e-4 * ribbonWidth;
      const leanReach = leanReaches[j] ?? 0;
      const isClear = (pt: SpanSample, travel: 1 | -1): boolean => {
        const frame = makeFrameFromTangent(pt);
        const ahead = travel * ((pt.x - ring.cx) * planeX + (pt.y - ring.cy) * planeY);
        const reach =
          maxLateralReach * (pt.width ?? 1) * Math.abs(frame.nx * planeX + frame.ny * planeY) +
          leanReach * Math.abs(frame.bx * planeX + frame.by * planeY);
        return ahead - reach > planeEps;
      };

      /** Remove the samples next to the corner whose lateral envelope crosses the miter plane. */
      const trimRun = (travel: 1 | -1): void => {
        for (let k = travel === 1 ? j : prevIdx, left = n; left > 0; left--) {
          const span = trimmedSpans[k]!;
          const atOpenEnd = !closed && ((travel === 1 && k === n - 1) || (travel === -1 && k === 0));
          const farCorner = atOpenEnd ? ({ type: "smooth" } as const) : corners[travel === 1 ? (k + 1) % n : k]!;
          // Sections of a curved span can cross the plane well away from the corner, so it always keeps one.
          const minKept =
            !atOpenEnd && planBends && farCorner.type !== "fillet" && isStraight(rawSpans[k]!) ? 0 : 1;
          while (span.length > minKept && !isClear(travel === 1 ? span[0]! : span[span.length - 1]!, travel)) {
            if (travel === 1) span.shift();
            else span.pop();
          }
          if (atOpenEnd || span.length > 0 || farCorner.type !== "smooth") {
            break;
          }
          k = (k + travel + n) % n;
        }
      };
      trimRun(-1);
      trimRun(1);
    } else if (corner.type === "fillet") {
      trimmedSpans[prevIdx] = trimSpanTail(trimmedSpans[prevIdx]!, corner.trimIn);
      trimmedSpans[j] = trimSpanHead(trimmedSpans[j]!, corner.trimOut);
    }
  }

  // Assemble sequence of rings
  const rings: SweepRing[] = [];
  const minDistSq = (1e-5 * ribbonWidth) * (1e-5 * ribbonWidth);

  const pushRing = (ring: SweepRing): void => {
    const prev = rings[rings.length - 1];
    if (prev && !ring.isMiter && !prev.isMiter) {
      const dx = ring.cx - prev.cx;
      const dy = ring.cy - prev.cy;
      const dz = ring.cz - prev.cz;
      if (dx * dx + dy * dy + dz * dz <= minDistSq) {
        return;
      }
    }
    rings.push(ring);
  };

  for (let j = 0; j < n; j++) {
    const corner = corners[j]!;
    const prevIdx = (j - 1 + n) % n;
    const prevSpan = trimmedSpans[prevIdx]!;
    const currSpan = trimmedSpans[j]!;

    if (closed || j > 0) {
      if (corner.type === "miter") {
        pushRing(corner.ring);
      } else if (corner.type === "fillet") {
        const a = prevSpan[prevSpan.length - 1]!;
        const b = currSpan[0]!;
        const filletSamples = buildCornerFilletSamples(
          a,
          b,
          corner.corner,
          quality.cornerTurnSteps,
          0.18 * halfWidths[j]!,
        );
        for (const fs of filletSamples) {
          pushRing(makeFrameFromTangent(fs));
        }
      }
    }

    for (const sample of currSpan) {
      pushRing(makeFrameFromTangent(sample));
    }
  }

  // Deduplicate wrap-around seam if first and last rings coincide on closed loops
  while (closed && rings.length > 3) {
    const first = rings[0]!;
    const last = rings[rings.length - 1]!;
    if (first.isMiter || last.isMiter) {
      break;
    }
    const dx = first.cx - last.cx;
    const dy = first.cy - last.cy;
    const dz = first.cz - last.cz;
    if (dx * dx + dy * dy + dz * dz <= minDistSq) {
      rings.pop();
    } else {
      break;
    }
  }

  // Clamp widthScale on non-miter consecutive ring steps so inner profile edge never folds backward
  const m = rings.length;
  const clampLimit = closed ? m : m - 1;
  for (let i = 0; i < clampLimit; i++) {
    const r0 = rings[i]!;
    const r1 = rings[(i + 1) % m]!;
    if (r0.isMiter || r1.isMiter) {
      continue;
    }
    const chord = Math.hypot(r1.cx - r0.cx, r1.cy - r0.cy, r1.cz - r0.cz);
    const dNx = r1.nx - r0.nx;
    const dNy = r1.ny - r0.ny;
    const dN = Math.hypot(dNx, dNy);
    if (dN > 1e-6 && maxLateralReach > 1e-12) {
      const safeScale = Math.max((0.72 * chord) / (maxLateralReach * dN), MIN_WIDTH_SCALE);
      if (safeScale < r0.widthScale) r0.widthScale = safeScale;
      if (safeScale < r1.widthScale) r1.widthScale = safeScale;
    }
  }

  return rings;
}

export interface SweepProfileOptions {
  readonly closed?: boolean;
  readonly endCap?: EndCapStyle;
  readonly profileKind?: ExtrusionProfile;
  readonly capSteps?: number;
  /** Overrides the horizontal position of a cross-section point, given its ring and lateral offset. */
  readonly placeAt?: EarShell["placeAt"];
}

function ringTravelUnit(ring: SweepRing): Vec3 {
  const nLen = Math.hypot(ring.nx, ring.ny) || 1;
  const nux = ring.nx / nLen;
  const nuy = ring.ny / nLen;
  // T = N x B with Nz = 0
  const tx = nuy * ring.bz;
  const ty = -nux * ring.bz;
  const tz = nux * ring.by - nuy * ring.bx;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  return { x: tx / tLen, y: ty / tLen, z: tz / tLen };
}

function appendOpenEndCap(
  positions: number[],
  indices: number[],
  ring: SweepRing,
  ringBaseIdx: number,
  profile: readonly ProfileVertex2d[],
  uOffset: number,
  isStart: boolean,
  endCap: EndCapStyle,
  profileKind: ExtrusionProfile,
  capSteps: number,
): void {
  const profCount = profile.length;
  if (profCount < 3) {
    return;
  }

  const pushTri = (a: number, b: number, c: number): void => {
    if (isStart) {
      indices.push(b, a, c);
    } else {
      indices.push(a, b, c);
    }
  };

  if (endCap === "flat") {
    for (let j = 1; j < profCount - 1; j++) {
      pushTri(ringBaseIdx, ringBaseIdx + j, ringBaseIdx + j + 1);
    }
    return;
  }

  const tHat = ringTravelUnit(ring);
  const dirSign = isStart ? -1 : 1;
  const ax = dirSign * tHat.x;
  const ay = dirSign * tHat.y;
  const az = dirSign * tHat.z;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of profile) {
    if (pt.u < minU) minU = pt.u;
    if (pt.u > maxU) maxU = pt.u;
    if (pt.v < minV) minV = pt.v;
    if (pt.v > maxV) maxV = pt.v;
  }
  const capRadius = 0.5 * (maxU - minU) * ring.widthScale;
  const steps = Math.max(3, capSteps);
  const useSpine = (profileKind === "flat" || profileKind === "beveled") && profCount % 2 === 0;
  const vAnchor = profileKind === "tube" ? 0.5 * (minV + maxV) : minV;

  const pushCapVertex = (uCoord: number, vCoord: number, tCoord: number): number => {
    const idx = positions.length / 3;
    positions.push(
      ring.cx + uCoord * ring.nx + vCoord * ring.bx + tCoord * ax,
      ring.cy + uCoord * ring.ny + vCoord * ring.by + tCoord * ay,
      ring.cz + vCoord * ring.bz + tCoord * az,
    );
    return idx;
  };

  if (endCap === "square") {
    const endBase = positions.length / 3;
    for (const { u, v } of profile) {
      pushCapVertex((uOffset + u) * ring.widthScale, v, capRadius);
    }
    for (let j = 0; j < profCount; j++) {
      const nextJ = (j + 1) % profCount;
      pushTri(ringBaseIdx + j, ringBaseIdx + nextJ, endBase + j);
      pushTri(ringBaseIdx + nextJ, endBase + nextJ, endBase + j);
    }
    for (let j = 1; j < profCount - 1; j++) {
      pushTri(endBase, endBase + j, endBase + j + 1);
    }
    return;
  }

  let prevBase = ringBaseIdx;
  for (let step = 1; step < steps; step++) {
    const alpha = (Math.PI * 0.5 * step) / steps;
    const cosA = Math.cos(alpha);
    const tCoord = capRadius * Math.sin(alpha);
    const nextBase = positions.length / 3;
    for (let j = 0; j < profCount; j++) {
      const pt = profile[j]!;
      const uCoord = (uOffset + pt.u * cosA) * ring.widthScale;
      const vCoord = useSpine ? pt.v : vAnchor + (pt.v - vAnchor) * cosA;
      pushCapVertex(uCoord, vCoord, tCoord);
    }
    for (let j = 0; j < profCount; j++) {
      const nextJ = (j + 1) % profCount;
      const p00 = prevBase + j;
      const p01 = prevBase + nextJ;
      const p10 = nextBase + j;
      const p11 = nextBase + nextJ;
      pushTri(p00, p01, p10);
      pushTri(p01, p11, p10);
    }
    prevBase = nextBase;
  }

  const uCenter = uOffset * ring.widthScale;
  if (useSpine) {
    const halfCount = profCount / 2;
    const spineIndices: number[] = [];
    for (let j = 0; j < halfCount; j++) {
      spineIndices.push(pushCapVertex(uCenter, profile[j]!.v, capRadius));
    }
    for (let j = 0; j < halfCount - 1; j++) {
      const s0 = spineIndices[j]!;
      const s1 = spineIndices[j + 1]!;
      pushTri(prevBase + j, prevBase + j + 1, s0);
      pushTri(prevBase + j + 1, s1, s0);

      const rTop = profCount - 2 - j;
      const rBot = profCount - 1 - j;
      pushTri(prevBase + rTop, prevBase + rBot, s1);
      pushTri(prevBase + rBot, s0, s1);
    }
    pushTri(prevBase + halfCount - 1, prevBase + halfCount, spineIndices[halfCount - 1]!);
    pushTri(prevBase + profCount - 1, prevBase, spineIndices[0]!);
  } else {
    const poleIdx = pushCapVertex(uCenter, vAnchor, capRadius);
    for (let j = 0; j < profCount; j++) {
      const nextJ = (j + 1) % profCount;
      pushTri(prevBase + j, prevBase + nextJ, poleIdx);
    }
  }
}

export function sweepRingsWithProfile(
  rings: readonly SweepRing[],
  profile: readonly ProfileVertex2d[],
  uOffset: number,
  options: SweepProfileOptions = {},
): TriangleMesh {
  const closed = options.closed ?? true;
  const endCap = options.endCap ?? "flat";
  const profileKind = options.profileKind ?? "dome";
  const capSteps = options.capSteps ?? 6;
  const ringCount = rings.length;
  const profCount = profile.length;
  const positionsArr: number[] = new Array<number>(ringCount * profCount * 3);

  for (let i = 0; i < ringCount; i++) {
    const ring = rings[i]!;
    const s = ring.widthScale;
    for (let j = 0; j < profCount; j++) {
      const pt = profile[j]!;
      const u = (pt.u + uOffset) * s;
      const v = pt.v;
      const idx = (i * profCount + j) * 3;
      const placed = options.placeAt?.(ring, pt.u + uOffset);
      positionsArr[idx] = (placed?.x ?? ring.cx + u * ring.nx) + v * ring.bx;
      positionsArr[idx + 1] = (placed?.y ?? ring.cy + u * ring.ny) + v * ring.by;
      positionsArr[idx + 2] = ring.cz + v * ring.bz;
    }
  }

  const indicesArr: number[] = [];
  const sideSegments = closed ? ringCount : ringCount - 1;
  for (let i = 0; i < sideSegments; i++) {
    const nextI = (i + 1) % ringCount;
    const base0 = i * profCount;
    const base1 = nextI * profCount;
    for (let j = 0; j < profCount; j++) {
      const nextJ = (j + 1) % profCount;
      const p00 = base0 + j;
      const p01 = base0 + nextJ;
      const p10 = base1 + j;
      const p11 = base1 + nextJ;

      indicesArr.push(p00, p01, p10);
      indicesArr.push(p01, p11, p10);
    }
  }

  if (!closed && ringCount >= 2) {
    appendOpenEndCap(positionsArr, indicesArr, rings[0]!, 0, profile, uOffset, true, endCap, profileKind, capSteps);
    appendOpenEndCap(
      positionsArr,
      indicesArr,
      rings[ringCount - 1]!,
      (ringCount - 1) * profCount,
      profile,
      uOffset,
      false,
      endCap,
      profileKind,
      capSteps,
    );
  }

  const positions = new Float32Array(positionsArr);
  const indices = new Uint32Array(indicesArr);
  return {
    positions,
    indices,
    bounds: computeBounds3d(positions),
  };
}

/**
 * Sweep watertight 2-manifold triangle shells for a single strand curve.
 * Emits 1 shell for `"solid"` / `"outlined"` or 2 parallel rail shells for `"double"`.
 * `planBends` fits close bends together; without it each corner only looks at the spans beside it.
 */
export function sweepStrandMeshes(
  strand: StrandCurve,
  zTargets: readonly number[],
  ribbonWidth: number,
  thickness: number,
  profile: ExtrusionProfile,
  radialSegments: number,
  quality: MeshQualityConfig,
  railConfigs: readonly { readonly halfWidth: number; readonly uOffset: number }[],
  planBends: boolean,
  endCap: EndCapStyle = "flat",
): TriangleMesh[] {
  const halfThickness = thickness * 0.5;
  const rings = buildSweepRingsForStrand(strand, zTargets, ribbonWidth, halfThickness, quality, planBends);
  if (rings.length < (strand.closed ? 3 : 2)) {
    return [];
  }
  const capSteps = Math.max(4, Math.ceil(quality.domeSegments * 0.5));
  return railConfigs.map((rail) => {
    const prof = buildCrossSectionProfile(profile, rail.halfWidth, halfThickness, radialSegments);
    const shell = fitShellToEars(rings, ribbonWidth / 2, rail);
    return sweepRingsWithProfile(shell.rings, prof, rail.uOffset, {
      placeAt: shell.placeAt,
      closed: strand.closed,
      endCap,
      profileKind: profile,
      capSteps,
    });
  });
}
