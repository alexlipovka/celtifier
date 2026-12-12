import { add, cross, dist, dot, lerp, normalize, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type {
  InterlacedKnotGeometry,
  InterlacedRailCurve,
  InterlacedRailSubCrossing,
} from "../ribbon/index.ts";
import type { MeshQualityConfig } from "./params.ts";
import { buildCrossSectionProfile } from "./profiles.ts";
import { buildSweepRingsForSpans, sweepRingsWithProfile, type SpanSample } from "./sweep.ts";
import type { ExtrusionProfile, TriangleMesh } from "./types.ts";

const CORNER_COS = Math.cos(Math.PI / 6);
const MAX_SKEW = 4;
/** Share of the free run between two crossed rails added to each plateau, to absorb curvature. */
const PLATEAU_MARGIN = 0.1;

/** A stretch of rail held at one height while it crosses another; `skew` aligns it with that rail. */
interface Plateau {
  readonly start: number;
  readonly end: number;
  readonly z: number;
  readonly skew: number;
}

interface RailVertex {
  readonly s: number;
  readonly pt: Vec2;
  readonly tanIn: Vec2;
  readonly tanOut: Vec2;
  /** A corner or plateau end. Spans end here, so corner trimming never eats into a plateau. */
  endsSpan: boolean;
}

function wrap(s: number, loopLen: number): number {
  return ((s % loopLen) + loopLen) % loopLen;
}

function railLoopLength(rail: InterlacedRailCurve): number {
  const last = rail.points.length - 1;
  return last < 1 ? 0 : rail.arcLengths[last]! + dist(rail.points[last]!, rail.points[0]!);
}

function pointAtArcLen(rail: InterlacedRailCurve, loopLen: number, arcLen: number): Vec2 {
  const s = wrap(arcLen, loopLen);
  let lo = 0;
  let hi = rail.points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rail.arcLengths[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = rail.points[lo]!;
  const b = rail.points[(lo + 1) % rail.points.length]!;
  const len = dist(a, b);
  return len > 1e-12 ? lerp(a, b, Math.min(1, (s - rail.arcLengths[lo]!) / len)) : a;
}

function directionAt(rail: InterlacedRailCurve, arcLen: number, reach: number): Vec2 {
  const loopLen = railLoopLength(rail);
  return normalize(
    sub(
      pointAtArcLen(rail, loopLen, arcLen + reach),
      pointAtArcLen(rail, loopLen, arcLen - reach),
    ),
  );
}

function bridgeOf(crossing: InterlacedRailSubCrossing): number {
  return (crossing.bridgeIndex ?? crossing.otherBridgeIndex)!;
}

function buildPlateaus(
  rail: InterlacedRailCurve,
  railsByBridge: ReadonlyMap<number, readonly { rail: InterlacedRailCurve; arcLen: number }[]>,
  halfWidth: number,
  weaveHeight: number,
): Plateau[] {
  const loopLen = railLoopLength(rail);
  const crossings = rail.subCrossings.map((c) => {
    const tangent = directionAt(rail, c.arcLen, halfWidth);
    const other = railsByBridge
      .get(bridgeOf(c))!
      .find((p) => p.rail !== rail || p.arcLen !== c.arcLen)!;
    const otherTangent = directionAt(other.rail, other.arcLen, halfWidth);
    const sin = cross(tangent, otherTangent);
    const cos = dot(tangent, otherTangent);
    const absSin = Math.max(Math.abs(sin), 1 / Math.hypot(1, MAX_SKEW));
    return {
      s: c.arcLen,
      z: c.parity === "over" ? weaveHeight : -weaveHeight,
      reach: halfWidth / absSin,
      skew: ((sin < 0 ? -1 : 1) * cos) / absSin,
    };
  });

  const count = crossings.length;
  const transitions = crossings.map((c, i) => {
    const next = crossings[(i + 1) % count]!;
    const span = i + 1 < count ? next.s - c.s : next.s + loopLen - c.s;
    const free = span - c.reach - next.reach;
    if (free > 0) {
      const margin = free * PLATEAU_MARGIN;
      return { start: c.s + c.reach + margin, end: c.s + span - next.reach - margin };
    }
    const mid = c.s + (span * c.reach) / (c.reach + next.reach);
    return { start: mid - span * 0.1, end: mid + span * 0.1 };
  });
  return crossings.map((c, i) => ({
    start: i > 0 ? transitions[i - 1]!.end : transitions[count - 1]!.end - loopLen,
    end: transitions[i]!.start,
    z: c.z,
    skew: c.skew,
  }));
}

function evalWave(
  plateaus: readonly Plateau[],
  loopLen: number,
  arcLen: number,
): { z: number; skew: number } {
  const count = plateaus.length;
  if (count === 0) return { z: 0, skew: 0 };
  const s = arcLen < plateaus[0]!.start ? arcLen + loopLen : arcLen;
  let i = count - 1;
  while (i > 0 && plateaus[i]!.start > s) i--;
  const from = plateaus[i]!;
  if (s <= from.end) return { z: from.z, skew: from.skew };
  const to = plateaus[(i + 1) % count]!;
  const toStart = i + 1 < count ? to.start : to.start + loopLen;
  const ease = 0.5 * (1 - Math.cos((Math.PI * (s - from.end)) / (toStart - from.end)));
  return {
    z: from.z + (to.z - from.z) * ease,
    skew: from.skew + (to.skew - from.skew) * ease,
  };
}

/** Arc lengths where the wave needs its own rings: plateau ends and steps along each transition. */
function waveKnots(
  plateaus: readonly Plateau[],
  loopLen: number,
  steps: number,
): { s: number; endsSpan: boolean }[] {
  return plateaus.flatMap((from, i) => {
    const next = plateaus[i + 1];
    const toStart = next ? next.start : plateaus[0]!.start + loopLen;
    return Array.from({ length: steps + 1 }, (_, k) => ({
      s: wrap(from.end + ((toStart - from.end) * k) / steps, loopLen),
      endsSpan: k === 0 || k === steps,
    }));
  });
}

function buildRailVertices(
  rail: InterlacedRailCurve,
  loopLen: number,
  knots: readonly { readonly s: number; readonly endsSpan: boolean }[],
): RailVertex[] {
  const { points, arcLengths } = rail;
  const n = points.length;
  const vertices: RailVertex[] = points.map((pt, i) => {
    const prev = points[(i - 1 + n) % n]!;
    const next = points[(i + 1) % n]!;
    const dirIn = normalize(sub(pt, prev));
    const dirOut = normalize(sub(next, pt));
    const isCorner = dot(dirIn, dirOut) < CORNER_COS;
    const smooth = isCorner ? dirIn : normalize(sub(next, prev));
    return {
      s: arcLengths[i]!,
      pt,
      tanIn: smooth,
      tanOut: isCorner ? dirOut : smooth,
      endsSpan: isCorner,
    };
  });

  const eps = loopLen * 1e-7;
  const sortedKnots = [...knots].sort((a, b) => a.s - b.s);
  const out: RailVertex[] = [];
  let next = 0;
  for (let i = 0; i < n; i++) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % n]!;
    const endS = i + 1 < n ? b.s : loopLen;
    out.push(a);
    for (; next < sortedKnots.length && sortedKnots[next]!.s < endS; next++) {
      const { s, endsSpan } = sortedKnots[next]!;
      const prev = out[out.length - 1]!;
      const coincident = s - prev.s <= eps ? prev : endS - s <= eps ? b : null;
      if (coincident) {
        coincident.endsSpan ||= endsSpan;
        continue;
      }
      const t = (s - a.s) / (endS - a.s);
      const tan = normalize(add(scale(a.tanOut, 1 - t), scale(b.tanIn, t)));
      out.push({ s, pt: lerp(a.pt, b.pt, t), tanIn: tan, tanOut: tan, endsSpan });
    }
  }
  return out;
}

