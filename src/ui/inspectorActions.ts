import {
  countMinimumStrands,
  fitRibbonWidth,
  type ProjectData,
  type SubdivisionBoundaryMode,
} from "../core/index.ts";
import type { EditorContext } from "../editor/index.ts";
import type { DerivedKnotState } from "../editor/pipeline.ts";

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

/** Painted Bend and Corner styles plus moved turns: what "Reset shapes" clears. */
export function countShapeOverrides(
  project: Pick<ProjectData, "cornerOverrides" | "vertexCornerOverrides" | "turnPositions">,
): number {
  return (
    project.cornerOverrides.length + (project.vertexCornerOverrides?.length ?? 0) + (project.turnPositions?.length ?? 0)
  );
}

export function hasCatsEars({ ribbon, vertexCornerOverrides = [] }: ProjectData): boolean {
  return ribbon.vertexCornerStyle === "catsEar" || vertexCornerOverrides.some((o) => o.cornerStyle === "catsEar");
}

/** False once every face component is already at its minimum strand count. */
export function canMakeSingleStrand(derived: Pick<DerivedKnotState, "mesh" | "topology">): boolean {
  return derived.topology.strands.length > countMinimumStrands(derived.mesh);
}

function disconnectedPartsMessage(componentCount: number, strandCount: number): string {
  return `Mesh has ${componentCount} disconnected parts, so it keeps ${strandCount} strands`;
}

/** Run the single-strand solver as one undo step; a disconnected mesh leaves a note. */
export function makeSingleStrand(ctx: EditorContext): void {
  if (!canMakeSingleStrand(ctx.doc.getState().getDerived())) {
    return;
  }
  const result = ctx.doc.getState().applySingleStrandSolver();
  ctx.ui.getState().setPinnedStrandId(null);
  if (result.componentCount > 1 && result.afterLoopCount > 1) {
    ctx.ui.getState().setWarningMessage(disconnectedPartsMessage(result.componentCount, result.afterLoopCount));
  } else {
    ctx.ui.getState().clearWarning();
  }
}

export function hasSeams(project: Pick<ProjectData, "edgeStates">): boolean {
  return project.edgeStates.some((e) => e.seam);
}

/** Join strands through the welded seams as one undo step; a note says when more than one strand is left. */
export function openSeamDoors(ctx: EditorContext): void {
  const { afterLoopCount, componentCount } = ctx.doc.getState().openSeamDoors();
  ctx.ui.getState().setPinnedStrandId(null);
  if (afterLoopCount <= 1) {
    ctx.ui.getState().clearWarning();
  } else if (afterLoopCount === componentCount) {
    ctx.ui.getState().setWarningMessage(disconnectedPartsMessage(componentCount, afterLoopCount));
  } else {
    ctx.ui
      .getState()
      .setWarningMessage(`Opening doors on the seams alone can't make one strand: ${afterLoopCount} strands remain`);
  }
}

/** Wall up every welded seam as one undo step. */
export function closeSeamDoors(ctx: EditorContext): void {
  ctx.doc.getState().closeSeamDoors();
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
}

/** Set the widest ribbon that fits the knot as one undo step, and mark on canvas what limits it. */
export function fitRibbonWidthToMesh(ctx: EditorContext): void {
  const { project, getDerived, setRibbonParams } = ctx.doc.getState();
  const { mesh, topology } = getDerived();
  if (topology.strands.length === 0) {
    return;
  }
  const { ribbonWidth, pinch } = fitRibbonWidth(mesh, topology, project.ribbon);
  if (ribbonWidth === null) {
    ctx.ui.getState().setWarningMessage("Even the narrowest ribbon touches itself here, so the width is unchanged");
  } else {
    if (ribbonWidth !== project.ribbon.ribbonWidth) {
      setRibbonParams({ ribbonWidth });
    }
    ctx.ui.getState().clearWarning();
  }
  const { geometryVersion } = getDerived();
  ctx.transient.getState().setWidthPinch(pinch && { pinch, geometryVersion });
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
