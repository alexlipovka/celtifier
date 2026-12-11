import {
  dist,
  isConvexPolygon,
  isSelfIntersectingPolygon,
  meshToProjectData,
  pointInPolygon,
  pointToSegmentDistance,
  projectDataToMesh,
  segmentSegmentIntersection,
} from "../../core/index.ts";
import type { HalfEdgeMesh, Vec2 } from "../../core/index.ts";

export interface CandidateFacePoint {
  readonly position: Vec2;
  readonly snappedVertexId: string | null;
}

export type CandidateFaceValidation =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string };

const GEOM_EPS = 1e-6;

function polygonCentroid(pts: readonly Vec2[]): Vec2 {
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

function isStrictlyInsidePolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  if (!pointInPolygon(point, polygon)) {
    return false;
  }
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    if (pointToSegmentDistance(point, a, b) <= GEOM_EPS) {
      return false;
    }
  }
  return true;
}

function segmentsCrossStrictly(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const hit = segmentSegmentIntersection(a1, a2, b1, b2);
  if (hit === null) {
    return false;
  }
  const nearAEnd = dist(hit, a1) <= GEOM_EPS || dist(hit, a2) <= GEOM_EPS;
  const nearBEnd = dist(hit, b1) <= GEOM_EPS || dist(hit, b2) <= GEOM_EPS;
  return !(nearAEnd && nearBEnd);
}

function allocateTempVertexId(mesh: HalfEdgeMesh, seed: { value: number }): string {
  let id = `__cand_v_${seed.value++}`;
  while (mesh.getVertex(id) !== undefined) {
    id = `__cand_v_${seed.value++}`;
  }
  return id;
}

/**
 * Validate a candidate face polygon against geometric invariants and a dry-run
 * insertion on a cloned `HalfEdgeMesh`, without mutating `mesh`.
 */
export function validateCandidateFace(
  mesh: HalfEdgeMesh,
  points: readonly CandidateFacePoint[],
): CandidateFaceValidation {
  if (points.length < 3) {
    return { valid: false, reason: "A face requires at least 3 vertices" };
  }

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!.position;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return { valid: false, reason: "Face vertices must have finite coordinates" };
    }
  }

  const seenVertexIds = new Set<string>();
  for (const pt of points) {
    if (pt.snappedVertexId !== null) {
      if (seenVertexIds.has(pt.snappedVertexId)) {
        return { valid: false, reason: "Face vertices must be distinct" };
      }
      seenVertexIds.add(pt.snappedVertexId);
    }
  }

  const positions = points.map((pt) => pt.position);
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      if (dist(positions[i]!, positions[j]!) <= GEOM_EPS) {
        return { valid: false, reason: "Face contains duplicate or degenerate vertex positions" };
      }
    }
  }

  if (isSelfIntersectingPolygon(positions)) {
    return { valid: false, reason: "Face edges cannot self-intersect" };
  }
  if (!isConvexPolygon(positions)) {
    return { valid: false, reason: "Face must be strictly convex" };
  }

  // Dry-run topological insertion on a cloned HalfEdgeMesh
  const candidateMesh = projectDataToMesh(meshToProjectData(mesh));
  const seed = { value: 0 };
  const vertexIds: string[] = [];

  try {
    for (const pt of points) {
      if (pt.snappedVertexId !== null) {
        candidateMesh.requireVertex(pt.snappedVertexId);
        vertexIds.push(pt.snappedVertexId);
      } else {
        const tempId = allocateTempVertexId(candidateMesh, seed);
        candidateMesh.addVertex(pt.position, 0, tempId);
        vertexIds.push(tempId);
      }
    }
    candidateMesh.addFace(vertexIds);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  // Check geometric interior overlap / edge crossing against existing faces (catches unsnapped overlaps)
  const candCentroid = polygonCentroid(positions);
  const existingFaces = mesh.getFaces();
  for (const face of existingFaces) {
    const faceVerts = mesh.getFaceVertices(face.id);
    const facePts = faceVerts.map((v) => ({ x: v.x, y: v.y }));
    const faceCentroid = polygonCentroid(facePts);

    if (
      isStrictlyInsidePolygon(candCentroid, facePts) ||
      isStrictlyInsidePolygon(faceCentroid, positions)
    ) {
      return { valid: false, reason: `Face overlaps existing face "${face.id}"` };
    }

    for (const pt of points) {
      if (pt.snappedVertexId === null && isStrictlyInsidePolygon(pt.position, facePts)) {
        return { valid: false, reason: `Face vertex lies inside existing face "${face.id}"` };
      }
    }
    for (const fv of faceVerts) {
      if (!seenVertexIds.has(fv.id) && isStrictlyInsidePolygon(fv, positions)) {
        return { valid: false, reason: `Face encloses existing vertex "${fv.id}"` };
      }
    }
  }

  for (const edge of mesh.getEdges()) {
    const [a, b] = mesh.getEdgeEndpoints(edge.id);
    for (let i = 0; i < points.length; i++) {
      const p1 = points[i]!;
      const p2 = points[(i + 1) % points.length]!;
      const sharesEndpoint =
        (p1.snappedVertexId !== null && (p1.snappedVertexId === a.id || p1.snappedVertexId === b.id)) ||
        (p2.snappedVertexId !== null && (p2.snappedVertexId === a.id || p2.snappedVertexId === b.id));
      if (!sharesEndpoint && segmentsCrossStrictly(p1.position, p2.position, a, b)) {
        return { valid: false, reason: `Face edge crosses existing edge "${edge.id}"` };
      }
    }
  }

  return { valid: true };
}
