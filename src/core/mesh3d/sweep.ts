import type { StrandCurve } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import {
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  evalCubicBezierDerivative,
  splitCubicBezier,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import type { MeshQualityConfig } from "./params.ts";
import { buildCrossSectionProfile, type ProfileVertex2d } from "./profiles.ts";
import type { BoundingBox3d, ExtrusionProfile, TriangleMesh } from "./types.ts";

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface SpanSample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
}

interface SweepRing {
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
  /** Width scale factor in (0, 1] for inner-safe tight turns. */
  widthScale: number;
}

const MAX_ADAPTIVE_DEPTH = 8;
const CORNER_COS_THRESHOLD = 1 - 1e-4;
const MITER_MAX_ANGLE_RAD = (115 * Math.PI) / 180;
const MIN_WIDTH_SCALE = 0.04;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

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

function findBestJunctionStepIndex(
  strand: StrandCurve,
  crossingPoint: Vec2,
  targetTangent: Vec2,
  preferAligned: boolean,
  excludeStepIndex?: number,
): number {
  const segs = strand.segments;
  let bestIdx = -1;
  let bestDist = Infinity;
  let bestScore = -Infinity;

  for (let i = 0; i < segs.length; i++) {
    if (i === excludeStepIndex) {
      continue;
    }
    const d = dist(segs[i]!.p3, crossingPoint);
    if (d > 1e-3 && d >= bestDist) {
      continue;
    }
    const tan = cubicBezierTangent(segs[i]!, 1);
    const alignment = dot(tan, targetTangent);
    const score = preferAligned ? alignment : -Math.abs(alignment);
    if (d < bestDist - 1e-6 || (Math.abs(d - bestDist) <= 1e-6 && score > bestScore)) {
      bestDist = d;
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Resolve junction Z elevations per strand.
 * `zTargets[i]` is the Z height at `strand.segments[i].p0` (end of step `(i - 1 + n) % n`).
 */
export function resolveStrandZTargets(
  geometry: KnotGeometry,
  topology: KnotTopology | undefined,
  weaveHeight: number,
): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const strandById = new Map<string, StrandCurve>();
  for (const strand of geometry.strands) {
    result.set(strand.strandId, new Array<number>(strand.segments.length).fill(0));
    strandById.set(strand.strandId, strand);
  }

  if (weaveHeight === 0 || geometry.bridges.length === 0) {
    return result;
  }

  const topoMatches =
    topology !== undefined && topology.crossings.length === geometry.bridges.length;

  for (let i = 0; i < geometry.bridges.length; i++) {
    const bridge = geometry.bridges[i]!;
    let overStepIndex = -1;
    let underStepIndex = -1;

    if (topoMatches) {
      const c = topology!.crossings[i]!;
      if (
        c.overStrandId === bridge.overStrandId &&
        c.underStrandId === bridge.underStrandId
      ) {
        overStepIndex = c.overStepIndex;
        underStepIndex = c.underStepIndex;
      }
    }

    const overStrand = strandById.get(bridge.overStrandId);
    const underStrand = strandById.get(bridge.underStrandId);
    if (!overStrand || !underStrand) {
      continue;
    }

    if (overStepIndex < 0 || underStepIndex < 0) {
      const inTan = cubicBezierTangent(bridge.inSegment, 1);
      overStepIndex = findBestJunctionStepIndex(
        overStrand,
        bridge.crossingPoint,
        inTan,
        true,
      );
      underStepIndex = findBestJunctionStepIndex(
        underStrand,
        bridge.crossingPoint,
        inTan,
        false,
        bridge.underStrandId === bridge.overStrandId ? overStepIndex : undefined,
      );
    }

    if (overStepIndex >= 0 && overStrand.segments.length > 0) {
      const overTargets = result.get(bridge.overStrandId)!;
      overTargets[(overStepIndex + 1) % overStrand.segments.length] = weaveHeight;
    }
    if (underStepIndex >= 0 && underStrand.segments.length > 0) {
      const underTargets = result.get(bridge.underStrandId)!;
      underTargets[(underStepIndex + 1) % underStrand.segments.length] = -weaveHeight;
    }
  }

  return result;
}

function maxDeviationSq(b: CubicBezier): number {
  const l1x = (2 * b.p0.x + b.p3.x) / 3;
  const l1y = (2 * b.p0.y + b.p3.y) / 3;
  const l2x = (b.p0.x + 2 * b.p3.x) / 3;
  const l2y = (b.p0.y + 2 * b.p3.y) / 3;
  const d1x = b.p1.x - l1x;
  const d1y = b.p1.y - l1y;
  const d2x = b.p2.x - l2x;
  const d2y = b.p2.y - l2y;
  return 0.5625 * Math.max(d1x * d1x + d1y * d1y, d2x * d2x + d2y * d2y);
}

function collectAdaptiveT(
  sub: CubicBezier,
  t0: number,
  t1: number,
  tolSq: number,
  depth: number,
  outT: number[],
): void {
  if (depth >= MAX_ADAPTIVE_DEPTH || maxDeviationSq(sub) <= tolSq) {
    outT.push(t1);
    return;
  }
  const { left, right } = splitCubicBezier(sub, 0.5);
  const tMid = 0.5 * (t0 + t1);
  collectAdaptiveT(left, t0, tMid, tolSq, depth + 1, outT);
  collectAdaptiveT(right, tMid, t1, tolSq, depth + 1, outT);
}

function sampleSpan3d(
  seg: CubicBezier,
  z0: number,
  z1: number,
  chordTolerance: number,
  minSamples: number,
): SpanSample[] {
  const tolSq = chordTolerance * chordTolerance;
  const tValues: number[] = [0];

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
    collectAdaptiveT(piece, tStart, tEnd, tolSq, 0, tValues);
  }

  const samples: SpanSample[] = new Array<SpanSample>(tValues.length);
  for (let i = 0; i < tValues.length; i++) {
    const t = tValues[i]!;
    const xy = evalCubicBezier(seg, t);
    const s = 0.5 * (1 - Math.cos(Math.PI * t));
    const z = z0 + (z1 - z0) * s;

    let tx: number;
    let ty: number;
    let tz: number;
    if (t <= 1e-9 || t >= 1 - 1e-9) {
      const tan2 = cubicBezierTangent(seg, t);
      tx = tan2.x;
      ty = tan2.y;
      tz = 0;
    } else {
      const dxy = evalCubicBezierDerivative(seg, t);
      const dz = (z1 - z0) * 0.5 * Math.PI * Math.sin(Math.PI * t);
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

    samples[i] = { x: xy.x, y: xy.y, z, tx, ty, tz };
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

  return {
    cx: sample.x,
    cy: sample.y,
    cz: sample.z,
    nx,
    ny,
    bx: bLen > 1e-12 ? bx / bLen : 0,
    by: bLen > 1e-12 ? by / bLen : 0,
    bz: bLen > 1e-12 ? bz / bLen : 1,
    isMiter,
    widthScale: 1,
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
    });
  }
  return out;
}

function buildSweepRingsForStrand(
  strand: StrandCurve,
  zTargets: readonly number[],
  ribbonWidth: number,
  quality: MeshQualityConfig,
): SweepRing[] {
  const n = strand.segments.length;
  const chordTol = Math.max(1e-6, ribbonWidth * quality.chordRatio);
  const rawSpans: SpanSample[][] = new Array<SpanSample[]>(n);
  for (let i = 0; i < n; i++) {
    const z0 = zTargets[i]!;
    const z1 = zTargets[(i + 1) % n]!;
    rawSpans[i] = sampleSpan3d(
      strand.segments[i]!,
      z0,
      z1,
      chordTol,
      quality.minSamplesPerSpan,
    );
  }

  const maxLateralReach = ribbonWidth * 0.5;
  const spanLengths = rawSpans.map(spanArcLength);

  // Determine corner handling at each junction `j` (between end of span `j-1` and start of span `j`).
  type CornerKind =
    | { readonly type: "smooth" }
    | {
        readonly type: "miter";
        readonly ring: SweepRing;
        readonly bisectX: number;
        readonly bisectY: number;
        readonly cornerX: number;
        readonly cornerY: number;
      }
    | { readonly type: "fillet"; readonly trimIn: number; readonly trimOut: number; readonly corner: SpanSample };

  const corners: CornerKind[] = new Array<CornerKind>(n);

  for (let j = 0; j < n; j++) {
    const prevIdx = (j - 1 + n) % n;
    const sIn = rawSpans[prevIdx]!;
    const sOut = rawSpans[j]!;
    const endIn = sIn[sIn.length - 1]!;
    const startOut = sOut[0]!;

    const tInLen = Math.hypot(endIn.tx, endIn.ty) || 1;
    const tInX = endIn.tx / tInLen;
    const tInY = endIn.ty / tInLen;
    const tOutLen = Math.hypot(startOut.tx, startOut.ty) || 1;
    const tOutX = startOut.tx / tOutLen;
    const tOutY = startOut.ty / tOutLen;

    const cosTheta = clamp(tInX * tOutX + tInY * tOutY, -1, 1);
    if (cosTheta >= CORNER_COS_THRESHOLD) {
      corners[j] = { type: "smooth" };
      continue;
    }

    const turnAngle = Math.acos(cosTheta);
    const lenIn = spanLengths[prevIdx]!;
    const lenOut = spanLengths[j]!;

    if (turnAngle <= MITER_MAX_ANGLE_RAD) {
      const bx = tInX + tOutX;
      const by = tInY + tOutY;
      const bLen = Math.hypot(bx, by);
      const bisectX = bx / bLen;
      const bisectY = by / bLen;

      const nInX = -tInY;
      const nInY = tInX;
      const nOutX = -tOutY;
      const nOutY = tOutX;
      const denom = 1 + cosTheta;
      const mNx = (nInX + nOutX) / denom;
      const mNy = (nInY + nOutY) / denom;

      // Check how much span remains behind/ahead of the miter plane
      const minClearance = Math.max(1e-4 * ribbonWidth, maxLateralReach * Math.tan(turnAngle * 0.5) * 1.05);
      if (minClearance <= 0.45 * lenIn && minClearance <= 0.45 * lenOut) {
        corners[j] = {
          type: "miter",
          ring: {
            cx: startOut.x,
            cy: startOut.y,
            cz: startOut.z,
            nx: mNx,
            ny: mNy,
            bx: 0,
            by: 0,
            bz: 1,
            isMiter: true,
            widthScale: 1,
          },
          bisectX,
          bisectY,
          cornerX: startOut.x,
          cornerY: startOut.y,
        };
        continue;
      }
    }

    const trimIn = Math.min(0.35 * lenIn, Math.max(0.25 * maxLateralReach, 0.08 * lenIn));
    const trimOut = Math.min(0.35 * lenOut, Math.max(0.25 * maxLateralReach, 0.08 * lenOut));
    corners[j] = { type: "fillet", trimIn, trimOut, corner: startOut };
  }

  // Trim spans according to junction rules
  const trimmedSpans: SpanSample[][] = rawSpans.map((s) => s.slice());
  for (let j = 0; j < n; j++) {
    const corner = corners[j]!;
    const prevIdx = (j - 1 + n) % n;
    if (corner.type === "miter") {
      // Remove samples near corner whose lateral envelope crosses the miter plane
      const { bisectX, bisectY, cornerX, cornerY } = corner;
      const planeEps = 1e-4 * ribbonWidth;

      const prevSpan = trimmedSpans[prevIdx]!;
      while (prevSpan.length > 1) {
        const pt = prevSpan[prevSpan.length - 1]!;
        const frame = makeFrameFromTangent(pt);
        const signed = (pt.x - cornerX) * bisectX + (pt.y - cornerY) * bisectY;
        const reach = maxLateralReach * Math.abs(frame.nx * bisectX + frame.ny * bisectY);
        if (signed + reach >= -planeEps) {
          prevSpan.pop();
        } else {
          break;
        }
      }

      const nextSpan = trimmedSpans[j]!;
      let headDrop = 0;
      while (headDrop < nextSpan.length - 1) {
        const pt = nextSpan[headDrop]!;
        const frame = makeFrameFromTangent(pt);
        const signed = (pt.x - cornerX) * bisectX + (pt.y - cornerY) * bisectY;
        const reach = maxLateralReach * Math.abs(frame.nx * bisectX + frame.ny * bisectY);
        if (signed - reach <= planeEps) {
          headDrop++;
        } else {
          break;
        }
      }
      if (headDrop > 0) {
        trimmedSpans[j] = nextSpan.slice(headDrop);
      }
    } else if (corner.type === "fillet") {
      trimmedSpans[prevIdx] = trimSpanTail(trimmedSpans[prevIdx]!, corner.trimIn);
      trimmedSpans[j] = trimSpanHead(trimmedSpans[j]!, corner.trimOut);
    }
  }

  // Assemble closed sequence of rings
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
        0.18 * maxLateralReach,
      );
      for (const fs of filletSamples) {
        pushRing(makeFrameFromTangent(fs));
      }
    }

    const startIdx = corner.type === "smooth" && j > 0 ? 1 : 0;
    for (let k = startIdx; k < currSpan.length; k++) {
      pushRing(makeFrameFromTangent(currSpan[k]!));
    }
  }

  // Deduplicate wrap-around seam if first and last rings coincide
  while (rings.length > 3) {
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
  for (let i = 0; i < m; i++) {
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
      const safeScale = clamp((0.72 * chord) / (maxLateralReach * dN), MIN_WIDTH_SCALE, 1);
      if (safeScale < r0.widthScale) r0.widthScale = safeScale;
      if (safeScale < r1.widthScale) r1.widthScale = safeScale;
    }
  }

  return rings;
}

