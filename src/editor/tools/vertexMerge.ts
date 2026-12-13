import {
  dist,
  findTurnHalfEdge,
  mergeEdgeWidthScales,
  projectDataToMesh,
  reverseEdgeWidthScales,
  vertexPairKey,
} from "../../core/index.ts";
import type { HalfEdgeMesh, ProjectData, Vec2, VertexPair } from "../../core/index.ts";
import { withMesh } from "../projectEdits.ts";

/** How close a dragged vertex must land on a snapped vertex (in world units) to merge with it. */
const MERGE_EPSILON = 1e-6;

/** Vertices sharing a face but no edge with `vertexId`: merging into one would fold the face onto itself. */
export function faceDiagonalIds(mesh: HalfEdgeMesh, vertexId: string): Set<string> {
  const ids = new Set<string>();
  for (const he of mesh.getVertexHalfEdges(vertexId)) {
    if (he.face === null) {
      continue;
    }
    const corners = mesh.getFaceVertices(he.face);
    const at = corners.findIndex((v) => v.id === vertexId);
    corners.forEach((v, i) => {
      const gap = Math.abs(i - at);
      if (gap > 1 && gap < corners.length - 1) {
        ids.add(v.id);
      }
    });
  }
  return ids;
}

function findMergeTarget(
  mesh: HalfEdgeMesh,
  moverId: string,
  pos: Vec2,
  tolerance: number,
  movers: ReadonlySet<string>,
): string | null {
  const diagonals = faceDiagonalIds(mesh, moverId);
  let best: string | null = null;
  let bestDist = tolerance;
  for (const v of mesh.getVertices()) {
    if (movers.has(v.id) || diagonals.has(v.id)) {
      continue;
    }
    const d = dist(v, pos);
    if (d <= bestDist) {
      bestDist = d;
      best = v.id;
    }
  }
  return best;
}

/**
 * The dragged vertex merges into `snappedVertexId`, each partner into the vertex near its own target.
 * `null` when the axis constraint pulled the dragged vertex's target off the snapped vertex.
 */
export function findVertexMerges(
  startMesh: HalfEdgeMesh,
  draggedId: string,
  snappedVertexId: string,
  moves: ReadonlyMap<string, Vec2>,
  tolerance: number,
): Map<string, string> | null {
  const target = startMesh.requireVertex(snappedVertexId);
  if (dist(moves.get(draggedId)!, target) > MERGE_EPSILON) {
    return null;
  }
  const movers = new Set(moves.keys());
  const merges = new Map<string, string>([[draggedId, snappedVertexId]]);
  for (const [id, pos] of moves) {
    if (id === draggedId) {
      continue;
    }
    const partnerTarget = findMergeTarget(startMesh, id, pos, tolerance, movers);
    if (partnerTarget !== null) {
      merges.set(id, partnerTarget);
    }
  }
  return merges;
}

/** Merges for movers whose targets coincide, as mirrored partners do on their axis; the dragged vertex is kept. */
export function findCoincidentMerges(moves: ReadonlyMap<string, Vec2>, draggedId: string): Map<string, string> {
  const ordered = [...moves].sort(([a], [b]) => (a === draggedId ? -1 : b === draggedId ? 1 : 0));
  const merges = new Map<string, string>();
  for (let i = 0; i < ordered.length; i++) {
    const [keepId, keepPos] = ordered[i]!;
    if (merges.has(keepId)) {
      continue;
    }
    for (let j = i + 1; j < ordered.length; j++) {
      const [id, pos] = ordered[j]!;
      if (!merges.has(id) && dist(pos, keepPos) <= MERGE_EPSILON) {
        merges.set(id, keepId);
      }
    }
  }
  return merges;
}

function remapPair(pair: VertexPair, merges: ReadonlyMap<string, string>): VertexPair {
  return [merges.get(pair[0]) ?? pair[0], merges.get(pair[1]) ?? pair[1]];
}

/** Untouched entries first, so a kept vertex or edge wins over the one merged into it. */
function keptFirst<T>(entries: readonly T[], isRemapped: (entry: T) => boolean): T[] {
  return [...entries.filter((e) => !isRemapped(e)), ...entries.filter(isRemapped)];
}

/**
 * `project` with each vertex in `merges` replaced by its target. Merging the ends of an edge collapses it: its
 * faces lose a corner and its triangles are removed. Throws when a face folds onto itself or the mesh is invalid.
 */
export function withMergedVertices(project: ProjectData, merges: ReadonlyMap<string, string>): ProjectData {
  const faces = project.faces.flatMap((face) => {
    const remapped = face.vertexIds.map((id) => merges.get(id) ?? id);
    const vertexIds = remapped.filter((id, i) => id !== remapped[(i + 1) % remapped.length]);
    if (new Set(vertexIds).size !== vertexIds.length) {
      throw new Error(`Merging folds face "${face.id}" onto itself`);
    }
    return vertexIds.length < 3 ? [] : [{ id: face.id, vertexIds }];
  });
  return withRebuiltFaces(project, faces, merges);
}

