import { add, cross, dot, lerp, normalize, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { pointAtArcLen, wrapArcLen } from "../ribbon/index.ts";
import type { InterlacedKnotGeometry, InterlacedRailCurve } from "../ribbon/index.ts";
import type { EndCapStyle } from "../style/index.ts";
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

function directionAt(rail: InterlacedRailCurve, arcLen: number, reach: number): Vec2 {
  const delta = sub(pointAtArcLen(rail, arcLen + reach), pointAtArcLen(rail, arcLen - reach));
  return Math.hypot(delta.x, delta.y) > 1e-12 ? normalize(delta) : { x: 1, y: 0 };
}

function buildPlateaus(
  rail: InterlacedRailCurve,
  railsByBridge: ReadonlyMap<number, readonly { rail: InterlacedRailCurve; arcLen: number }[]>,
  halfWidth: number,
  weaveHeight: number,
): Plateau[] {
  const { loopLen, closed } = rail;
  const crossings = rail.subCrossings.map((c) => {
    const tangent = directionAt(rail, c.arcLen, halfWidth);
    const other = railsByBridge
      .get(c.bridgeIndex)!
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
  if (count === 0) {
    return [];
  }

  if (!closed) {
    const transitions: { start: number; end: number }[] = [];
    for (let i = 0; i + 1 < count; i++) {
      const c = crossings[i]!;
      const next = crossings[i + 1]!;
      const span = next.s - c.s;
      const free = span - c.reach - next.reach;
      if (free > 0) {
        const margin = free * PLATEAU_MARGIN;
        transitions.push({ start: c.s + c.reach + margin, end: c.s + span - next.reach - margin });
      } else {
        const mid = c.s + (span * c.reach) / (c.reach + next.reach);
        transitions.push({ start: mid - span * 0.1, end: mid + span * 0.1 });
      }
    }
    const first = crossings[0]!;
    const last = crossings[count - 1]!;
    const firstStart = Math.max(0, first.s - first.reach * (1 + PLATEAU_MARGIN));
    const lastEnd = Math.min(loopLen, last.s + last.reach * (1 + PLATEAU_MARGIN));
    const plateaus: Plateau[] = [];
    if (firstStart > 1e-6) {
      plateaus.push({ start: 0, end: Math.min(firstStart * 0.25, firstStart), z: 0, skew: 0 });
    }
    for (let i = 0; i < count; i++) {
      const c = crossings[i]!;
      plateaus.push({
        start: i === 0 ? firstStart : transitions[i - 1]!.end,
        end: i === count - 1 ? lastEnd : transitions[i]!.start,
        z: c.z,
        skew: c.skew,
      });
    }
    if (loopLen - lastEnd > 1e-6) {
      plateaus.push({
        start: Math.max(lastEnd, loopLen - (loopLen - lastEnd) * 0.25),
        end: loopLen,
        z: 0,
        skew: 0,
      });
    }
    return plateaus;
  }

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
  closed: boolean,
): { z: number; skew: number } {
  const count = plateaus.length;
  if (count === 0) return { z: 0, skew: 0 };
  const s = closed && arcLen < plateaus[0]!.start ? arcLen + loopLen : arcLen;
  let i = count - 1;
  while (i > 0 && plateaus[i]!.start > s) i--;
  const from = plateaus[i]!;
  if (s <= from.end) return { z: from.z, skew: from.skew };
  if (!closed && i + 1 >= count) return { z: from.z, skew: from.skew };
  const to = plateaus[(i + 1) % count]!;
  const toStart = i + 1 < count ? to.start : to.start + loopLen;
  if (toStart <= from.end + 1e-12) return { z: to.z, skew: to.skew };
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
  closed: boolean,
): { s: number; endsSpan: boolean }[] {
  if (!closed) {
    const out: { s: number; endsSpan: boolean }[] = [];
    for (let i = 0; i + 1 < plateaus.length; i++) {
      const from = plateaus[i]!;
      const next = plateaus[i + 1]!;
      for (let k = 0; k <= steps; k++) {
        out.push({
          s: from.end + ((next.start - from.end) * k) / steps,
          endsSpan: k === 0 || k === steps,
        });
      }
    }
    return out;
  }
  return plateaus.flatMap((from, i) => {
    const next = plateaus[i + 1];
    const toStart = next ? next.start : plateaus[0]!.start + loopLen;
    return Array.from({ length: steps + 1 }, (_, k) => ({
      s: wrapArcLen(from.end + ((toStart - from.end) * k) / steps, loopLen),
      endsSpan: k === 0 || k === steps,
    }));
  });
}

function buildRailVertices(
  rail: InterlacedRailCurve,
  knots: readonly { readonly s: number; readonly endsSpan: boolean }[],
): RailVertex[] {
  const { points, arcLengths, loopLen, closed } = rail;
  const n = points.length;
  const vertices: RailVertex[] = points.map((pt, i) => {
    if (!closed && i === 0) {
      const dirOut = normalize(sub(points[1]!, pt));
      return { s: arcLengths[i]!, pt, tanIn: dirOut, tanOut: dirOut, endsSpan: false };
    }
    if (!closed && i === n - 1) {
      const dirIn = normalize(sub(pt, points[n - 2]!));
      return { s: arcLengths[i]!, pt, tanIn: dirIn, tanOut: dirIn, endsSpan: false };
    }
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
  const segLimit = closed ? n : n - 1;
  for (let i = 0; i < segLimit; i++) {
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
      const t = endS > a.s + 1e-12 ? (s - a.s) / (endS - a.s) : 0;
      const tan = normalize(add(scale(a.tanOut, 1 - t), scale(b.tanIn, t)));
      out.push({ s, pt: lerp(a.pt, b.pt, t), tanIn: tan, tanOut: tan, endsSpan });
    }
  }
  if (!closed) {
    out.push(vertices[n - 1]!);
  }
  return out;
}

function buildRailSpans(
  rail: InterlacedRailCurve,
  plateaus: readonly Plateau[],
  waveSteps: number,
): SpanSample[][] {
  const { loopLen, closed } = rail;
  const vertices = buildRailVertices(rail, waveKnots(plateaus, loopLen, waveSteps, closed));
  const toSample = (v: RailVertex, tan: Vec2): SpanSample => ({
    x: v.pt.x,
    y: v.pt.y,
    tx: tan.x,
    ty: tan.y,
    // Upright cross-sections keep the rail's vertical thickness constant on steep transitions.
    tz: 0,
    ...evalWave(plateaus, loopLen, v.s, closed),
  });

  if (!closed) {
    const spans: SpanSample[][] = [];
    let span: SpanSample[] = [toSample(vertices[0]!, vertices[0]!.tanOut)];
    for (let k = 1; k < vertices.length; k++) {
      const v = vertices[k]!;
      span.push(toSample(v, v.tanIn));
      if (v.endsSpan || k === vertices.length - 1) {
        spans.push(span);
        span = [toSample(v, v.tanOut)];
      }
    }
    return spans;
  }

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
 * Sweep every interlaced rail into a watertight shell whose height alternates between
 * `+weaveHeight` and `-weaveHeight` at successive rail crossings, keyed by strand id.
 */
export function sweepInterlacedRailMeshes(
  interlaced: InterlacedKnotGeometry,
  thickness: number,
  weaveHeight: number,
  profile: ExtrusionProfile,
  radialSegments: number,
  quality: MeshQualityConfig,
  endCap: EndCapStyle = "flat",
): Map<string, TriangleMesh[]> {
  const { railHalfWidth, railWidth } = interlaced.metrics;
  const section = buildCrossSectionProfile(profile, railHalfWidth, thickness * 0.5, radialSegments);
  const capSteps = Math.max(4, Math.ceil(quality.domeSegments * 0.5));

  const railsByBridge = new Map<number, { rail: InterlacedRailCurve; arcLen: number }[]>();
  for (const rail of interlaced.rails) {
    for (const crossing of rail.subCrossings) {
      const pair = railsByBridge.get(crossing.bridgeIndex) ?? [];
      pair.push({ rail, arcLen: crossing.arcLen });
      railsByBridge.set(crossing.bridgeIndex, pair);
    }
  }

  const shells = new Map<string, TriangleMesh[]>();
  for (const rail of interlaced.rails) {
    const strandShells = shells.get(rail.strandId) ?? [];
    shells.set(rail.strandId, strandShells);
    if (rail.points.length < (rail.closed ? 3 : 2)) continue;
    const plateaus = buildPlateaus(rail, railsByBridge, railHalfWidth, weaveHeight);
    const spans = buildRailSpans(rail, plateaus, Math.max(6, quality.minSamplesPerSpan));
    const rings = buildSweepRingsForSpans(spans, railWidth, quality, { closed: rail.closed });
    if (rings.length >= (rail.closed ? 3 : 2)) {
      strandShells.push(
        sweepRingsWithProfile(rings, section, 0, {
          closed: rail.closed,
          endCap,
          profileKind: profile,
          capSteps,
        }),
      );
    }
  }
  return shells;
}