function sweepRingsWithProfile(
  rings: readonly SweepRing[],
  profile: readonly ProfileVertex2d[],
  uOffset: number,
): TriangleMesh {
  const ringCount = rings.length;
  const profCount = profile.length;
  const positions = new Float32Array(ringCount * profCount * 3);
  const indices = new Uint32Array(ringCount * profCount * 2 * 3);

  for (let i = 0; i < ringCount; i++) {
    const ring = rings[i]!;
    const s = ring.widthScale;
    for (let j = 0; j < profCount; j++) {
      const pt = profile[j]!;
      const u = (pt.u + uOffset) * s;
      const v = pt.v;
      const idx = (i * profCount + j) * 3;
      positions[idx] = ring.cx + u * ring.nx + v * ring.bx;
      positions[idx + 1] = ring.cy + u * ring.ny + v * ring.by;
      positions[idx + 2] = ring.cz + v * ring.bz;
    }
  }

  let out = 0;
  for (let i = 0; i < ringCount; i++) {
    const nextI = (i + 1) % ringCount;
    const base0 = i * profCount;
    const base1 = nextI * profCount;
    for (let j = 0; j < profCount; j++) {
      const nextJ = (j + 1) % profCount;
      const p00 = base0 + j;
      const p01 = base0 + nextJ;
      const p10 = base1 + j;
      const p11 = base1 + nextJ;

      indices[out++] = p00;
      indices[out++] = p01;
      indices[out++] = p10;

      indices[out++] = p01;
      indices[out++] = p11;
      indices[out++] = p10;
    }
  }

  return {
    positions,
    indices,
    bounds: computeBounds3d(positions),
  };
}

/**
 * Sweep closed 2-manifold triangle shells for a single strand curve.
 * Emits 1 shell for `"solid"` / `"outlined"` or 2 parallel rail shells for `"double"`.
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
): TriangleMesh[] {
  const rings = buildSweepRingsForStrand(strand, zTargets, ribbonWidth, quality);
  if (rings.length < 3) {
    return [];
  }
  const halfThickness = thickness * 0.5;
  return railConfigs.map((rail) => {
    const prof = buildCrossSectionProfile(profile, rail.halfWidth, halfThickness, radialSegments);
    return sweepRingsWithProfile(rings, prof, rail.uOffset);
  });
}
