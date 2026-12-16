import { bridgeSegments, buildInterlacedRailGeometry, buildLayerOutline, trimStrandCurveEnds } from "../../core/index.ts";
import type {
  CubicBezier,
  KnotGeometry,
  KnotTopology,
  LayerPath,
  RibbonLayerRole,
  RibbonPoint,
  RibbonStrokeStyle,
  StrandCurve,
  Vec2,
} from "../../core/index.ts";
import type { DerivedKnotState } from "../../editor/pipeline.ts";

export interface CachedStrandPath {
  readonly strandId: string;
  readonly closed: boolean;
  readonly path: Path2D;
}

export interface CachedBridgePath {
  readonly edgeId: string;
  readonly overStrandId: string;
  readonly underStrandId: string;
  readonly path: Path2D;
}

export interface CachedKnotPaths {
  readonly geometryVersion: number;
  readonly strands: readonly CachedStrandPath[];
  readonly bridges: readonly CachedBridgePath[];
}

export interface InterlacedKnotPaths {
  readonly rails: readonly { readonly strandIndex: number; readonly path: Path2D; readonly points: readonly RibbonPoint[] }[];
  readonly bridges: readonly {
    readonly overStrandId: string;
    readonly path: Path2D;
    readonly points: readonly RibbonPoint[];
  }[];
}

/** What the path of an interlaced rail depends on. */
export type RailStroke = Pick<RibbonStrokeStyle, "doubleGapRatio" | "cornerJoin" | "miterLimit">;

export interface CachedInterlacedKnotPaths extends InterlacedKnotPaths {
  readonly geometryVersion: number;
  readonly stroke: RailStroke;
}

function buildBezierPath(segments: readonly CubicBezier[]): Path2D {
  const path = new Path2D();
  const first = segments[0];
  if (!first) {
    return path;
  }
  path.moveTo(first.p0.x, first.p0.y);
  for (const seg of segments) {
    path.bezierCurveTo(seg.p1.x, seg.p1.y, seg.p2.x, seg.p2.y, seg.p3.x, seg.p3.y);
  }
  return path;
}

function buildStrandPath(strand: StrandCurve): Path2D {
  const path = buildBezierPath(strand.segments);
  if (strand.closed && strand.segments.length > 0) {
    path.closePath();
  }
  return path;
}

function buildRingsPath(rings: readonly (readonly Vec2[])[]): Path2D {
  const path = new Path2D();
  for (const ring of rings) {
    tracePolyline(path, ring, true);
  }
  return path;
}

function hasSameStroke(a: RibbonStrokeStyle, b: RibbonStrokeStyle): boolean {
  return (Object.keys(a) as (keyof RibbonStrokeStyle)[]).every((key) => a[key] === b[key]);
}

function buildPolylinePath(points: readonly Vec2[], closed: boolean): Path2D {
  const path = new Path2D();
  tracePolyline(path, points, closed);
  return path;
}

function tracePolyline(path: Path2D, points: readonly Vec2[], closed: boolean): void {
  const first = points[0];
  if (!first) {
    return;
  }
  path.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    path.lineTo(p.x, p.y);
  }
  if (closed) {
    path.closePath();
  }
}

/** `Path2D`s for every strand and crossing bridge of `geometry`. */
export function buildKnotPaths(geometry: KnotGeometry): Omit<CachedKnotPaths, "geometryVersion"> {
  return {
    strands: geometry.strands.map((strand) => ({
      strandId: strand.strandId,
      closed: strand.closed,
      path: buildStrandPath(strand),
    })),
    bridges: geometry.bridges.map((bridge) => ({
      edgeId: bridge.edgeId,
      overStrandId: bridge.overStrandId,
      underStrandId: bridge.underStrandId,
      path: buildBezierPath(bridgeSegments(bridge)),
    })),
  };
}

/** `Path2D`s for every interlaced border rail and over-rail bridge of `geometry`. */
export function buildInterlacedKnotPaths(
  geometry: KnotGeometry,
  { doubleGapRatio, cornerJoin, miterLimit }: RailStroke,
  topology?: KnotTopology,
): InterlacedKnotPaths & { readonly railClosed: readonly boolean[] } {
  const interlaced = buildInterlacedRailGeometry(geometry, {
    doubleGapRatio,
    cornerJoin,
    miterLimit,
    topology,
  });
  return {
    rails: interlaced.rails.map((rail) => ({
      strandIndex: rail.strandIndex,
      path: buildPolylinePath(rail.points, rail.closed),
      points: rail.points,
    })),
    railClosed: interlaced.rails.map((rail) => rail.closed),
    bridges: interlaced.bridges.map((bridge) => ({
      overStrandId: bridge.overStrandId,
      path: buildPolylinePath(bridge.points, false),
      points: bridge.points,
    })),
  };
}

