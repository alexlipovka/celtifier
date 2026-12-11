import type { CrossingBridge, KnotGeometry, StrandCurve } from "../../core/index.ts";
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

export class Canvas2DPathCache {
  private cached: CachedKnotPaths | null = null;

  getPaths(derived: DerivedKnotState): CachedKnotPaths {
    if (this.cached !== null && this.cached.geometryVersion === derived.geometryVersion) {
      return this.cached;
    }
    this.cached = { geometryVersion: derived.geometryVersion, ...buildKnotPaths(derived.geometry) };
    return this.cached;
  }

  clear(): void {
    this.cached = null;
  }
}