/**
 * `project` over `faces` instead of its own, with the vertices in `merges` replaced by their targets.
 * Overrides follow their vertices or are dropped when they no longer apply. Throws when the mesh is invalid.
 */
export function withRebuiltFaces(
  project: ProjectData,
  faces: ProjectData["faces"],
  merges: ReadonlyMap<string, string> = new Map(),
): ProjectData {
  const used = new Set(faces.flatMap((f) => f.vertexIds));
  const mesh = projectDataToMesh({
    ...project,
    vertices: project.vertices.filter((v) => used.has(v.id)),
    faces,
    edgeStates: [],
    cornerOverrides: [],
    vertexCornerOverrides: [],
    widthOverrides: [],
    turnPositions: [],
    links: [],
  });

  const touchesMerged = (e: { readonly vertices: VertexPair }) => merges.has(e.vertices[0]) || merges.has(e.vertices[1]);
  const seenEdges = new Set<string>();
  for (const entry of keptFirst(project.edgeStates, touchesMerged)) {
    const [a, b] = remapPair(entry.vertices, merges);
    const edge = mesh.findEdgeBetween(a, b);
    const key = vertexPairKey([a, b]);
    if (edge === null || seenEdges.has(key)) {
      continue;
    }
    seenEdges.add(key);
    if (mesh.isBoundaryEdge(edge.id)) {
      if (entry.cut) {
        mesh.setEdgeCut(edge.id, true);
      }
      continue;
    }
    mesh.setEdgeState(edge.id, entry.state);
    if (entry.state === "cross" && entry.chirality === "right") {
      mesh.setEdgeChirality(edge.id, "right");
    }
    if (entry.seam) {
      mesh.setEdgeSeam(edge.id, true);
    }
  }

  for (const { edges } of project.links ?? []) {
    const [a, b] = edges.map((pair) => mesh.findEdgeBetween(...remapPair(pair, merges))?.id);
    const canLink = (id: string | undefined): id is string =>
      id !== undefined && mesh.isEdgeCut(id) && mesh.getLinkedEdge(id) === null;
    if (a !== b && canLink(a) && canLink(b)) {
      mesh.linkEdges(a, b);
    }
  }

  const seenCorners = new Set<string>();
  for (const entry of keptFirst(project.cornerOverrides, touchesMerged)) {
    const [a, b] = remapPair(entry.vertices, merges);
    const edge = mesh.findEdgeBetween(a, b);
    const key = vertexPairKey([a, b]);
    if (edge === null || seenCorners.has(key) || mesh.getEffectiveEdgeState(edge.id) !== "wall" || mesh.isEdgeCut(edge.id)) {
      continue;
    }
    // An "arc" boundary edge zipped into an interior wall loses its override: arc is boundary-only.
    if (entry.cornerStyle === "arc" && !mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    seenCorners.add(key);
    mesh.setEdgeCornerStyle(edge.id, entry.cornerStyle);
  }

  for (const { vertices, scales } of keptFirst(project.widthOverrides ?? [], touchesMerged)) {
    const [a, b] = remapPair(vertices, merges);
    const edge = mesh.findEdgeBetween(a, b);
    if (edge === null) {
      continue;
    }
    const oriented = mesh.getEdgeEndpoints(edge.id)[0].id === a ? scales : reverseEdgeWidthScales(scales);
    const own = mesh.getEdgeWidthScales(edge.id);
    mesh.setEdgeWidthScales(edge.id, own ? mergeEdgeWidthScales(own, oriented) : oriented);
  }

  for (const entry of keptFirst(project.turnPositions ?? [], touchesMerged)) {
    const halfEdge = findTurnHalfEdge(mesh, { vertices: remapPair(entry.vertices, merges), side: entry.side });
    const isTurn =
      halfEdge !== null &&
      halfEdge.face !== null &&
      mesh.getEffectiveEdgeState(halfEdge.edge) === "wall" &&
      !mesh.isEdgeCut(halfEdge.edge);
    if (isTurn && mesh.getTurnPosition(halfEdge.id) === undefined) {
      mesh.setTurnPosition(halfEdge.id, entry);
    }
  }

  const seenVertices = new Set<string>();
  for (const entry of keptFirst(project.vertexCornerOverrides ?? [], (o) => merges.has(o.vertexId))) {
    const id = merges.get(entry.vertexId) ?? entry.vertexId;
    if (seenVertices.has(id) || !mesh.hasWallCornerAtVertex(id)) {
      continue;
    }
    seenVertices.add(id);
    mesh.setVertexCornerStyle(id, entry.cornerStyle);
  }

  return withMesh(project, mesh);
}
