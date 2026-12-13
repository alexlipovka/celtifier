import { convexPolygonsOverlap, projectDataToMesh } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { ActionResult } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { withMesh } from "../projectEdits.ts";
import { withRebuiltFaces } from "./vertexMerge.ts";

/** Overlaps thinner than this are rounding noise, as between faces that share an edge. */
const OVERLAP_EPS = 1e-6;

/** Ids of the faces whose corners are all among `vertexIds`. */
export function findSelectedFaceIds(project: Pick<ProjectData, "faces">, vertexIds: readonly string[]): string[] {
  const selected = new Set(vertexIds);
  return project.faces.filter((f) => f.vertexIds.every((id) => selected.has(id))).map((f) => f.id);
}

function withoutFaces(project: ProjectData, faceIds: readonly string[]): ProjectData {
  const mesh = projectDataToMesh(project);
  faceIds.forEach((id) => mesh.deleteFace(id));
  return withMesh(project, mesh);
}

/** The selected faces as a project of their own, or null when no face has all its corners selected. */
export function getSelectionProject(ctx: EditorContext): ProjectData | null {
  const { project } = ctx.doc.getState();
  const kept = new Set(findSelectedFaceIds(project, ctx.transient.getState().selectedVertexIds));
  if (kept.size === 0) {
    return null;
  }
  const others = project.faces.filter((f) => !kept.has(f.id)).map((f) => f.id);
  const { generator: _generator, ...selection } = withoutFaces(project, others);
  return selection;
}

/**
 * The outline of `faces`, which all have the corner `vertexId`, joined into one polygon without that corner.
 * Null when they do not form a single fan around it or fewer than three corners remain.
 */
function outlineWithoutVertex(faces: ProjectData["faces"], vertexId: string): string[] | null {
  const directed = faces.flatMap((f) => f.vertexIds.map((id, i): [string, string] => [id, f.vertexIds[(i + 1) % f.vertexIds.length]!]));
  const keys = new Set(directed.map(([from, to]) => `${from}>${to}`));
  const outline = directed.filter(([from, to]) => from !== vertexId && to !== vertexId && !keys.has(`${to}>${from}`));
  const next = new Map(outline);
  const ends = new Set(next.values());
  if (next.size !== outline.length || ends.size !== outline.length) {
    return null;
  }
  const start = outline.find(([from]) => !ends.has(from))?.[0] ?? outline[0]?.[0];
  const ids: string[] = [];
  for (let id = start; id !== undefined && !ids.includes(id); id = next.get(id)) {
    ids.push(id);
  }
  const edgeCount = ends.has(start!) ? ids.length : ids.length - 1;
  return ids.length >= 3 && edgeCount === outline.length ? ids : null;
}

/**
 * `project` without vertex `vertexId`: the faces around it merge into one, or are removed when the merged
 * face would not be a valid one.
 */
function withoutVertex(project: ProjectData, vertexId: string): ProjectData {
  const around = project.faces.filter((f) => f.vertexIds.includes(vertexId));
  if (around.length === 0) {
    return project;
  }
  const vertexIds = outlineWithoutVertex(around, vertexId);
  if (vertexIds !== null) {
    const others = project.faces.filter((f) => !around.includes(f));
    const positions = new Map(project.vertices.map((v) => [v.id, v]));
    const pointsOf = (ids: readonly string[]) => ids.map((id) => positions.get(id)!);
    const merged = pointsOf(vertexIds);
    if (!others.some((f) => convexPolygonsOverlap(merged, pointsOf(f.vertexIds), OVERLAP_EPS))) {
      try {
        return withRebuiltFaces(project, [...others, { id: around[0]!.id, vertexIds }]);
      } catch {
        // The merged face is invalid, so its faces are removed instead.
      }
    }
  }
  return withoutFaces(project, around.map((f) => f.id));
}

/**
 * Delete the selection as one undo step and drop it: faces with every corner selected are removed, and each
 * other selected vertex is removed with the faces around it merged into one.
 */
export function deleteSelection(ctx: EditorContext): ActionResult {
  const doc = ctx.doc.getState();
  const transient = ctx.transient.getState();
  const faceIds = findSelectedFaceIds(doc.project, transient.selectedVertexIds);
  const inSelectedFace = new Set(doc.project.faces.filter((f) => faceIds.includes(f.id)).flatMap((f) => f.vertexIds));
  const next = transient.selectedVertexIds
    .filter((id) => !inSelectedFace.has(id))
    .reduce(withoutVertex, withoutFaces(doc.project, faceIds));
  if (next.faces.length === doc.project.faces.length && next.vertices.length === doc.project.vertices.length) {
    return fail(ctx, new Error("Nothing to delete: select a vertex"));
  }
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  doc.setProject(next);
  transient.setSelectedVertexIds([]);
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
  return { ok: true };
}
