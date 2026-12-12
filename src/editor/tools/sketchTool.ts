import { addSketchStroke, dist, findSketchStrokeAt } from "../../core/index.ts";
import type { SketchStroke, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { readProjectSketch, withProjectSketch } from "../sketchProject.ts";
import { worldToScreen } from "./coords.ts";
import { snapToGrid } from "./snap.ts";
import { EXACT_WELD_TOLERANCE, getSymmetryTransforms, snapToSymmetryElements } from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";

/** Freehand points closer together than this add noise, not shape. */
const MIN_SAMPLE_DISTANCE_PX = 3;
export const SKETCH_ERASE_RADIUS_PX = 12;

function joinTolerance(ctx: EditorContext): number {
  const ui = ctx.ui.getState();
  return ui.vertexSnapEnabled
    ? ui.vertexSnapRadiusPx / ctx.transient.getState().camera.zoom
    : EXACT_WELD_TOLERANCE;
}

/** A stroke end on the nearest junction, else on a symmetry axis or the grid when those apply. */
function snapStrokeEnd(ctx: EditorContext, p: Vec2): Vec2 {
  const tolerance = joinTolerance(ctx);
  const junctions = (readProjectSketch(ctx.doc.getState().project) ?? [])
    .flatMap(({ points }) => [points[0]!, points.at(-1)!])
    .filter((j) => dist(j, p) <= tolerance)
    .sort((a, b) => dist(a, p) - dist(b, p));
  if (junctions[0]) {
    return junctions[0];
  }
  const ui = ctx.ui.getState();
  const onAxis = snapToSymmetryElements(ui.symmetry, p, tolerance);
  return onAxis === p ? snapToGrid(p, ui) : onAxis;
}

export function sketchPointerDown(ctx: EditorContext, worldPt: Vec2): void {
  ctx.ui.getState().clearWarning();
  const start = snapStrokeEnd(ctx, worldPt);
  ctx.transient.getState().setSketchDraft({ points: [start, start] });
}

export function sketchPointerMove(ctx: EditorContext, worldPt: Vec2): void {
  const transient = ctx.transient.getState();
  const points = transient.sketchDraft?.points;
  if (points === undefined) {
    return;
  }
  const end = snapStrokeEnd(ctx, worldPt);
  if (ctx.ui.getState().sketchMode === "line") {
    transient.setSketchDraft({ points: [points[0]!, end] });
    return;
  }
  const samples = points.slice(0, -1);
  const isFarEnough =
    dist(worldToScreen(samples.at(-1)!, transient.camera), worldToScreen(worldPt, transient.camera)) >=
    MIN_SAMPLE_DISTANCE_PX;
  transient.setSketchDraft({ points: [...samples, ...(isFarEnough ? [worldPt] : []), end] });
}

export function sketchPointerUp(ctx: EditorContext, worldPt: Vec2): void {
  sketchPointerMove(ctx, worldPt);
  const transient = ctx.transient.getState();
  const drawn = transient.sketchDraft?.points;
  transient.setSketchDraft(null);
  if (drawn === undefined) {
    return;
  }
  const doc = ctx.doc.getState();
  const ui = ctx.ui.getState();
  const sketch = readProjectSketch(doc.project);
  const base: readonly SketchStroke[] = sketch ?? [];
  try {
    const strokes = getSymmetryTransforms(ui.symmetry).reduce(
      (current, transform) => addSketchStroke(current, drawn.map(transform.apply), joinTolerance(ctx)),
      base,
    );
    if (strokes === base) {
      return;
    }
    const replacesMesh = sketch === null && doc.project.faces.length > 0;
    doc.setProject(withProjectSketch(doc.project, strokes));
    ui.setPinnedStrandId(null);
    if (replacesMesh) {
      ui.setWarningMessage("The sketch replaced the open mesh; undo brings it back");
    }
  } catch (err) {
    ui.setWarningMessage(err instanceof Error ? err.message : String(err));
  }
}

/** Strokes an erase press at `p` removes: the one within `reach` and its symmetric copies. */
export function findErasedStrokes(
  strokes: readonly SketchStroke[],
  p: Vec2,
  symmetry: SymmetryConfig,
  reach: number,
): ReadonlySet<number> {
  if (findSketchStrokeAt(strokes, p, reach) === null) {
    return new Set();
  }
  const hits = getSymmetryTransforms(symmetry).map((t) => findSketchStrokeAt(strokes, t.apply(p), reach));
  return new Set(hits.filter((i) => i !== null));
}

export function beginSketchErase(ctx: EditorContext, worldPt: Vec2, reach: number): void {
  ctx.ui.getState().clearWarning();
  if (readProjectSketch(ctx.doc.getState().project) === null) {
    ctx.ui.getState().setWarningMessage("Nothing to erase: this mesh does not come from a sketch");
    return;
  }
  ctx.doc.getState().beginTransaction();
  eraseSketchAt(ctx, worldPt, reach);
}

export function eraseSketchAt(ctx: EditorContext, worldPt: Vec2, reach: number): void {
  const doc = ctx.doc.getState();
  const strokes = doc.inTransaction ? readProjectSketch(doc.project) : null;
  if (strokes === null) {
    return;
  }
  const erased = findErasedStrokes(strokes, worldPt, ctx.ui.getState().symmetry, reach);
  if (erased.size === 0) {
    return;
  }
  try {
    doc.updateProjectLive(withProjectSketch(doc.project, strokes.filter((_, i) => !erased.has(i))));
    ctx.ui.getState().setPinnedStrandId(null);
  } catch (err) {
    ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : String(err));
  }
}