export interface TaperedLayer {
  readonly pass: "strand" | "rail" | "bridge";
  readonly index: number;
  readonly role: RibbonLayerRole | "halo";
}

/** Caches Canvas2D `Path2D` instances for knot strands and crossing bridges by `geometryVersion`. */
export class Canvas2DPathCache {
  private cached: CachedKnotPaths | null = null;
  private cachedInterlaced: (CachedInterlacedKnotPaths & { readonly railClosed: readonly boolean[] }) | null = null;
  private cachedOutlinedFill: {
    readonly geometryVersion: number;
    readonly outlineWidth: number;
    readonly paths: readonly (Path2D | null)[];
  } | null = null;

  private cachedTapered: {
    readonly geometryVersion: number;
    readonly stroke: RibbonStrokeStyle;
    readonly paths: Map<string, Path2D | null>;
  } | null = null;

  /** The area to fill for `layer` where its ribbon changes width or has a cat's ear or a drawn join, or null where a plain stroke paints it. */
  getTaperedFill(
    derived: Pick<DerivedKnotState, "geometry" | "geometryVersion">,
    interlaced: InterlacedKnotPaths | null,
    stroke: RibbonStrokeStyle,
    { pass, index, role }: TaperedLayer,
  ): Path2D | null {
    const { geometry, geometryVersion } = derived;
    let cached = this.cachedTapered;
    if (cached === null || cached.geometryVersion !== geometryVersion || !hasSameStroke(cached.stroke, stroke)) {
      cached = { geometryVersion, stroke, paths: new Map() };
      this.cachedTapered = cached;
    }
    const key = `${pass}:${index}:${role}`;
    let path = cached.paths.get(key);
    if (path === undefined) {
      const strand = pass === "strand" ? geometry.strands[index]! : null;
      const rail = pass === "rail" ? interlaced!.rails[index]! : null;
      const closed = pass !== "bridge" && (strand ?? geometry.strands[rail!.strandIndex]!).closed;
      const trimmed = strand && !closed && role === "fill" && stroke.endCap === "flat";
      const source: LayerPath | null = strand
        ? trimmed
          ? trimStrandCurveEnds(strand, stroke.outlineWidth)
          : strand
        : (rail ?? interlaced?.bridges[index] ?? { segments: bridgeSegments(geometry.bridges[index]!) });
      const endCap = pass === "bridge" ? "flat" : stroke.endCap;
      const rings = source && buildLayerOutline(source, closed, role, { params: geometry.params, stroke }, endCap);
      path = rings && buildRingsPath(rings);
      cached.paths.set(key, path);
    }
    return path;
  }

  getPaths(derived: DerivedKnotState): CachedKnotPaths {
    if (this.cached !== null && this.cached.geometryVersion === derived.geometryVersion) {
      return this.cached;
    }
    this.cached = { geometryVersion: derived.geometryVersion, ...buildKnotPaths(derived.geometry) };
    return this.cached;
  }

  /** Inner fill paths trimmed back by `outlineWidth` at open flat ends so the outline border closes across the cut. */
  getOutlinedFillPaths(derived: DerivedKnotState, outlineWidth: number): readonly (Path2D | null)[] {
    if (
      this.cachedOutlinedFill !== null &&
      this.cachedOutlinedFill.geometryVersion === derived.geometryVersion &&
      this.cachedOutlinedFill.outlineWidth === outlineWidth
    ) {
      return this.cachedOutlinedFill.paths;
    }
    const paths = derived.geometry.strands.map((strand) => {
      if (strand.closed) {
        return null;
      }
      const trimmed = trimStrandCurveEnds(strand, outlineWidth);
      return trimmed ? buildBezierPath(trimmed.segments) : null;
    });
    this.cachedOutlinedFill = {
      geometryVersion: derived.geometryVersion,
      outlineWidth,
      paths,
    };
    return paths;
  }

  getInterlacedPaths(
    derived: DerivedKnotState,
    stroke: RailStroke,
  ): CachedInterlacedKnotPaths & { readonly railClosed: readonly boolean[] } {
    if (
      this.cachedInterlaced !== null &&
      this.cachedInterlaced.geometryVersion === derived.geometryVersion &&
      this.cachedInterlaced.stroke.doubleGapRatio === stroke.doubleGapRatio &&
      this.cachedInterlaced.stroke.cornerJoin === stroke.cornerJoin &&
      this.cachedInterlaced.stroke.miterLimit === stroke.miterLimit
    ) {
      return this.cachedInterlaced;
    }
    this.cachedInterlaced = {
      geometryVersion: derived.geometryVersion,
      stroke,
      ...buildInterlacedKnotPaths(derived.geometry, stroke, derived.topology),
    };
    return this.cachedInterlaced;
  }

  clear(): void {
    this.cached = null;
    this.cachedInterlaced = null;
    this.cachedOutlinedFill = null;
    this.cachedTapered = null;
  }
}
