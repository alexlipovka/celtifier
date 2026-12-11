import { dist, generateCoonsPatchMesh, meshToProjectData, validateCoonsPatch } from "../../core/index.ts";
import type { CoonsPatchControls, CoonsPatchPreset, CoonsPatchValidation, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { createCoonsDraft, normalizeZero } from "../transientStore.ts";
import type { CameraState, CoonsDraftState, CoonsHandleRef } from "../transientStore.ts";
import { worldToScreen } from "./coords.ts";
import type { SnapUiSettings } from "./snap.ts";

export const COONS_HANDLE_PICK_RADIUS_PX = 12;

export type CoonsStagingResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

type Side = "top" | "right" | "bottom" | "left";

/** The two tangent handles each corner drags along: `[side, index]` pairs, corners in TL, TR, BR, BL order. */
const CORNER_HANDLES: readonly (readonly [Side, 0 | 1])[][] = [
  [["top", 0], ["left", 0]],
  [["top", 1], ["right", 0]],
  [["right", 1], ["bottom", 1]],
  [["bottom", 0], ["left", 1]],
];

const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];

export interface CoonsHandlePoint {
  readonly ref: CoonsHandleRef;
  readonly position: Vec2;
}

/** All 12 control points: corners first, then the 8 tangent handles. */
export function getCoonsHandlePoints(controls: CoonsPatchControls): CoonsHandlePoint[] {
  const points: CoonsHandlePoint[] = controls.corners.map((position, index) => ({
    ref: { kind: "corner", index: index as 0 | 1 | 2 | 3 },
    position,
  }));
  for (const side of SIDES) {
    for (const index of [0, 1] as const) {
      points.push({ ref: { kind: "handle", side, index }, position: controls.handles[side][index] });
    }
  }
  return points;
}

/** The control point nearest `screenPt` within the pick radius; corners win ties. */
export function hitTestCoonsHandle(
  controls: CoonsPatchControls,
  camera: CameraState,
  screenPt: Vec2,
  pickRadiusPx = COONS_HANDLE_PICK_RADIUS_PX,
): CoonsHandleRef | null {
  let best: CoonsHandleRef | null = null;
  let bestDist = pickRadiusPx;
  for (const { ref, position } of getCoonsHandlePoints(controls)) {
    const d = dist(worldToScreen(position, camera), screenPt);
    if (d < bestDist || (best === null && d <= bestDist)) {
      bestDist = d;
      best = ref;
    }
  }
  return best;
}

function withHandle(controls: CoonsPatchControls, side: Side, index: 0 | 1, pos: Vec2): CoonsPatchControls {
  const pair = controls.handles[side];
  const next: readonly [Vec2, Vec2] = index === 0 ? [pos, pair[1]] : [pair[0], pos];
  return { ...controls, handles: { ...controls.handles, [side]: next } };
}

/** Move one control point; a corner carries its two tangent handles by the same offset. */
export function moveCoonsHandle(controls: CoonsPatchControls, ref: CoonsHandleRef, pos: Vec2): CoonsPatchControls {
  if (ref.kind === "handle") {
    return withHandle(controls, ref.side, ref.index, pos);
  }
  const old = controls.corners[ref.index];
  const dx = pos.x - old.x;
  const dy = pos.y - old.y;
  const corners = controls.corners.slice() as [Vec2, Vec2, Vec2, Vec2];
  corners[ref.index] = pos;
  let next: CoonsPatchControls = { ...controls, corners };
  for (const [side, index] of CORNER_HANDLES[ref.index]!) {
    const h = next.handles[side][index];
    next = withHandle(next, side, index, { x: h.x + dx, y: h.y + dy });
  }
  return next;
}

function snapToGrid(p: Vec2, ui: SnapUiSettings): Vec2 {
  if (!ui.gridSnapEnabled || ui.gridSpacing <= 0) {
    return { x: normalizeZero(p.x), y: normalizeZero(p.y) };
  }
  const s = ui.gridSpacing;
  return { x: normalizeZero(Math.round(p.x / s) * s), y: normalizeZero(Math.round(p.y / s) * s) };
}

const previewCache = new WeakMap<CoonsDraftState, CoonsPatchValidation>();

/** Live `rows x cols` preview grid and invalid cells of `draft` (cached per draft object). */
export function getCoonsDraftPreview(draft: CoonsDraftState): CoonsPatchValidation {
  let preview = previewCache.get(draft);
  if (preview === undefined) {
    preview = validateCoonsPatch({ rows: draft.rows, cols: draft.cols, controls: draft.controls });
    previewCache.set(draft, preview);
  }
  return preview;
}

export interface StartCoonsStagingOptions {
  readonly preset?: CoonsPatchPreset;
  readonly rows?: number;
  readonly cols?: number;
}

