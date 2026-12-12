import {
  boundaryOutline,
  clamp,
  deserializeProject,
  dist,
  findSharedEdges,
  findStampSnap,
  placementTransform,
  pointInPolygon,
  projectDataToMesh,
  weldStamp,
} from "../../core/index.ts";
import type { BoundaryOutline, OutlineEdge, ProjectData, StampPlacement, StampWeld, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { withProjectSeams } from "../projectEdits.ts";
import { normalizeZero } from "../transientStore.ts";
import type { CameraState, StampDragKind, StampDraftState } from "../transientStore.ts";
import { screenToWorld, worldToScreen } from "./coords.ts";
import { snapToGrid } from "./snap.ts";

export const STAMP_HANDLE_PICK_RADIUS_PX = 12;
export const MIN_STAMP_SCALE = 0.05;
export const MAX_STAMP_SCALE = 20;

/** Gap between ghost and frame; it keeps a tiny ghost draggable beside its handles. */
const FRAME_PADDING_PX = 12;
const ROTATE_HANDLE_OFFSET_PX = 28;
const ROTATION_STEP_DEG = 15;
/** Faces in document and stamp together up to which a weld check is cheap enough for every pointer move. */
const LIVE_CHECK_MAX_FACES = 300;

export type StampStagingResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

type Geometry = Pick<ProjectData, "vertices" | "faces">;

const outlineCache = new WeakMap<Geometry["vertices"], { readonly faces: Geometry["faces"]; readonly outline: BoundaryOutline }>();

/** Boundary of `project`, cached until its vertices or faces change. */
function getOutline(project: ProjectData): BoundaryOutline {
  const cached = outlineCache.get(project.vertices);
  if (cached !== undefined && cached.faces === project.faces) {
    return cached.outline;
  }
  const outline = boundaryOutline(projectDataToMesh(project));
  outlineCache.set(project.vertices, { faces: project.faces, outline });
  return outline;
}

/** Half the size of the stamp's bounding box at scale 1. */
function halfSize({ center, edges }: BoundaryOutline): Vec2 {
  return {
    x: edges.reduce((max, { a }) => Math.max(max, Math.abs(a.x - center.x)), 0),
    y: edges.reduce((max, { a }) => Math.max(max, Math.abs(a.y - center.y)), 0),
  };
}

export interface StampFrame {
  /** Clockwise from the top left. */
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly rotateAnchor: Vec2;
  readonly rotateHandle: Vec2;
  readonly scaleHandle: Vec2;
}

/** World positions of the ghost's frame and handles. */
export function getStampFrame({ source, placement }: StampDraftState, camera: Pick<CameraState, "zoom">): StampFrame {
  const half = halfSize(getOutline(source));
  const x = half.x * placement.scale + FRAME_PADDING_PX / camera.zoom;
  const y = half.y * placement.scale + FRAME_PADDING_PX / camera.zoom;
  const at = placementTransform({ x: 0, y: 0 }, { ...placement, scale: 1, mirrored: false });
  const scaleHandle = at({ x, y });
  return {
    corners: [at({ x: -x, y: -y }), at({ x, y: -y }), scaleHandle, at({ x: -x, y })],
    rotateAnchor: at({ x: 0, y: -y }),
    rotateHandle: at({ x: 0, y: -y - ROTATE_HANDLE_OFFSET_PX / camera.zoom }),
    scaleHandle,
  };
}

export interface StampGhost {
  readonly faces: readonly (readonly Vec2[])[];
  readonly boundary: readonly (readonly [Vec2, Vec2])[];
}

/** World geometry of the staged stamp. */
export function getStampGhost({ source, placement }: StampDraftState): StampGhost {
  const { center, edges } = getOutline(source);
  const apply = placementTransform(center, placement);
  const placed = new Map(source.vertices.map((v) => [v.id, apply(v)]));
  return {
    faces: source.faces.map((f) => f.vertexIds.map((id) => placed.get(id)!)),
    boundary: edges.map(({ a, b }) => [apply(a), apply(b)]),
  };
}

function hitTestStamp(
  draft: StampDraftState,
  camera: CameraState,
  screenPt: Vec2,
  pickRadiusPx: number,
): StampDragKind | null {
  const frame = getStampFrame(draft, camera);
  const reaches = (p: Vec2): boolean => dist(worldToScreen(p, camera), screenPt) <= pickRadiusPx;
  if (reaches(frame.rotateHandle)) {
    return "rotate";
  }
  if (reaches(frame.scaleHandle)) {
    return "scale";
  }
  return pointInPolygon(screenToWorld(screenPt, camera), frame.corners) ? "move" : null;
}

interface CheckedWeld {
  readonly source: ProjectData;
  readonly target: ProjectData;
  readonly weld: StampWeld;
}

const weldCache = new WeakMap<StampPlacement, CheckedWeld>();

function weldDraft({ source, placement }: StampDraftState, target: ProjectData): StampWeld {
  const cached = weldCache.get(placement);
  if (cached !== undefined && cached.source === source && cached.target === target) {
    return cached.weld;
  }
  const weld = weldStamp(target, source, placement);
  weldCache.set(placement, { source, target, weld });
  return weld;
}

/**
 * Why `draft` cannot be welded into `target`, or null when it can. A large stamp mid-drag is not checked
 * and gives null too; Apply always checks.
 */
export function getStampError(draft: StampDraftState, target: ProjectData): string | null {
  const cached = weldCache.get(draft.placement);
  const current =
    cached !== undefined &&
    cached.source === draft.source &&
    cached.target.vertices === target.vertices &&
    cached.target.faces === target.faces;
  if (!current && draft.drag !== null && target.faces.length + draft.source.faces.length > LIVE_CHECK_MAX_FACES) {
    return null;
  }
  const weld = current ? cached.weld : weldDraft(draft, target);
  return weld.ok ? null : weld.error;
}

/** Boundary edges of `target` the ghost lies along, which Apply would weld. */
export function getStampSeams(draft: StampDraftState, target: ProjectData): OutlineEdge[] {
  return findSharedEdges(getOutline(target), getOutline(draft.source), draft.placement);
}

function fail(ctx: EditorContext, err: unknown): StampStagingResult {
  const error = err instanceof Error ? err.message : String(err);
  ctx.ui.getState().setWarningMessage(error);
  return { ok: false, error };
}

/** Stage `source` as a movable ghost in the middle of the 2D viewport, ending any other interaction. */
export function startStampStaging(ctx: EditorContext, source: ProjectData): StampStagingResult {
  try {
    if (getOutline(source).edges.length === 0) {
      throw new Error("The stamp has no faces");
    }
  } catch (err) {
    return fail(ctx, err);
  }
  const doc = ctx.doc.getState();
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  const transient = ctx.transient.getState();
  const { camera, viewportSize } = transient;
  const position =
    viewportSize === null
      ? { x: 0, y: 0 }
      : screenToWorld({ x: viewportSize.width / 2, y: viewportSize.height / 2 }, camera);
  transient.resetTransientInteractions();
  transient.setStampDraft({
    source,
    placement: { position, rotationDeg: 0, scale: 1, mirrored: false },
    drag: null,
  });
  ctx.ui.getState().setViewMode("2d");
  ctx.ui.getState().clearWarning();
  return { ok: true };
}

/** Stage a raw project JSON string; a bad one only leaves a warning. */
export function startStampStagingFromJson(ctx: EditorContext, raw: string): StampStagingResult {
  let source: ProjectData;
  try {
    source = deserializeProject(raw);
  } catch (err) {
    return fail(ctx, err);
  }
  return startStampStaging(ctx, source);
}

function normalizeDeg(deg: number): number {
  return normalizeZero(((deg % 360) + 360) % 360);
}

/** Apply `edit` to the ghost, and to where a running drag started, so the drag carries on from the result. */
function editPlacement(ctx: EditorContext, edit: (placement: StampPlacement) => StampPlacement): void {
  const transient = ctx.transient.getState();
  const draft = transient.stampDraft;
  if (draft === null) {
    return;
  }
  transient.setStampDraft({
    ...draft,
    placement: edit(draft.placement),
    drag: draft.drag && { ...draft.drag, start: edit(draft.drag.start) },
  });
  ctx.ui.getState().clearWarning();
}

export function rotateStampQuarter(ctx: EditorContext): void {
  editPlacement(ctx, (p) => ({ ...p, rotationDeg: normalizeDeg(p.rotationDeg + 90) }));
}

/** Mirror the ghost left to right as it appears on screen, whatever its rotation. */
export function flipStamp(ctx: EditorContext): void {
  editPlacement(ctx, (p) => ({ ...p, rotationDeg: normalizeDeg(-p.rotationDeg), mirrored: !p.mirrored }));
}

export function setStampRotation(ctx: EditorContext, rotationDeg: number): StampStagingResult {
  if (!Number.isFinite(rotationDeg)) {
    return fail(ctx, new Error("Stamp rotation must be a number"));
  }
  editPlacement(ctx, (p) => ({ ...p, rotationDeg: normalizeDeg(rotationDeg) }));
  return { ok: true };
}

/** Set the scale, clamped to the supported range. */
export function setStampScale(ctx: EditorContext, scale: number): StampStagingResult {
  if (!Number.isFinite(scale)) {
    return fail(ctx, new Error("Stamp scale must be a number"));
  }
  editPlacement(ctx, (p) => ({ ...p, scale: clamp(scale, MIN_STAMP_SCALE, MAX_STAMP_SCALE) }));
  return { ok: true };
}

/** Weld the ghost into the document as one undo step; an invalid placement stays staged with a warning. */
export function applyStampStaging(ctx: EditorContext): StampStagingResult {
  try {
    const draft = ctx.transient.getState().stampDraft;
    if (draft === null) {
      throw new Error("No stamp is being staged");
    }
    const doc = ctx.doc.getState();
    if (doc.inTransaction) {
      doc.cancelTransaction();
    }
    const weld = weldDraft(draft, ctx.doc.getState().project);
    if (!weld.ok) {
      throw new Error(weld.error);
    }
    doc.setProject(withProjectSeams(weld.project, weld.seams));
    ctx.ui.getState().setPinnedStrandId(null);
    ctx.ui.getState().clearWarning();
    ctx.transient.getState().resetTransientInteractions();
    return { ok: true };
  } catch (err) {
    return fail(ctx, err);
  }
}

/** Leave staging without touching the document. */
export function cancelStampStaging(ctx: EditorContext): void {
  ctx.transient.getState().setStampDraft(null);
  ctx.ui.getState().clearWarning();
}

/** Pointer handling while staging; the controller routes every tool here while a stamp draft exists. */
export function stampPointerDown(
  ctx: EditorContext,
  screenPt: Vec2,
  worldPt: Vec2,
  pickRadiusPx = STAMP_HANDLE_PICK_RADIUS_PX,
): void {
  const transient = ctx.transient.getState();
  const draft = transient.stampDraft;
  if (draft === null) {
    return;
  }
  const kind = hitTestStamp(draft, transient.camera, screenPt, pickRadiusPx);
  transient.setStampDraft({
    ...draft,
    drag: kind === null ? null : { kind, startPointer: worldPt, start: draft.placement },
  });
  if (kind !== null) {
    ctx.ui.getState().clearWarning();
  }
}

function movedPlacement(ctx: EditorContext, source: ProjectData, start: StampPlacement, delta: Vec2): StampPlacement {
  const ui = ctx.ui.getState();
  const moved: StampPlacement = {
    ...start,
    position: { x: start.position.x + delta.x, y: start.position.y + delta.y },
  };
  const outline = getOutline(source);
  if (ui.vertexSnapEnabled) {
    const reach = ui.vertexSnapRadiusPx / ctx.transient.getState().camera.zoom;
    const snapped = findStampSnap(getOutline(ctx.doc.getState().project), outline, moved, reach);
    if (snapped !== null) {
      return { ...snapped, rotationDeg: normalizeDeg(snapped.rotationDeg) };
    }
  }
  // Snap a corner, not the centre: that puts the stamp's vertices on the grid.
  const half = halfSize(outline);
  const corner = placementTransform(outline.center, moved)({ x: outline.center.x - half.x, y: outline.center.y - half.y });
  const onGrid = snapToGrid(corner, ui);
  return {
    ...moved,
    position: {
      x: normalizeZero(moved.position.x + onGrid.x - corner.x),
      y: normalizeZero(moved.position.y + onGrid.y - corner.y),
    },
  };
}

export function stampPointerMove(ctx: EditorContext, worldPt: Vec2, snapAngle: boolean): void {
  const transient = ctx.transient.getState();
  const draft = transient.stampDraft;
  if (draft === null || draft.drag === null) {
    return;
  }
  const { kind, startPointer, start } = draft.drag;
  const center = start.position;
  let placement: StampPlacement;
  if (kind === "move") {
    placement = movedPlacement(ctx, draft.source, start, { x: worldPt.x - startPointer.x, y: worldPt.y - startPointer.y });
  } else if (kind === "rotate") {
    const angle = (p: Vec2): number => (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
    const turned = start.rotationDeg + angle(worldPt) - angle(startPointer);
    const deg = snapAngle ? Math.round(turned / ROTATION_STEP_DEG) * ROTATION_STEP_DEG : turned;
    placement = { ...start, rotationDeg: normalizeDeg(deg) };
  } else {
    const scale = (start.scale * dist(worldPt, center)) / dist(startPointer, center);
    placement = { ...start, scale: clamp(scale, MIN_STAMP_SCALE, MAX_STAMP_SCALE) };
  }
  transient.setStampDraft({ ...draft, placement });
}

export function stampPointerUp(ctx: EditorContext): void {
  const transient = ctx.transient.getState();
  const draft = transient.stampDraft;
  if (draft !== null && draft.drag !== null) {
    transient.setStampDraft({ ...draft, drag: null });
  }
}
