import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "./halfEdgeMesh.ts";

export type SubdivisionBoundaryMode = "pinCorners" | "smooth";

export interface CatmullClarkOptions {
  /**
   * `smooth` applies the B-spline boundary rule to every boundary vertex; `pinCorners` (default) does
   * the same but keeps corners fixed (see `CORNER_TURN_THRESHOLD_DEG`).
   */
  readonly boundaryMode?: SubdivisionBoundaryMode;
  /** Maximum face count of the result (default 4000). */
  readonly maxFaces?: number;
}

export const DEFAULT_SUBDIVISION_MAX_FACES = 4000;

/**
 * A boundary vertex is a corner when the boundary turns by more than this angle there (either way),
 * or when it does not have exactly two boundary neighbours.
 */
export const CORNER_TURN_THRESHOLD_DEG = 30;

function boundaryTurnDeg(prev: Vec2, at: Vec2, next: Vec2): number {
  const ax = at.x - prev.x;
  const ay = at.y - prev.y;
  const bx = next.x - at.x;
  const by = next.y - at.y;
  return (Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180) / Math.PI;
}

function average(points: readonly Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

/** One planar Catmull-Clark step into a new mesh; split edges keep their state, seam flag and corner override. */
export function subdivideCatmullClark(
  mesh: HalfEdgeMesh,
  options: CatmullClarkOptions = {},
): HalfEdgeMesh {
  const boundaryMode = options.boundaryMode ?? "pinCorners";
  if (boundaryMode !== "pinCorners" && boundaryMode !== "smooth") {
    throw new Error(`Invalid boundaryMode "${String(boundaryMode)}"`);
  }
  const maxFaces = options.maxFaces ?? DEFAULT_SUBDIVISION_MAX_FACES;
  if (!Number.isInteger(maxFaces) || maxFaces < 1) {
    throw new Error(`maxFaces must be an integer >= 1, received ${String(maxFaces)}`);
  }

  const faces = mesh.getFaces();
  const resultFaceCount = faces.reduce((n, f) => n + mesh.getFaceHalfEdges(f.id).length, 0);
  if (resultFaceCount > maxFaces) {
    throw new Error(`Subdivision would produce ${resultFaceCount} faces, above the cap of ${maxFaces}`);
  }

  const facePoints = new Map<string, Vec2>();
  for (const face of faces) {
    facePoints.set(face.id, average(mesh.getFaceVertices(face.id)));
  }

  const edges = mesh.getEdges().filter((e) => {
    const he = mesh.requireHalfEdge(e.halfEdge);
    return he.face !== null || mesh.requireHalfEdge(he.twin).face !== null;
  });
  const edgeMidpoints = new Map<string, Vec2>();
  const edgePoints = new Map<string, Vec2>();
  for (const edge of edges) {
    const mid = mesh.getEdgeMidpoint(edge.id);
    edgeMidpoints.set(edge.id, mid);
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    if (he.face !== null && twin.face !== null) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      edgePoints.set(edge.id, average([a, b, facePoints.get(he.face)!, facePoints.get(twin.face)!]));
    } else {
      edgePoints.set(edge.id, mid);
    }
  }

  const vertexPoints = new Map<string, Vec2>();
  for (const vertex of mesh.getVertices()) {
    const halfEdges = mesh.getVertexHalfEdges(vertex.id);
    const adjacentFaces = new Set<string>();
    const boundaryNeighbors: Vec2[] = [];
    for (const he of halfEdges) {
      if (he.face !== null) {
        adjacentFaces.add(he.face);
      }
      if (mesh.isBoundaryEdge(he.edge)) {
        boundaryNeighbors.push(mesh.getHalfEdgeDest(he.id));
      }
    }
    if (adjacentFaces.size === 0) {
      continue;
    }
    if (boundaryNeighbors.length > 0) {
      const [n0, n1] = boundaryNeighbors as [Vec2, Vec2];
      const smoothed =
        boundaryNeighbors.length === 2 &&
        (boundaryMode === "smooth" || boundaryTurnDeg(n0, vertex, n1) <= CORNER_TURN_THRESHOLD_DEG);
      if (smoothed) {
        vertexPoints.set(vertex.id, {
          x: 0.75 * vertex.x + 0.125 * (n0.x + n1.x),
          y: 0.75 * vertex.y + 0.125 * (n0.y + n1.y),
        });
      } else {
        vertexPoints.set(vertex.id, { x: vertex.x, y: vertex.y });
      }
      continue;
    }
    const n = halfEdges.length;
    const f = average([...adjacentFaces].map((id) => facePoints.get(id)!));
    const r = average(halfEdges.map((he) => edgeMidpoints.get(he.edge)!));
    vertexPoints.set(vertex.id, {
      x: (f.x + 2 * r.x + (n - 3) * vertex.x) / n,
      y: (f.y + 2 * r.y + (n - 3) * vertex.y) / n,
    });
  }

  const out = new HalfEdgeMesh();
  const vertexIds = new Map<string, string>();
  for (const [id, p] of vertexPoints) {
    vertexIds.set(id, out.addVertex(p).id);
  }
  const edgeIds = new Map<string, string>();
  for (const [id, p] of edgePoints) {
    edgeIds.set(id, out.addVertex(p).id);
  }
  const faceIds = new Map<string, string>();
  for (const [id, p] of facePoints) {
    faceIds.set(id, out.addVertex(p).id);
  }

  for (const face of faces) {
    const hes = mesh.getFaceHalfEdges(face.id);
    hes.forEach((he, i) => {
      const prev = hes[(i - 1 + hes.length) % hes.length]!;
      const quad = [
        vertexIds.get(he.origin)!,
        edgeIds.get(he.edge)!,
        faceIds.get(face.id)!,
        edgeIds.get(prev.edge)!,
      ];
      try {
        out.addFace(quad);
      } catch (err) {
        throw new Error(
          `Subdivision produced an invalid face around vertex "${he.origin}" of face "${face.id}": ${
            (err as Error).message
          }`,
        );
      }
    });
  }

  for (const edge of edges) {
    const [a, b] = mesh.getEdgeEndpoints(edge.id);
    const mid = edgeIds.get(edge.id)!;
    for (const end of [a, b]) {
      const child = out.findEdgeBetween(vertexIds.get(end.id)!, mid);
      if (!child) {
        continue;
      }
      out.setEdgeState(child.id, edge.state);
      if (edge.seam) {
        out.setEdgeSeam(child.id, true);
      }
      if (edge.chirality === "right" && out.getEffectiveEdgeState(child.id) === "cross") {
        out.setEdgeChirality(child.id, "right");
      }
      if (edge.cornerStyle !== undefined && out.getEffectiveEdgeState(child.id) === "wall") {
        out.setEdgeCornerStyle(child.id, edge.cornerStyle);
      }
      if (edge.widthScales) {
        out.setEdgeWidthScales(child.id, edge.widthScales, end === a ? vertexIds.get(a.id)! : mid);
      }
    }
  }

  for (const [oldVid, newVid] of vertexIds) {
    const cornerStyle = mesh.getVertexCornerStyle(oldVid);
    if (cornerStyle !== undefined && out.hasWallCornerAtVertex(newVid)) {
      out.setVertexCornerStyle(newVid, cornerStyle);
    }
  }

  return out;
}
