import type { CrossingParity } from "../knot/index.ts";
import { add, cross, dot, len, lerp, normalize, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { cutFolds, lerpRibbonPoint, pointAtArcLen, wrapArcLen } from "../ribbon/index.ts";
import type { ArcLengthLoop, ArcSample, InterlacedKnotGeometry, InterlacedRailCurve, RibbonPoint } from "../ribbon/index.ts";
import type { EndCapStyle } from "../style/index.ts";
import type { MeshQualityConfig } from "./params.ts";
import { buildCrossSectionProfile } from "./profiles.ts";
import { evalWave, type Plateau } from "./railWave.ts";
import { separateRails, type RailWave } from "./separateRails.ts";
import { countOverlaps } from "./shellOverlaps.ts";
import { buildSweepRingsForSpans, sweepRingsWithProfile, type SpanSample, type SweepRing } from "./sweep.ts";
import type { ExtrusionProfile, TriangleMesh } from "./types.ts";

const CORNER_COS = Math.cos(Math.PI / 6);
const MAX_SKEW = 4;
/** Share of the free run between two crossed rails added to each plateau, to absorb curvature. */
const PLATEAU_MARGIN = 0.1;
/** Closest spacing of rail points that gets a ring each, in rail half-widths; corners closer together have no room to join. */
const MIN_RING_SPACING = 0.2;
/** How far from a fold in a rail's edge its two sides may meet, in rail half-widths. */
const MAX_FOLD_REACH = 12;
/** Spacing of the points at which swept rails are checked for overlaps, in rail half-widths. */
const OVERLAP_SPACING = 1 / 5;
/** Share of the overlaps that moved heights may leave; a smaller gain could be chance. */
const MAX_OVERLAP_LEFT = 0.95;

/** One of the two rails that meet at a bridge. */
interface RailPassage {
  readonly rail: InterlacedRailCurve;
  readonly arcLen: number;
  readonly parity: CrossingParity;
}

interface RailVertex extends ArcSample {
  readonly tanIn: Vec2;
  readonly tanOut: Vec2;
  /** A corner or plateau end. Spans end here, so corner trimming never eats into a plateau. */
  endsSpan: boolean;
}

function directionAt(rail: InterlacedRailCurve, arcLen: number, reach: number): Vec2 {
  const delta = sub(pointAtArcLen(rail, arcLen + reach), pointAtArcLen(rail, arcLen - reach));
  return Math.hypot(delta.x, delta.y) > 1e-12 ? normalize(delta) : { x: 1, y: 0 };
}

function widthScaleOf(rail: InterlacedRailCurve, arcLen: number): number {
  return pointAtArcLen(rail, arcLen).widthScale ?? 1;
}

function buildPlateaus(
  rail: InterlacedRailCurve,
  railsByBridge: ReadonlyMap<number, readonly RailPassage[]>,
  halfWidth: number,
  weaveHeight: number,
): Plateau[] {
  const { loopLen, closed } = rail;
  const crossings = rail.subCrossings.map((c) => {
    const tangent = directionAt(rail, c.arcLen, halfWidth);
    const other = railsByBridge
      .get(c.bridgeIndex)!
      .find((p) => p.parity !== c.parity)!;
    const otherTangent = directionAt(other.rail, other.arcLen, halfWidth);
    const sin = cross(tangent, otherTangent);
    const cos = dot(tangent, otherTangent);
    const absSin = Math.max(Math.abs(sin), 1 / Math.hypot(1, MAX_SKEW));
    const widest = Math.max(widthScaleOf(rail, c.arcLen), widthScaleOf(other.rail, other.arcLen));
    return {
      s: c.arcLen,
      z: c.parity === "over" ? weaveHeight : -weaveHeight,
      reach: (halfWidth * widest) / absSin,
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
      plateaus.push({ start: 0, end: Math.min(firstStart * 0.25, firstStart), center: 0, z: 0, skew: 0 });
    }
    for (let i = 0; i < count; i++) {
      const c = crossings[i]!;
      plateaus.push({
        start: i === 0 ? firstStart : transitions[i - 1]!.end,
        end: i === count - 1 ? lastEnd : transitions[i]!.start,
        center: c.s,
        z: c.z,
        skew: c.skew,
      });
    }
    if (loopLen - lastEnd > 1e-6) {
      plateaus.push({
        start: Math.max(lastEnd, loopLen - (loopLen - lastEnd) * 0.25),
        end: loopLen,
        center: loopLen,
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
    center: c.s,
    z: c.z,
    skew: c.skew,
  }));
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

interface PointDirections {
  readonly dirIn: Vec2;
  readonly dirOut: Vec2;
  /** From the point before to the point after. */
  readonly dirPast: Vec2;
}

/** Directions of travel at point `i` of a path, which runs straight at its open ends. */
function directionsAround(points: readonly Vec2[], i: number, closed: boolean): PointDirections {
  const n = points.length;
  const pt = points[i]!;
  const prev = points[closed ? (i - 1 + n) % n : i - 1];
  const next = points[closed ? (i + 1) % n : i + 1];
  const dirPast = normalize(sub(next ?? pt, prev ?? pt));
  return {
    dirIn: prev ? normalize(sub(pt, prev)) : dirPast,
    dirOut: next ? normalize(sub(next, pt)) : dirPast,
    dirPast,
  };
}

/** The rail's points thinned out to at least `minSpacing`, keeping open ends and the sharpest turn of those too close together. */
function spaceOutPoints({ points, arcLengths, loopLen, closed }: ArcLengthLoop, minSpacing: number): ArcSample[] {
  const n = points.length;
  const sharpness = points.map((_, i) => {
    if (!closed && (i === 0 || i === n - 1)) return Infinity;
    const { dirIn, dirOut } = directionsAround(points, i, closed);
    return -dot(dirIn, dirOut);
  });
  const kept: number[] = [];
  for (let i = 0; i < n; i++) {
    const last = kept[kept.length - 1];
    if (last === undefined || arcLengths[i]! - arcLengths[last]! >= minSpacing) {
      kept.push(i);
    } else if (sharpness[i]! > sharpness[last]!) {
      kept[kept.length - 1] = i;
    }
  }
  const [first, last] = [kept[0]!, kept[kept.length - 1]!];
  if (closed && kept.length > 1 && arcLengths[first]! + loopLen - arcLengths[last]! < minSpacing) {
    if (sharpness[last]! > sharpness[first]!) kept.shift();
    else kept.pop();
  }
  const spaced = kept.length >= (closed ? 3 : 2) ? kept : points.map((_, i) => i);
  return spaced.map((i) => ({ arcLen: arcLengths[i]!, pt: points[i]! }));
}

function buildRailVertices(
  rail: ArcLengthLoop,
  knots: readonly { readonly s: number; readonly endsSpan: boolean }[],
  minSpacing: number,
): RailVertex[] {
  const { loopLen, closed } = rail;
  const spaced = spaceOutPoints(rail, minSpacing);
  const points = spaced.map(({ pt }) => pt);
  const n = points.length;
  const vertices: RailVertex[] = spaced.map(({ arcLen, pt }, i) => {
    const { dirIn, dirOut, dirPast } = directionsAround(points, i, closed);
    const isCorner = dot(dirIn, dirOut) < CORNER_COS;
    const smooth = isCorner ? dirIn : dirPast;
    return {
      arcLen,
      pt,
      tanIn: smooth,
      tanOut: isCorner ? dirOut : smooth,
      endsSpan: isCorner,
    };
  });

  const eps = loopLen * 1e-7;
  const start = vertices[0]!.arcLen;
  const sortedKnots = knots
    .map((knot) => (knot.s < start ? { ...knot, s: knot.s + loopLen } : knot))
    .sort((a, b) => a.s - b.s);
  const out: RailVertex[] = [];
  let next = 0;
  const segLimit = closed ? n : n - 1;
  for (let i = 0; i < segLimit; i++) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % n]!;
    const endS = i + 1 < n ? b.arcLen : start + loopLen;
    out.push(a);
    for (; next < sortedKnots.length && sortedKnots[next]!.s < endS; next++) {
      const { s, endsSpan } = sortedKnots[next]!;
      const prev = out[out.length - 1]!;
      const coincident = s - prev.arcLen <= eps ? prev : endS - s <= eps ? b : null;
      if (coincident) {
        coincident.endsSpan ||= endsSpan;
        continue;
      }
      const t = endS > a.arcLen + 1e-12 ? (s - a.arcLen) / (endS - a.arcLen) : 0;
      const tan = normalize(add(scale(a.tanOut, 1 - t), scale(b.tanIn, t)));
      out.push({ arcLen: s, pt: lerpRibbonPoint(a.pt, b.pt, t), tanIn: tan, tanOut: tan, endsSpan });
    }
  }
  if (!closed) {
    out.push(vertices[n - 1]!);
  }
  return out;
}

function buildRailSpans(
  rail: ArcLengthLoop,
  plateaus: readonly Plateau[],
  waveSteps: number,
  halfWidth: number,
): SpanSample[][] {
  const { loopLen, closed } = rail;
  const knots = waveKnots(plateaus, loopLen, waveSteps, closed);
  const vertices = buildRailVertices(rail, knots, MIN_RING_SPACING * halfWidth);
  const toSample = (v: RailVertex, tan: Vec2): SpanSample => ({
    x: v.pt.x,
    y: v.pt.y,
    tx: tan.x,
    ty: tan.y,
    // Upright cross-sections keep the rail's vertical thickness constant on steep transitions.
    tz: 0,
    width: v.pt.widthScale,
    isTip: v.pt.isTip,
    ...evalWave(plateaus, loopLen, closed ? wrapArcLen(v.arcLen, loopLen) : v.arcLen, closed),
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

/** Reshape rings that cross at tight bends so that they fan out from a point on the inner edge, at full width outside it. */
function fanOutRings(rings: readonly SweepRing[], halfWidth: number, closed: boolean): SweepRing[] {
  const count = rings.length;
  const halfWidths = rings.map(({ width = 1 }) => halfWidth * width);
  const widest = Math.max(...halfWidths, halfWidth);
  const edges = ([1, -1] as const).map((side) =>
    rings.map(({ cx, cy, nx, ny }, i) => add({ x: cx, y: cy }, scale({ x: nx, y: ny }, side * halfWidths[i]!))),
  ) as [Vec2[], Vec2[]];
  const aheadOf = (i: number): Vec2 => {
    const across = sub(edges[0][i]!, edges[1][i]!);
    return { x: across.y, y: -across.x };
  };

  const cuts = edges.map((points) => {
    const folds = points.map((pt, i) => {
      if (!closed && i + 1 === count) return false;
      const next = (i + 1) % count;
      return dot(sub(points[next]!, pt), add(aheadOf(i), aheadOf(next))) < 0;
    });
    return cutFolds({ points, folds, closed }, MAX_FOLD_REACH * widest);
  });
  cuts.forEach(({ points, indexOf }, e) => {
    edges[e] = indexOf.map((i) => points[i]!);
  });

  // Cutting one edge tilts the rings, which can leave the other edge slightly behind; the second lap settles the seam.
  // An edge held back for longer than `halfWidth` would never catch up and take the rest of the rail with it.
  const steps = closed ? 2 * count : count - 1;
  for (let k = 0; k < steps; k++) {
    const i = k % count;
    const next = (k + 1) % count;
    for (const edge of edges) {
      const step = sub(edge[next]!, edge[i]!);
      const isBehind = dot(step, aheadOf(i)) < 0 || dot(step, aheadOf(next)) < 0;
      if (isBehind && len(step) < halfWidths[i]!) edge[next] = edge[i]!;
    }
  }

  return rings.map((ring, i) => {
    const [left, right] = [edges[0][i]!, edges[1][i]!];
    const center = lerp(left, right, 0.5);
    const lateral = scale(sub(left, right), 0.5 / halfWidths[i]!);
    return { ...ring, cx: center.x, cy: center.y, nx: lateral.x, ny: lateral.y, widthScale: ring.width ?? 1 };
  });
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

  const railsByBridge = new Map<number, RailPassage[]>();
  for (const rail of interlaced.rails) {
    for (const crossing of rail.subCrossings) {
      const pair = railsByBridge.get(crossing.bridgeIndex) ?? [];
      pair.push({ rail, arcLen: crossing.arcLen, parity: crossing.parity });
      railsByBridge.set(crossing.bridgeIndex, pair);
    }
  }

  const sweep = ({ rail, plateaus }: RailWave): TriangleMesh | null => {
    if (rail.points.length < (rail.closed ? 3 : 2)) return null;
    const spans = buildRailSpans(rail, plateaus, Math.max(6, quality.minSamplesPerSpan), railHalfWidth);
    const sweptRings = buildSweepRingsForSpans(spans, railWidth, quality, { closed: rail.closed });
    const rings = fanOutRings(sweptRings, railHalfWidth, rail.closed);
    if (rings.length < (rail.closed ? 3 : 2)) return null;
    return sweepRingsWithProfile(rings, section, 0, { closed: rail.closed, endCap, profileKind: profile, capSteps });
  };
  const overlapsOf = (meshes: readonly (TriangleMesh | null)[]): number =>
    countOverlaps(meshes.filter((mesh) => mesh !== null), railHalfWidth * OVERLAP_SPACING);

  const waves = interlaced.rails.map((rail) => ({
    rail,
    plateaus: buildPlateaus(rail, railsByBridge, railHalfWidth, weaveHeight),
  }));
  let meshes = waves.map(sweep);
  const separated = separateRails(waves, railHalfWidth, thickness, weaveHeight);
  if (separated.some((wave, i) => wave !== waves[i])) {
    // Moves are chosen on rails taken as flat bands, so they count only if the swept rails agree.
    const moved = separated.map((wave, i) => (wave === waves[i] ? meshes[i]! : sweep(wave)));
    if (overlapsOf(moved) < MAX_OVERLAP_LEFT * overlapsOf(meshes)) meshes = moved;
  }

  const shells = new Map<string, TriangleMesh[]>();
  interlaced.rails.forEach(({ strandId }, i) => {
    const strandShells = shells.get(strandId) ?? [];
    shells.set(strandId, strandShells);
    if (meshes[i]) strandShells.push(meshes[i]);
  });
  return shells;
}
