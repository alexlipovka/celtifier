import type { SubdivisionBoundaryMode } from "../core/index.ts";
import type { EditorContext } from "../editor/index.ts";

/** Palette index of `strandId` (strand colours are indexed by strand order), or null if absent. */
export function findStrandIndex(
  strands: readonly { readonly strandId: string }[],
  strandId: string | null,
): number | null {
  if (strandId === null) {
    return null;
  }
  const index = strands.findIndex((s) => s.strandId === strandId);
  return index < 0 ? null : index;
}

/** Run the single-strand solver as one undo step; a disconnected mesh leaves a note. */
export function makeSingleStrand(ctx: EditorContext): void {
  const result = ctx.doc.getState().applySingleStrandSolver();
  ctx.ui.getState().setPinnedStrandId(null);
  if (result.afterLoopCount > 1) {
    ctx.ui
      .getState()
      .setWarningMessage(
        `Mesh has ${result.componentCount} disconnected parts, so it keeps ${result.afterLoopCount} strands`,
      );
  } else {
    ctx.ui.getState().clearWarning();
  }
}

/** Catmull-Clark subdivide the mesh as one undo step; a cap error becomes a warning. */
export function subdivideMesh(ctx: EditorContext, boundaryMode: SubdivisionBoundaryMode, maxFaces?: number): void {
  const result = ctx.doc.getState().applyCatmullClarkSubdivision({ boundaryMode, maxFaces });
  if (result.ok) {
    ctx.ui.getState().setPinnedStrandId(null);
    ctx.ui.getState().clearWarning();
  } else {
    ctx.ui.getState().setWarningMessage(result.error);
  }
}

/** Move the symmetry origin to the centre of the knot bounds (no-op for an empty knot). */
export function centerSymmetryOnMesh(ctx: EditorContext): void {
  const bounds = ctx.doc.getState().getDerived().bounds;
  if (bounds === null) {
    return;
  }
  ctx.ui.getState().setSymmetry({
    origin: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 },
  });
}
