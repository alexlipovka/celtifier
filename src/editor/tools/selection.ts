import { projectDataToMesh } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { ActionResult } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { withMesh } from "../projectEdits.ts";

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

/** Delete the selected faces as one undo step and drop the selection. */
export function deleteSelection(ctx: EditorContext): ActionResult {
  const doc = ctx.doc.getState();
  const transient = ctx.transient.getState();
  const faceIds = findSelectedFaceIds(doc.project, transient.selectedVertexIds);
  if (faceIds.length === 0) {
    return fail(ctx, new Error("Nothing to delete: select every corner of a face"));
  }
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  doc.setProject(withoutFaces(doc.project, faceIds));
  transient.setSelectedVertexIds([]);
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
  return { ok: true };
}
