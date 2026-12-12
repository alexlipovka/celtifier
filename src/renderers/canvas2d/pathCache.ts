import { bridgeSegments, buildInterlacedRailGeometry } from "../../core/index.ts";
import type {
  CornerJoin,
  CubicBezier,
  KnotGeometry,
  KnotTopology,
  StrandCurve,
  Vec2,
} from "../../core/index.ts";
import type { DerivedKnotState } from "../../editor/pipeline.ts";

export interface CachedStrandPath {
  readonly strandId: string;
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
  readonly rails: readonly { readonly strandIndex: number; readonly path: Path2D }[];
  readonly bridges: readonly { readonly overStrandId: string; readonly path: Path2D }[];
}

export interface CachedInterlacedKnotPaths extends InterlacedKnotPaths {
  readonly geometryVersion: number;
  readonly doubleGapRatio: number;
  readonly cornerJoin: CornerJoin;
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
  if (strand.segments.length > 0) {
    path.closePath();
  }
  return path;
}

function buildPolylinePath(points: readonly Vec2[], closed: boolean): Path2D {
  const path = new Path2D();
  const first = points[0];
  if (!first) {
    return path;
  }
  path.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    path.lineTo(p.x, p.y);
  }
  if (closed) {
    path.closePath();
  }
  return path;
}

/** `Path2D`s for every strand and crossing bridge of `geometry`. */
export function buildKnotPaths(geometry: KnotGeometry): Omit<CachedKnotPaths, "geometryVersion"> {
  return {
    strands: geometry.strands.map((strand) => ({
      strandId: strand.strandId,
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
  doubleGapRatio: number,
  cornerJoin: CornerJoin,
  topology?: KnotTopology,
): InterlacedKnotPaths {
  const interlaced = buildInterlacedRailGeometry(geometry, {
    doubleGapRatio,
    cornerJoin,
    topology,
  });
  return {
    rails: interlaced.rails.map((rail) => ({
      strandIndex: rail.strandIndex,
      path: buildPolylinePath(rail.points, true),
    })),
    bridges: interlaced.bridges.map((bridge) => ({
      overStrandId: bridge.overStrandId,
      path: buildPolylinePath(bridge.points, false),
    })),
  };
}

/** Caches Canvas2D `Path2D` instances for knot strands and crossing bridges by `geometryVersion`. */
export class Canvas2DPathCache {
  private cached: CachedKnotPaths | null = null;
  private cachedInterlaced: CachedInterlacedKnotPaths | null = null;

  getPaths(derived: DerivedKnotState): CachedKnotPaths {
    if (this.cached !== null && this.cached.geometryVersion === derived.geometryVersion) {
      return this.cached;
    }
    this.cached = { geometryVersion: derived.geometryVersion, ...buildKnotPaths(derived.geometry) };
    return this.cached;
  }

  getInterlacedPaths(
    derived: DerivedKnotState,
    doubleGapRatio: number,
    cornerJoin: CornerJoin,
  ): CachedInterlacedKnotPaths {
    if (
      this.cachedInterlaced !== null &&
      this.cachedInterlaced.geometryVersion === derived.geometryVersion &&
      this.cachedInterlaced.doubleGapRatio === doubleGapRatio &&
      this.cachedInterlaced.cornerJoin === cornerJoin
    ) {
      return this.cachedInterlaced;
    }
    this.cachedInterlaced = {
      geometryVersion: derived.geometryVersion,
      doubleGapRatio,
      cornerJoin,
      ...buildInterlacedKnotPaths(derived.geometry, doubleGapRatio, cornerJoin, derived.topology),
    };
    return this.cachedInterlaced;
  }

  clear(): void {
    this.cached = null;
    this.cachedInterlaced = null;
  }
}
