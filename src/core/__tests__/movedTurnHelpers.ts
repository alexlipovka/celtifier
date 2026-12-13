import { expect } from "bun:test";
import {
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  dist,
  evalCubicBezier,
  exportToFabricationSvg,
  exportToSvg,
  solveKnot,
} from "../index.ts";
import type { CornerJoin, HalfEdgeMesh, KnotGeometry, KnotTopology, RibbonParams, RibbonStyle, TurnPosition, Vec2 } from "../index.ts";
import { assertStrictClosedManifold, assertValidFabricationPolygons, polygonPairOverlapArea } from "./e2eAssertions.ts";

export function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!.id;
}

/** The half-edge of the edge between two points that belongs to the face whose centroid is nearest `faceNear`. */
export function sideOf(mesh: HalfEdgeMesh, from: readonly [number, number], to: readonly [number, number], faceNear?: Vec2): string {
  const edge = mesh.findEdgeBetween(vertexAt(mesh, ...from), vertexAt(mesh, ...to))!;
  const sides = mesh.getHalfEdges().filter((h) => h.edge === edge.id && h.face !== null);
  if (faceNear !== undefined) {
    sides.sort((a, b) => dist(mesh.getFaceCentroid(a.face!), faceNear) - dist(mesh.getFaceCentroid(b.face!), faceNear));
  }
  return sides[0]!.id;
}

/** Where a turn position lies, worked out from the vertices and the face centroid alone. */
export function pointOf(mesh: HalfEdgeMesh, halfEdgeId: string, { along, inward }: TurnPosition): Vec2 {
  const he = mesh.requireHalfEdge(halfEdgeId);
  const from = mesh.requireVertex(he.origin);
  const to = mesh.getHalfEdgeDest(halfEdgeId);
  const centroid = mesh.getFaceCentroid(he.face!);
  const length = dist(from, to);
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  let normal = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
  if ((centroid.x - middle.x) * normal.x + (centroid.y - middle.y) * normal.y < 0) {
    normal = { x: -normal.x, y: -normal.y };
  }
  return {
    x: middle.x + along * (to.x - from.x) + inward * length * normal.x,
    y: middle.y + along * (to.y - from.y) + inward * length * normal.y,
  };
}

/** Distance from `point` to the nearest place where two curve segments of a strand join. */
export function distanceToTurn(geometry: KnotGeometry, point: Vec2): number {
  return Math.min(...geometry.strands.flatMap((s) => s.segments.flatMap(({ p0, p3 }) => [dist(p0, point), dist(p3, point)])));
}

export function distanceToCenterline(geometry: KnotGeometry, point: Vec2): number {
  return Math.min(
    ...geometry.strands.flatMap((s) =>
      s.segments.flatMap((segment) => Array.from({ length: 201 }, (_, k) => dist(evalCubicBezier(segment, k / 200), point))),
    ),
  );
}

export interface Rendered {
  readonly topology: KnotTopology;
  readonly geometry: KnotGeometry;
  readonly svg: string;
  readonly fabricationSvg: string;
}

/** Build every export of the knot, checking that fabrication pieces are valid and apart and that 3D shells are closed manifolds. */
export function renderChecked(
  mesh: HalfEdgeMesh,
  ribbon: Partial<RibbonParams>,
  { cornerJoin = "round", ribbonStyle = "solid" }: { cornerJoin?: CornerJoin; ribbonStyle?: RibbonStyle } = {},
): Rendered {
  const topology = solveKnot(mesh);
  const geometry = buildKnotGeometry(mesh, topology, ribbon);
  const ribbonStroke = { cornerJoin, ribbonStyle };
  const fab = buildKnotFabricationOutlines(geometry, { cornerJoin, ribbonStroke, topology });
  for (const strandFab of fab.strands) {
    for (const layer of strandFab.layers) {
      assertValidFabricationPolygons(layer.polygons);
    }
  }
  for (let i = 0; i < fab.strands.length; i++) {
    for (let j = i + 1; j < fab.strands.length; j++) {
      expect(polygonPairOverlapArea(fab.strands[i]!.layers[0]!.polygons, fab.strands[j]!.layers[0]!.polygons)).toBeLessThan(1e-2);
    }
  }
  const mesh3d = buildKnotMesh3d(geometry, {
    profile: "dome",
    thickness: 5,
    weaveHeight: 4,
    baseplate: "silhouette",
    quality: "draft",
    ribbonStroke,
    topology,
  });
  assertStrictClosedManifold(mesh3d.baseplate!);
  for (const strand3d of mesh3d.strands) {
    for (const shell of strand3d.shells) {
      assertStrictClosedManifold(shell);
    }
  }
  return {
    topology,
    geometry,
    svg: exportToSvg(geometry, { ribbonStroke }),
    fabricationSvg: exportToFabricationSvg(geometry, { cornerJoin, ribbonStroke, topology }),
  };
}
