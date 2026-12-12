import { bridgeSegments } from "../../core/index.ts";
import type { CubicBezier, KnotGeometry, StrandCurve } from "../../core/index.ts";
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
      path: buildBezierPath(bridgeSegments(bridge)),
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
