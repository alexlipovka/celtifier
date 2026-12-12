import { dist } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh, Vertex } from "../mesh/index.ts";
import { boundingBoxCenter } from "./placement.ts";

/** Boundary edge directed counter-clockwise around its face, so two edges that can be welded run opposite ways. */
export interface OutlineEdge {
  readonly a: Readonly<Vertex>;
  readonly b: Readonly<Vertex>;
}

/** Boundary of a mesh; build it once per mesh and reuse it for every snap query. */
export interface BoundaryOutline {
  readonly edges: readonly OutlineEdge[];
  readonly center: Vec2;
  /** Length of the shortest boundary edge, `Infinity` without edges. */
  readonly shortestEdge: number;
}

export function boundaryOutline(mesh: HalfEdgeMesh): BoundaryOutline {
  const edges: OutlineEdge[] = [];
  for (const he of mesh.getHalfEdges()) {
    if (he.face !== null && mesh.isBoundaryEdge(he.edge)) {
      edges.push({ a: { ...mesh.requireVertex(he.origin) }, b: { ...mesh.getHalfEdgeDest(he.id) } });
    }
  }
  return {
    edges,
    center: edges.length > 0 ? boundingBoxCenter(edges.map((e) => e.a)) : { x: 0, y: 0 },
    shortestEdge: edges.reduce((min, e) => Math.min(min, dist(e.a, e.b)), Infinity),
  };
}

/** Points closer than this share of the shortest boundary edge count as the same point. */
const COINCIDENCE_FRACTION = 1e-3;

/** Distance under which boundary vertices of two outlines coincide; what snapping counts, welding merges. */
export function coincidenceTolerance(targetShortest: number, placedStampShortest: number): number {
  const shortest = Math.min(targetShortest, placedStampShortest);
  return Number.isFinite(shortest) ? shortest * COINCIDENCE_FRACTION : 0;
}