/** Enter Coons Patch staging, dropping any in-progress interaction. */
export function startCoonsStaging(ctx: EditorContext, options: StartCoonsStagingOptions = {}): CoonsStagingResult {
  let draft: CoonsDraftState;
  try {
    draft = createCoonsDraft(options.preset, options.rows, options.cols);
  } catch (err) {
    return fail(ctx, err);
  }
  const doc = ctx.doc.getState();
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  ctx.transient.getState().resetTransientInteractions();
  ctx.transient.getState().setCoonsDraft(draft);
  ctx.ui.getState().clearWarning();
  return { ok: true };
}

function fail(ctx: EditorContext, err: unknown): CoonsStagingResult {
  const error = err instanceof Error ? err.message : String(err);
  ctx.ui.getState().setWarningMessage(error);
  return { ok: false, error };
}

function requireDraft(ctx: EditorContext): CoonsDraftState {
  const draft = ctx.transient.getState().coonsDraft;
  if (draft === null) {
    throw new Error("No Coons Patch is being staged");
  }
  return draft;
}

/** Change the staged grid size, keeping the controls. */
export function setCoonsGrid(ctx: EditorContext, rows: number, cols: number): CoonsStagingResult {
  try {
    const draft = requireDraft(ctx);
    createCoonsDraft("rectangle", rows, cols);
    ctx.transient.getState().setCoonsDraft({ ...draft, rows, cols });
    ctx.ui.getState().clearWarning();
    return { ok: true };
  } catch (err) {
    return fail(ctx, err);
  }
}

/** Reset the staged controls to `preset`, keeping rows and cols. */
export function setCoonsPreset(ctx: EditorContext, preset: CoonsPatchPreset): CoonsStagingResult {
  try {
    const draft = requireDraft(ctx);
    ctx.transient.getState().setCoonsDraft(createCoonsDraft(preset, draft.rows, draft.cols));
    ctx.ui.getState().clearWarning();
    return { ok: true };
  } catch (err) {
    return fail(ctx, err);
  }
}

/** Replace the mesh with the staged patch as one undo step; an invalid patch stays staged with a warning. */
export function applyCoonsStaging(ctx: EditorContext): CoonsStagingResult {
  try {
    const draft = requireDraft(ctx);
    const preview = getCoonsDraftPreview(draft);
    if (!preview.valid) {
      throw new Error(`Coons Patch has ${preview.invalidCells.length} invalid cell(s); reshape it before applying`);
    }
    const options = { rows: draft.rows, cols: draft.cols, controls: draft.controls };
    const mesh = generateCoonsPatchMesh(options);
    const doc = ctx.doc.getState();
    if (doc.inTransaction) {
      doc.cancelTransaction();
    }
    const project = doc.project;
    doc.setProject(
      meshToProjectData(mesh, project.ribbon, { kind: "coonsPatch", options: structuredClone(options) }, project),
    );
    ctx.ui.getState().setPinnedStrandId(null);
    ctx.ui.getState().clearWarning();
    ctx.transient.getState().resetTransientInteractions();
    return { ok: true };
  } catch (err) {
    return fail(ctx, err);
  }
}

/** Leave staging without touching the document. */
export function cancelCoonsStaging(ctx: EditorContext): void {
  ctx.transient.getState().setCoonsDraft(null);
  ctx.ui.getState().clearWarning();
}

/** Pointer handling while staging; the controller routes every tool here while a draft exists. */
export function coonsPointerDown(
  ctx: EditorContext,
  screenPt: Vec2,
  pickRadiusPx = COONS_HANDLE_PICK_RADIUS_PX,
): void {
  const transient = ctx.transient.getState();
  const draft = transient.coonsDraft;
  if (draft === null) {
    return;
  }
  const activeHandle = hitTestCoonsHandle(draft.controls, transient.camera, screenPt, pickRadiusPx);
  transient.setCoonsDraft({ ...draft, activeHandle });
}

export function coonsPointerMove(ctx: EditorContext, worldPt: Vec2): void {
  const transient = ctx.transient.getState();
  const draft = transient.coonsDraft;
  if (draft === null || draft.activeHandle === null) {
    return;
  }
  const pos = snapToGrid(worldPt, ctx.ui.getState());
  transient.setCoonsDraft({
    ...draft,
    preset: null,
    controls: moveCoonsHandle(draft.controls, draft.activeHandle, pos),
  });
}

export function coonsPointerUp(ctx: EditorContext): void {
  const transient = ctx.transient.getState();
  const draft = transient.coonsDraft;
  if (draft !== null && draft.activeHandle !== null) {
    transient.setCoonsDraft({ ...draft, activeHandle: null });
  }
}