function buildRailSpans(
  rail: InterlacedRailCurve,
  plateaus: readonly Plateau[],
  waveSteps: number,
): SpanSample[][] {
  const loopLen = railLoopLength(rail);
  const vertices = buildRailVertices(rail, loopLen, waveKnots(plateaus, loopLen, waveSteps));
  const toSample = (v: RailVertex, tan: Vec2): SpanSample => ({
    x: v.pt.x,
    y: v.pt.y,
    tx: tan.x,
    ty: tan.y,
    // Upright cross-sections keep the rail's vertical thickness constant on steep transitions.
    tz: 0,
    ...evalWave(plateaus, loopLen, v.s),
  });

  const first = Math.max(0, vertices.findIndex((v) => v.endsSpan));
  const spans: SpanSample[][] = [];
  let span: SpanSample[] = [toSample(vertices[first]!, vertices[first]!.tanOut)];
  for (let k = 1; k <= vertices.length; k++) {
    const v = vertices[(first + k) % vertices.length]!;
    span.push(toSample(v, v.tanIn));
    if (v.endsSpan || k === vertices.length) {
      spans.push(span);
      span = [toSample(v, v.tanOut)];
    }
  }
  return spans;
}

/**
 * Sweep every interlaced rail into a closed shell whose height alternates between
 * `+weaveHeight` and `-weaveHeight` at successive rail crossings, keyed by strand id.
 */
export function sweepInterlacedRailMeshes(
  interlaced: InterlacedKnotGeometry,
  thickness: number,
  weaveHeight: number,
  profile: ExtrusionProfile,
  radialSegments: number,
  quality: MeshQualityConfig,
): Map<string, TriangleMesh[]> {
  const { railHalfWidth, railWidth } = interlaced.metrics;
  const section = buildCrossSectionProfile(profile, railHalfWidth, thickness * 0.5, radialSegments);

  const railsByBridge = new Map<number, { rail: InterlacedRailCurve; arcLen: number }[]>();
  for (const rail of interlaced.rails) {
    for (const crossing of rail.subCrossings) {
      const bridge = bridgeOf(crossing);
      const pair = railsByBridge.get(bridge) ?? [];
      pair.push({ rail, arcLen: crossing.arcLen });
      railsByBridge.set(bridge, pair);
    }
  }

  const shells = new Map<string, TriangleMesh[]>();
  for (const rail of interlaced.rails) {
    const strandShells = shells.get(rail.strandId) ?? [];
    shells.set(rail.strandId, strandShells);
    if (rail.points.length < 3) continue;
    const plateaus = buildPlateaus(rail, railsByBridge, railHalfWidth, weaveHeight);
    const spans = buildRailSpans(rail, plateaus, Math.max(6, quality.minSamplesPerSpan));
    const rings = buildSweepRingsForSpans(spans, railWidth, quality);
    if (rings.length >= 3) {
      strandShells.push(sweepRingsWithProfile(rings, section, 0));
    }
  }
  return shells;
}
