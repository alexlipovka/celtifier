import { buildInterlacedRailGeometry } from "../../core/index.ts";
import type {
  CornerJoin,
  CrossingBridge,
  KnotGeometry,
  KnotTopology,
  RailMetrics,
  RailSide,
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

export interface CachedInterlacedRailPath {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly side: RailSide;
  readonly path: Path2D;
}

export interface CachedInterlacedBridgePath {
  readonly edgeId: string;
  readonly overStrandId: string;
  readonly underStrandId: string;
  readonly path: Path2D;
}

export interface InterlacedKnotPaths {
  readonly metrics: RailMetrics;
  readonly rails: readonly CachedInterlacedRailPath[];
  readonly bridges: readonly CachedInterlacedBridgePath[];
}

export interface CachedInterlacedKnotPaths extends InterlacedKnotPaths {
  readonly geometryVersion: number;
  readonly doubleGapRatio: number;
  readonly cornerJoin: CornerJoin;
}

function buildStrandPath(strand: StrandCurve): Path2D {
  const path = new Path2D();
  const first = strand.segments[0];
  if (!first) {
    return path;
  }
  path.moveTo(first.p0.x, first.p0.y);
  for (const seg of strand.segments) {
    path.bezierCurveTo(seg.p1.x, seg.p1.y, seg.p2.x, seg.p2.y, seg.p3.x, seg.p3.y);
  }
  path.closePath();
  return path;
}

function buildBridgePath(bridge: CrossingBridge): Path2D {
  const path = new Path2D();
  const { inSegment, outSegment } = bridge;
  path.moveTo(inSegment.p0.x, inSegment.p0.y);
  path.bezierCurveTo(
    inSegment.p1.x,
    inSegment.p1.y,
    inSegment.p2.x,
    inSegment.p2.y,
    inSegment.p3.x,
    inSegment.p3.y,
  );
  path.bezierCurveTo(
    outSegment.p1.x,
    outSegment.p1.y,
    outSegment.p2.x,
    outSegment.p2.y,
    outSegment.p3.x,
    outSegment.p3.y,
  );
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

/** Caches Canvas2D `Path2D` instances for knot strands and crossing bridges by `geometryVersion`. */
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
      path: buildBridgePath(bridge),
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
    metrics: interlaced.metrics,
    rails: interlaced.rails.map((rail) => ({
      strandId: rail.strandId,
      strandIndex: rail.strandIndex,
      side: rail.side,
      path: buildPolylinePath(rail.points, true),
    })),
    bridges: interlaced.bridges.map((bridge) => ({
      edgeId: bridge.edgeId,
      overStrandId: bridge.overStrandId,
      underStrandId: bridge.underStrandId,
      path: buildPolylinePath(bridge.points, false),
    })),
  };
}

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
