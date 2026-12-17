import { dist, pointInPolygon, projectDataToMesh } from "../../core/index.ts";
import type { CrossingChirality, Edge, EdgeState, HalfEdgeMesh, ProjectData, Vec2, Vertex } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { findPassAt, getPassSpots, hitTestStrand } from "../pipeline.ts";
import {
  withMesh,
  withProjectCornerOverride,
  withProjectEdgeChirality,
  withProjectEdgeCut,
  withProjectEdgeState,
  withProjectPassWidth,
  withProjectVertexCornerOverride,
} from "../projectEdits.ts";
import { isDirectInput, isHistoryLocked, isStaging, isZoneStaged, normalizeZero } from "../transientStore.ts";
import type { BrushKind, BrushStrokeState, CameraState, DrawDraftPoint, HoverState, PointerKind } from "../transientStore.ts";
import { getPaintTarget } from "../uiStore.ts";
import type { BreaklineMode, UiStoreState } from "../uiStore.ts";
import { screenToWorld, worldToScreen } from "./coords.ts";
import {
  applyCoonsStaging,
  cancelCoonsStaging,
  COONS_HANDLE_PICK_RADIUS_PX,
  coonsPointerDown,
  coonsPointerMove,
  coonsPointerUp,
} from "./coonsStaging.ts";
import { applyExtrudeDraft, computeExtrudeDraft, findBoundaryEdgeAt } from "./extrude.ts";
import {
  beginSketchErase,
  eraseSketchAt,
  SKETCH_ERASE_RADIUS_PX,
  sketchPointerDown,
  sketchPointerMove,
  sketchPointerUp,
} from "./sketchTool.ts";
import { findVerticesInRect, withTranslatedVertices } from "./groupMove.ts";
import { deleteSelection } from "./selection.ts";
import { resolveSnap, snapToGrid } from "./snap.ts";
import type { SnapUiSettings } from "./snap.ts";
import {
  applyStampStaging,
  cancelStampStaging,
  flipStamp,
  rotateStampQuarter,
  STAMP_HANDLE_PICK_RADIUS_PX,
  stampPointerDown,
  stampPointerMove,
  stampPointerUp,
} from "./stampStaging.ts";
import {
  dragSymmetryAngle,
  dragSymmetryOrigin,
  hitTestSymmetryGizmo,
  SYMMETRY_GIZMO_PICK_RADIUS_PX,
} from "./symmetryGizmo.ts";
import { pickLinkEdge } from "./strandLinks.ts";
import { IMAGE_GRIP_PICK_RADIUS_PX, ImageTransformTool } from "./imageTransform.ts";
import {
  applyZoneStaging,
  cancelZoneStaging,
  clearZoneHover,
  toggleZoneMerging,
  undoZoneEdit,
  zoneClick,
  zonePointerMove,
} from "./zoneStaging.ts";
import {
  cancelZoneCornerDrag,
  clearZoneCursor,
  confirmZoneDrawing,
  endZoneCornerDrag,
  escapeZoneDrawing,
  moveZoneCorner,
  settleZoneOutline,
  startZoneCornerDrag,
  undoZoneCorner,
  zoneDrawClick,
  zoneDrawMove,
} from "./zoneDrawing.ts";
import { TURN_HANDLE_PICK_RADIUS_PX, TurnAdjustTool } from "./turnAdjust.ts";
import type { TurnPointerOptions } from "./turnAdjust.ts";
import {
  addSymmetricFaces,
  EXACT_WELD_TOLERANCE,
  computeSymmetricVertexMoves,
  findSymmetricCrossEdges,
  findSymmetricEdges,
  findSymmetricFaces,
  findSymmetricPasses,
  findSymmetricVertices,
  snapToSymmetryElements,
} from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";
import { validateCandidateFace } from "./validateFace.ts";
import { faceDiagonalIds, findCoincidentMerges, findVertexMerges, withMergedVertices } from "./vertexMerge.ts";

const VERTEX_PICK_RADIUS_PX = 12;
const EDGE_PICK_RADIUS_PX = 12;
const STRAND_PICK_RADIUS_PX = 10;
/** How much nearer one strand must be than the other at a crossing for a Width drag to paint it. */
const PASS_LEAD_PX = 4;
export const CLICK_DRAG_THRESHOLD_PX = 4;
const TOUCH_PICK_RADIUS_SCALE = 2;

/** World-unit tolerance for symmetry welding and partner matching: the vertex snap radius at the current zoom. */
export function getSymmetryTolerance(
  ui: Pick<UiStoreState, "vertexSnapRadiusPx">,
  camera: CameraState,
): number {
  return ui.vertexSnapRadiusPx / camera.zoom;
}

/** Weld distance for new faces: the symmetry tolerance with vertex snap on, coincident points only with it off. */
export function getWeldTolerance(
  ui: Pick<UiStoreState, "vertexSnapEnabled" | "vertexSnapRadiusPx">,
  camera: CameraState,
): number {
  return ui.vertexSnapEnabled ? getSymmetryTolerance(ui, camera) : EXACT_WELD_TOLERANCE;
}

export interface PointerModifiers {
  readonly shiftKey?: boolean;
  readonly pointerType?: PointerKind;
}

interface ToolPointerHandler {
  readonly down?: (screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers) => void;
  readonly move: (screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers) => void;
  readonly up?: (screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers) => void;
}

/** Widened for fingers only: a pen tip is as precise as a cursor. */
function pickRadiusPx(basePx: number, modifiers: PointerModifiers): number {
  return modifiers.pointerType === "touch" ? basePx * TOUCH_PICK_RADIUS_SCALE : basePx;
}

/** Snap settings whose vertex radius is widened for a finger, to match the larger snap ring drawn for it. */
function snapSettingsFor(ui: UiStoreState, modifiers: PointerModifiers): SnapUiSettings {
  return {
    vertexSnapEnabled: ui.vertexSnapEnabled,
    vertexSnapRadiusPx: pickRadiusPx(ui.vertexSnapRadiusPx, modifiers),
    gridSnapEnabled: ui.gridSnapEnabled,
    gridSpacing: ui.gridSpacing,
  };
}

/** A press on empty space with Select: a strand click until it moves, then a selection rectangle. */
interface PendingStrandClick {
  readonly startScreen: Vec2;
  readonly startWorld: Vec2;
  /** Shift was held, so the rectangle adds to the selection. */
  readonly additive: boolean;
  moved: boolean;
}

interface GroupDrag {
  readonly base: ProjectData;
  readonly ids: ReadonlySet<string>;
  readonly grabbedStart: Vec2;
  readonly pointerStart: Vec2;
}

function findNearestVertexInScreenPx(
  mesh: HalfEdgeMesh,
  screenPt: Vec2,
  camera: CameraState,
  maxRadiusPx: number,
  eligible: (vertexId: string) => boolean = () => true,
): Vertex | null {
  let best: Vertex | null = null;
  let bestDist = maxRadiusPx;
  for (const v of mesh.getVertices()) {
    if (!eligible(v.id)) {
      continue;
    }
    const d = dist(worldToScreen(v, camera), screenPt);
    if (d <= bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

/** Positions in `moves` applied to `project`; the same ref when nothing changes. */
function withUpdatedVertexPositions(project: ProjectData, moves: ReadonlyMap<string, Vec2>): ProjectData {
  let changed = false;
  const vertices = project.vertices.map((v) => {
    const pos = moves.get(v.id);
    if (pos === undefined) {
      return v;
    }
    const x = normalizeZero(pos.x);
    const y = normalizeZero(pos.y);
    if (x === v.x && y === v.y) {
      return v;
    }
    changed = true;
    return { id: v.id, x, y };
  });
  return changed ? { ...project, vertices } : project;
}

/**
 * Move several vertices; each pass retries the moves that failed, since a partner may only
 * become valid once another has moved. Returns the moves that never succeeded with the last error.
 */
function applyVertexMoves(
  mesh: HalfEdgeMesh,
  moves: ReadonlyMap<string, Vec2>,
): { readonly failedIds: ReadonlySet<string>; readonly lastError: unknown } {
  let pending = [...moves];
  let lastError: unknown = null;
  while (pending.length > 0) {
    const failed: typeof pending = [];
    for (const [id, pos] of pending) {
      try {
        mesh.moveVertex(id, pos);
      } catch (err) {
        failed.push([id, pos]);
        lastError = err;
      }
    }
    if (failed.length === pending.length) {
      break;
    }
    pending = failed;
  }
  return { failedIds: new Set(pending.map(([id]) => id)), lastError };
}

/** `base` with `moves` applied and `merges` merged, or `null` when the result is invalid. */
function tryMerge(
  base: ProjectData,
  moves: ReadonlyMap<string, Vec2>,
  merges: ReadonlyMap<string, string>,
): ProjectData | null {
  try {
    return withMergedVertices(withUpdatedVertexPositions(base, moves), merges);
  } catch {
    return null;
  }
}

function formatSkippedPartners(count: number): string {
  return count === 1
    ? "1 symmetric partner could not move"
    : `${count} symmetric partners could not move`;
}

function findEdgeAtMatching(
  mesh: HalfEdgeMesh,
  worldPt: Vec2,
  maxWorldDist: number,
  predicate: (edgeId: string) => boolean,
): Edge | null {
  const hit = mesh.findNearestEdge(worldPt, maxWorldDist);
  if (hit === null || !predicate(hit.edge.id)) {
    return null;
  }
  return hit.edge;
}

function resolveBreaklineTargetState(mode: BreaklineMode, currentState: EdgeState): EdgeState {
  const paintsState = mode === "wall" || mode === "cross" || mode === "straight";
  if (!paintsState) {
    return currentState === "cross" ? "wall" : "cross";
  }
  return mode;
}

function withUpdatedEdgeState(
  project: ProjectData,
  mesh: HalfEdgeMesh,
  edgeId: string,
  nextState: EdgeState,
): ProjectData {
  const [v0, v1] = mesh.getEdgeEndpoints(edgeId);
  return withProjectEdgeState(project, [v0.id, v1.id], nextState);
}

function findFaceAtPoint(mesh: HalfEdgeMesh, worldPt: Vec2): string | null {
  for (const face of mesh.getFaces()) {
    const pts = mesh.getFaceVertices(face.id);
    if (pointInPolygon(worldPt, pts)) {
      return face.id;
    }
  }
  return null;
}

function deleteFacesFromProject(project: ProjectData, faceIds: readonly string[]): ProjectData {
  const mesh = projectDataToMesh(project);
  for (const faceId of faceIds) {
    if (mesh.getFace(faceId) !== undefined) {
      mesh.deleteFace(faceId);
    }
  }
  return withMesh(project, mesh);
}

function allocateUniqueId(prefix: string, used: Set<string>, start = 0): string {
  let counter = start;
  let id = `${prefix}${counter}`;
  while (used.has(id)) {
    counter += 1;
    id = `${prefix}${counter}`;
  }
  used.add(id);
  return id;
}

function commitDrawFace(ctx: EditorContext, candidatePoints: readonly DrawDraftPoint[]): boolean {
  const doc = ctx.doc.getState();
  const ui = ctx.ui.getState();
  const transient = ctx.transient.getState();
  const derived = doc.getDerived();

  const validation = validateCandidateFace(derived.mesh, candidatePoints);
  if (!validation.valid) {
    transient.setDrawDraft({
      ...transient.drawDraft,
      previewValid: false,
      previewError: validation.reason,
    });
    ui.setWarningMessage(validation.reason);
    return false;
  }

  const project = doc.project;
  const mesh = projectDataToMesh(project);

  if (ui.symmetry.mode !== "off") {
    const tolerance = getSymmetryTolerance(ui, transient.camera);
    const res = addSymmetricFaces(
      mesh,
      candidatePoints.map((pt) => pt.position),
      ui.symmetry,
      tolerance,
      getWeldTolerance(ui, transient.camera),
    );
    if (!res.ok) {
      transient.setDrawDraft({ ...transient.drawDraft, previewValid: false, previewError: res.error });
      ui.setWarningMessage(`Symmetric copy is invalid: ${res.error}`);
      return false;
    }
    doc.setProject(withMesh(project, mesh));
    transient.resetDrawDraft();
    ui.clearWarning();
    return true;
  }

  const usedVertexIds = new Set(project.vertices.map((v) => v.id));
  const usedFaceIds = new Set(project.faces.map((f) => f.id));

  const faceVertexIds: string[] = [];
  for (const pt of candidatePoints) {
    if (pt.snappedVertexId !== null) {
      faceVertexIds.push(pt.snappedVertexId);
    } else {
      const vid = allocateUniqueId("v", usedVertexIds, usedVertexIds.size);
      mesh.addVertex(pt.position, 0, vid);
      faceVertexIds.push(vid);
    }
  }

  const faceId = allocateUniqueId("f", usedFaceIds, usedFaceIds.size);
  mesh.addFace(faceVertexIds, faceId);

  const nextProject = withMesh(project, mesh);
  doc.setProject(nextProject);
  transient.resetDrawDraft();
  ui.clearWarning();
  return true;
}

/** Stateful deterministic controller routing pointer and keyboard input across editor tools. */
export class EditorToolController {
  private readonly ctx: EditorContext;
  private dragMesh: HalfEdgeMesh | null = null;
  /** The mesh at drag start: symmetric partners are matched against these positions. */
  private dragStartMesh: HalfEdgeMesh | null = null;
  private dragSkippedPartners = 0;
  /** The live project without a merge preview: unsnapping from a merge resumes from it. */
  private dragBaseProject: ProjectData | null = null;
  private pendingStrandClick: PendingStrandClick | null = null;
  private groupDrag: GroupDrag | null = null;
  private linkPressed = false;
  /** Where a press started while zones are edited; null once it has become a drag. */
  private zonePress: Vec2 | null = null;
  private readonly turnAdjust: TurnAdjustTool;
  private readonly imageTransform: ImageTransformTool;

  /** `now` gives the time in milliseconds: two presses on a turn's handle close in time reset it. */
  constructor(ctx: EditorContext, now: () => number = () => performance.now()) {
    this.ctx = ctx;
    this.turnAdjust = new TurnAdjustTool(ctx, now);
    this.imageTransform = new ImageTransformTool(ctx);
  }

  onPointerDown(screenPt: Vec2, modifiers: PointerModifiers = {}): void {
    const transient = this.ctx.transient.getState();
    const ui = this.ctx.ui.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);

    if (ui.activeTool === "pan" || transient.spacePanning) {
      return;
    }
    if (!isStaging(transient) && ui.activeTool !== "select" && transient.hoveredStrandId !== null) {
      transient.setHover({ hoveredStrandId: null });
    }
    this.activeHandler().down?.(screenPt, worldPt, modifiers);
  }

  onPointerMove(screenPt: Vec2, modifiers: PointerModifiers = {}): void {
    const transient = this.ctx.transient.getState();
    const ui = this.ctx.ui.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);

    if (ui.activeTool === "pan" || transient.spacePanning) {
      transient.clearHover();
      return;
    }
    this.activeHandler().move(screenPt, worldPt, modifiers);
  }

  onPointerUp(screenPt: Vec2, modifiers: PointerModifiers = {}): void {
    const transient = this.ctx.transient.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);
    this.activeHandler().up?.(screenPt, worldPt, modifiers);
    if (isDirectInput(modifiers.pointerType)) {
      this.clearToolHover();
    }
  }

  /**
   * A system cancel: a finger or pen in draw, and any pointer drawing a zone, drops only the corner it was placing, and
   * in Link mode only the press; anything else cancels the tool.
   */
  onPointerCancel(modifiers: PointerModifiers = {}): void {
    const ui = this.ctx.ui.getState();
    const isDirect = !isStaging(this.ctx.transient.getState()) && isDirectInput(modifiers.pointerType);
    this.linkPressed = false;
    if (ui.activeTool === "zone" || isZoneStaged(this.ctx.transient.getState())) {
      cancelZoneCornerDrag(this.ctx);
      clearZoneCursor(this.ctx);
    } else if (isDirect && ui.activeTool === "draw") {
      this.clearDrawPreview();
    } else if (isDirect && getPaintTarget(ui) === "link") {
      this.clearToolHover();
    } else {
      this.cancelActiveTool();
    }
  }

  /** Pointer handlers of the active tool; anything staged takes every pointer event. */
  private activeHandler(): ToolPointerHandler {
    if (this.ctx.transient.getState().stampDraft !== null) {
      return {
        down: (screenPt, worldPt, modifiers) =>
          stampPointerDown(this.ctx, screenPt, worldPt, pickRadiusPx(STAMP_HANDLE_PICK_RADIUS_PX, modifiers)),
        move: (_screenPt, worldPt, modifiers) => stampPointerMove(this.ctx, worldPt, modifiers.shiftKey === true),
        up: () => stampPointerUp(this.ctx),
      };
    }
    if (this.ctx.transient.getState().coonsDraft !== null) {
      return {
        down: (screenPt, _worldPt, modifiers) =>
          coonsPointerDown(this.ctx, screenPt, pickRadiusPx(COONS_HANDLE_PICK_RADIUS_PX, modifiers)),
        move: (_screenPt, worldPt) => coonsPointerMove(this.ctx, worldPt),
        up: () => coonsPointerUp(this.ctx),
      };
    }
    if (this.ctx.transient.getState().zoneDraft !== null) {
      return {
        down: (screenPt, worldPt) => {
          this.zonePress = screenPt;
          zonePointerMove(this.ctx, worldPt);
        },
        move: (screenPt, worldPt) => {
          if (this.zonePress !== null && dist(this.zonePress, screenPt) > CLICK_DRAG_THRESHOLD_PX) {
            this.zonePress = null;
          }
          zonePointerMove(this.ctx, worldPt);
        },
        up: (_screenPt, worldPt, modifiers) => {
          if (this.zonePress !== null) {
            this.zonePress = null;
            zoneClick(this.ctx, worldPt);
          }
          if (isDirectInput(modifiers.pointerType)) {
            clearZoneHover(this.ctx);
          }
        },
      };
    }
    if (isZoneStaged(this.ctx.transient.getState())) {
      return this.ctx.ui.getState().activeTool === "select" ? this.zoneCornerHandler() : this.zoneDrawHandler();
    }
    if (this.imageTransform.activeImage() !== null) {
      return {
        down: (_screenPt, worldPt, modifiers) =>
          this.imageTransform.down(worldPt, pickRadiusPx(IMAGE_GRIP_PICK_RADIUS_PX, modifiers)),
        move: (_screenPt, worldPt, modifiers) => this.imageTransform.move(worldPt, modifiers.shiftKey === true),
        up: () => this.imageTransform.up(),
      };
    }
    const tool = this.ctx.ui.getState().activeTool;
    switch (tool) {
      case "select":
        return {
          down: (screenPt, worldPt, modifiers) => this.handleSelectDown(screenPt, worldPt, modifiers),
          move: (screenPt, worldPt, modifiers) => this.handleSelectMove(screenPt, worldPt, modifiers),
          up: (screenPt, worldPt, modifiers) => this.handleSelectUp(screenPt, worldPt, modifiers),
        };
      case "draw":
        return {
          down: (screenPt, worldPt, modifiers) =>
            isDirectInput(modifiers.pointerType)
              ? this.handleDrawMove(screenPt, worldPt, modifiers)
              : this.handleDrawDown(screenPt, worldPt, modifiers),
          move: (screenPt, worldPt, modifiers) => {
            this.clearToolHover();
            this.handleDrawMove(screenPt, worldPt, modifiers);
          },
          up: (screenPt, worldPt, modifiers) => {
            if (isDirectInput(modifiers.pointerType)) {
              this.handleDrawDown(screenPt, worldPt, modifiers);
              this.clearDrawPreview();
            }
          },
        };
      case "zone":
        return this.zoneDrawHandler();
      case "sketch": {
        if (this.ctx.ui.getState().sketchMode === "erase") {
          const reach = (modifiers: PointerModifiers): number =>
            pickRadiusPx(SKETCH_ERASE_RADIUS_PX, modifiers) / this.ctx.transient.getState().camera.zoom;
          return {
            down: (_screenPt, worldPt, modifiers) => beginSketchErase(this.ctx, worldPt, reach(modifiers)),
            move: (_screenPt, worldPt, modifiers) => {
              this.clearToolHover();
              eraseSketchAt(this.ctx, worldPt, reach(modifiers));
            },
            up: () => this.ctx.doc.getState().commitTransaction(),
          };
        }
        return {
          down: (_screenPt, worldPt) => sketchPointerDown(this.ctx, worldPt),
          move: (_screenPt, worldPt) => {
            this.clearToolHover();
            sketchPointerMove(this.ctx, worldPt);
          },
          up: (_screenPt, worldPt) => sketchPointerUp(this.ctx, worldPt),
        };
      }
      case "breakline":
      case "strand":
      case "shape":
      case "deleteFace": {
        if (tool === "shape" && this.ctx.ui.getState().shapeMode === "adjust") {
          return {
            down: (screenPt, worldPt, modifiers) => this.turnAdjust.down(screenPt, worldPt, this.turnOptions(modifiers)),
            move: (screenPt, worldPt, modifiers) => this.turnAdjust.move(screenPt, worldPt, this.turnOptions(modifiers)),
            up: () => this.turnAdjust.up(),
          };
        }
        const kind = getPaintTarget(this.ctx.ui.getState())!;
        if (kind === "link") {
          return {
            down: (_screenPt, worldPt, modifiers) => {
              this.linkPressed = true;
              this.hoverLinkEdge(worldPt, modifiers);
            },
            move: (_screenPt, worldPt, modifiers) => this.hoverLinkEdge(worldPt, modifiers),
            up: (_screenPt, worldPt, modifiers) => this.handleLinkUp(worldPt, modifiers),
          };
        }
        return {
          down: (_screenPt, worldPt, modifiers) => this.beginBrushStroke(kind, worldPt, modifiers),
          move: (_screenPt, worldPt, modifiers) => this.moveBrushStroke(kind, worldPt, modifiers),
          up: () => this.commitBrushStroke(kind),
        };
      }
      case "extrude":
        return {
          down: (_screenPt, worldPt, modifiers) => this.handleExtrudeDown(worldPt, modifiers),
          move: (_screenPt, worldPt, modifiers) => this.handleExtrudeMove(worldPt, modifiers),
          up: () => this.handleExtrudeUp(),
        };
      case "pan":
        return { move: () => this.clearToolHover() };
    }
  }

  private zoneCornerHandler(): ToolPointerHandler {
    return {
      down: (_screenPt, worldPt, modifiers) =>
        void startZoneCornerDrag(this.ctx, worldPt, pickRadiusPx(VERTEX_PICK_RADIUS_PX, modifiers)),
      move: (_screenPt, worldPt, modifiers) => {
        this.clearToolHover();
        moveZoneCorner(this.ctx, worldPt, snapSettingsFor(this.ctx.ui.getState(), modifiers));
      },
      up: () => endZoneCornerDrag(this.ctx),
    };
  }

  /** Corners are placed on press with a mouse and on release with a finger or pen, as in draw. */
  private zoneDrawHandler(): ToolPointerHandler {
    const snap = (modifiers: PointerModifiers): SnapUiSettings => snapSettingsFor(this.ctx.ui.getState(), modifiers);
    return {
      down: (_screenPt, worldPt, modifiers) =>
        isDirectInput(modifiers.pointerType)
          ? zoneDrawMove(this.ctx, worldPt, snap(modifiers))
          : zoneDrawClick(this.ctx, worldPt, snap(modifiers)),
      move: (_screenPt, worldPt, modifiers) => {
        this.clearToolHover();
        zoneDrawMove(this.ctx, worldPt, snap(modifiers));
      },
      up: (_screenPt, worldPt, modifiers) => {
        if (isDirectInput(modifiers.pointerType)) {
          zoneDrawClick(this.ctx, worldPt, snap(modifiers));
          clearZoneCursor(this.ctx);
        }
      },
    };
  }

  private clearToolHover(): void {
    this.ctx.transient.getState().clearHover();
  }

  private turnOptions(modifiers: PointerModifiers): TurnPointerOptions {
    return {
      pickRadiusPx: pickRadiusPx(TURN_HANDLE_PICK_RADIUS_PX, modifiers),
      dragThresholdPx: pickRadiusPx(CLICK_DRAG_THRESHOLD_PX, modifiers),
      isSnapping: modifiers.shiftKey !== true,
      symmetry: this.getSymmetry(),
      symmetryTolerance: this.getSymmetryTolerance(),
    };
  }

  /**
   * Step the document history. While a face or zone is being drawn or zones are edited, undo takes back the last corner or
   * edit and redo does nothing.
   */
  onHistoryTap(direction: "undo" | "redo"): void {
    const transient = this.ctx.transient.getState();
    if (transient.zoneDraft !== null && direction === "undo") {
      undoZoneEdit(this.ctx);
    } else if (direction === "undo") {
      undoZoneCorner(this.ctx);
    }
    if (isHistoryLocked(transient)) {
      return;
    }
    const drawing =
      !isStaging(transient) && this.ctx.ui.getState().activeTool === "draw" && transient.drawDraft.points.length > 0;
    if (!drawing) {
      this.ctx.doc.getState()[direction]();
    } else if (direction === "undo") {
      this.removeLastDrawPoint();
    }
  }

  onKeyDown(key: string): void {
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();

    if (transient.coonsDraft !== null) {
      if (key === "Escape") {
        cancelCoonsStaging(this.ctx);
      } else if (key === "Enter") {
        applyCoonsStaging(this.ctx);
      }
      return;
    }

    if (transient.zoneDraft !== null) {
      switch (key) {
        case "Escape":
          cancelZoneStaging(this.ctx);
          break;
        case "Enter":
          void applyZoneStaging(this.ctx);
          break;
        case "Backspace":
          undoZoneEdit(this.ctx);
          break;
        case "m":
          toggleZoneMerging(this.ctx);
          break;
      }
      return;
    }

    if (transient.stampDraft !== null) {
      switch (key) {
        case "Escape":
          cancelStampStaging(this.ctx);
          break;
        case "Enter":
          applyStampStaging(this.ctx);
          break;
        case "r":
          rotateStampQuarter(this.ctx);
          break;
        case "f":
          flipStamp(this.ctx);
          break;
      }
      return;
    }

    if (ui.activeTool === "zone" || isZoneStaged(transient)) {
      switch (key) {
        case "Escape":
          escapeZoneDrawing(this.ctx);
          break;
        case "Enter":
          confirmZoneDrawing(this.ctx);
          break;
        case "Backspace":
          undoZoneCorner(this.ctx);
          break;
      }
      return;
    }

    if (key === "Escape") {
      if (ui.activeTool === "select") {
        if (transient.symmetryGizmoDrag !== null) {
          this.restoreSymmetryGizmo();
        } else if (transient.vertexDrag !== null) {
          this.ctx.doc.getState().cancelTransaction();
          this.dragMesh = null;
          this.dragStartMesh = null;
          this.dragBaseProject = null;
          transient.setVertexDrag(null);
          ui.clearWarning();
        } else if (this.groupDrag !== null) {
          this.ctx.doc.getState().cancelTransaction();
          this.groupDrag = null;
          ui.clearWarning();
        } else if (transient.marquee !== null) {
          transient.setMarquee(null);
        } else if (transient.selectedVertexIds.length > 0) {
          transient.setSelectedVertexIds([]);
        } else if (ui.pinnedStrandId !== null) {
          ui.setPinnedStrandId(null);
          ui.clearWarning();
        } else if (transient.widthPinch !== null) {
          transient.setWidthPinch(null);
        }
        this.pendingStrandClick = null;
        return;
      }
      this.cancelActiveTool();
      return;
    }

    if (ui.activeTool === "select" && (key === "Delete" || key === "Backspace")) {
      if (transient.selectedVertexIds.length > 0 && transient.vertexDrag === null && this.groupDrag === null) {
        deleteSelection(this.ctx);
      }
      return;
    }

    if (ui.activeTool === "draw") {
      if (key === "Backspace") {
        this.removeLastDrawPoint();
        return;
      }

      if (key === "Enter" && ui.drawMode === "polygon") {
        commitDrawFace(this.ctx, transient.drawDraft.points);
      }
    }
  }

  private removeLastDrawPoint(): void {
    const transient = this.ctx.transient.getState();
    const points = transient.drawDraft.points;
    if (points.length === 0) {
      return;
    }
    const nextPoints = points.slice(0, -1);
    this.ctx.ui.getState().clearWarning();
    const previewShown = transient.drawDraft.cursorPos !== null;
    if (previewShown && transient.pointerScreen !== null && transient.pointerWorld !== null) {
      this.updateDrawPreview(transient.pointerScreen, transient.pointerWorld, nextPoints, {
        pointerType: transient.lastPointerType,
      });
    } else {
      transient.setDrawDraft({
        ...transient.drawDraft,
        points: nextPoints,
        previewValid: false,
        previewError: null,
      });
    }
  }

  cancelActiveTool(): void {
    this.restoreSymmetryGizmo();
    if (this.ctx.doc.getState().inTransaction) {
      this.ctx.doc.getState().cancelTransaction();
    }
    this.dragMesh = null;
    this.dragStartMesh = null;
    this.dragBaseProject = null;
    this.pendingStrandClick = null;
    this.turnAdjust.cancel();
    this.imageTransform.cancel();
    this.groupDrag = null;
    const transient = this.ctx.transient.getState();
    this.zonePress = null;
    settleZoneOutline(this.ctx);
    const { coonsDraft, stampDraft, zoneDraft, zoneOutline } = this.ctx.transient.getState();
    transient.resetTransientInteractions();
    // Only Escape, Cancel or Apply end staging.
    if (coonsDraft !== null) {
      transient.setCoonsDraft({ ...coonsDraft, activeHandle: null });
    }
    if (stampDraft !== null) {
      transient.setStampDraft({ ...stampDraft, placement: stampDraft.drag?.start ?? stampDraft.placement, drag: null });
    }
    if (zoneDraft !== null) {
      transient.setZoneDraft(zoneDraft);
      clearZoneHover(this.ctx);
    }
    if (zoneOutline !== null) {
      transient.setZoneOutline(zoneOutline);
    }
    this.ctx.ui.getState().clearWarning();
  }

  /** End a gizmo drag, putting origin and angle back where it started. */
  private restoreSymmetryGizmo(): void {
    const transient = this.ctx.transient.getState();
    const drag = transient.symmetryGizmoDrag;
    if (drag === null) {
      return;
    }
    this.ctx.ui.getState().setSymmetry({ origin: drag.startOrigin, angleDeg: drag.startAngleDeg });
    transient.setSymmetryGizmoDrag(null);
  }

  private isClosingPolygonAtStart(
    screenPt: Vec2,
    points: readonly DrawDraftPoint[],
    modifiers: PointerModifiers,
  ): boolean {
    const ui = this.ctx.ui.getState();
    const camera = this.ctx.transient.getState().camera;
    if (ui.drawMode !== "polygon" || points.length < 3) {
      return false;
    }
    const firstPt = points[0]!;
    return dist(worldToScreen(firstPt.position, camera), screenPt) <= pickRadiusPx(ui.vertexSnapRadiusPx, modifiers);
  }

  private updateDrawPreview(
    screenPt: Vec2,
    worldPt: Vec2,
    points: readonly DrawDraftPoint[],
    modifiers: PointerModifiers,
  ): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const snap = resolveSnap(worldPt, derived.mesh, transient.camera, snapSettingsFor(ui, modifiers));
    const closingOnStart = this.isClosingPolygonAtStart(screenPt, points, modifiers);

    const previewPoints = closingOnStart
      ? points
      : [...points, { position: snap.position, snappedVertexId: snap.snappedVertexId }];

    let previewValid = false;
    let previewError: string | null = null;
    if (previewPoints.length >= 3) {
      const res = validateCandidateFace(derived.mesh, previewPoints);
      previewValid = res.valid;
      previewError = res.valid ? null : res.reason;
    }

    transient.setDrawDraft({
      points,
      cursorPos: closingOnStart ? points[0]!.position : snap.position,
      snapTargetVertexId: closingOnStart ? points[0]!.snappedVertexId : snap.snappedVertexId,
      snappedToGrid: closingOnStart ? false : snap.snappedToGrid,
      previewValid,
      previewError,
    });
  }

  private handleDrawDown(screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const currentPoints = transient.drawDraft.points;

    if (this.isClosingPolygonAtStart(screenPt, currentPoints, modifiers)) {
      commitDrawFace(this.ctx, currentPoints);
      return;
    }

    const snap = resolveSnap(worldPt, derived.mesh, transient.camera, snapSettingsFor(ui, modifiers));
    const nextPoint: DrawDraftPoint = {
      position: snap.position,
      snappedVertexId: snap.snappedVertexId,
    };

    if (ui.drawMode === "quad" && currentPoints.length === 3) {
      commitDrawFace(this.ctx, [...currentPoints, nextPoint]);
      return;
    }

    const nextPoints = [...currentPoints, nextPoint];
    ui.clearWarning();
    this.updateDrawPreview(screenPt, worldPt, nextPoints, modifiers);
  }

  /** Drop the rubber band and snap marker, keeping placed corners; fingers and pens have no hover to drive it. */
  private clearDrawPreview(): void {
    const transient = this.ctx.transient.getState();
    transient.setDrawDraft({
      ...transient.drawDraft,
      cursorPos: null,
      snapTargetVertexId: null,
      snappedToGrid: false,
      previewValid: false,
      previewError: null,
    });
  }

  private handleDrawMove(screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const points = this.ctx.transient.getState().drawDraft.points;
    this.updateDrawPreview(screenPt, worldPt, points, modifiers);
  }

  private pickStrandAt(worldPt: Vec2, modifiers: PointerModifiers): string | null {
    const radiusWorld = pickRadiusPx(STRAND_PICK_RADIUS_PX, modifiers) / this.ctx.transient.getState().camera.zoom;
    return hitTestStrand(this.ctx.doc.getState().getDerived().strandPolylines, worldPt, radiusWorld);
  }

  private handleSelectDown(screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const symmetry = this.getSymmetry();
    const gizmoKind = hitTestSymmetryGizmo(
      symmetry,
      transient.camera,
      screenPt,
      pickRadiusPx(SYMMETRY_GIZMO_PICK_RADIUS_PX, modifiers),
    );
    if (gizmoKind !== null) {
      this.pendingStrandClick = null;
      transient.setSymmetryGizmoDrag({
        kind: gizmoKind,
        startPointer: worldPt,
        startOrigin: symmetry.origin,
        startAngleDeg: symmetry.angleDeg,
      });
      return;
    }

    const hitVertex = findNearestVertexInScreenPx(
      derived.mesh,
      screenPt,
      transient.camera,
      pickRadiusPx(VERTEX_PICK_RADIUS_PX, modifiers),
    );

    const cornerReachPx =
      hitVertex === null
        ? pickRadiusPx(VERTEX_PICK_RADIUS_PX, modifiers)
        : dist(worldToScreen(hitVertex, transient.camera), screenPt);
    if (modifiers.shiftKey !== true && startZoneCornerDrag(this.ctx, worldPt, cornerReachPx)) {
      this.pendingStrandClick = null;
      return;
    }

    if (hitVertex !== null) {
      this.pendingStrandClick = null;
      const selected = new Set(transient.selectedVertexIds.filter((id) => derived.mesh.getVertex(id) !== undefined));
      if (modifiers.shiftKey === true) {
        if (!selected.delete(hitVertex.id)) {
          selected.add(hitVertex.id);
        }
        transient.setSelectedVertexIds([...selected]);
        return;
      }
      if (selected.size > 1 && selected.has(hitVertex.id)) {
        doc.beginTransaction();
        this.groupDrag = {
          base: doc.project,
          ids: selected,
          grabbedStart: { x: hitVertex.x, y: hitVertex.y },
          pointerStart: worldPt,
        };
        ui.clearWarning();
        return;
      }
      transient.setSelectedVertexIds([]);
      doc.beginTransaction();
      this.dragMesh = projectDataToMesh(doc.project);
      this.dragStartMesh = projectDataToMesh(doc.project);
      this.dragBaseProject = doc.project;
      this.dragSkippedPartners = 0;
      transient.setVertexDrag({
        vertexId: hitVertex.id,
        originalPos: { x: hitVertex.x, y: hitVertex.y },
        lastValidPos: { x: hitVertex.x, y: hitVertex.y },
        invalidGhostPos: null,
        mergeTargetId: null,
      });
      transient.setHover({
        hoveredVertexId: hitVertex.id,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
      });
      ui.clearWarning();
      return;
    }

    this.pendingStrandClick = {
      startScreen: { x: screenPt.x, y: screenPt.y },
      startWorld: worldPt,
      additive: modifiers.shiftKey === true,
      moved: false,
    };
    if (isDirectInput(modifiers.pointerType)) {
      transient.setHover({
        hoveredVertexId: null,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: this.pickStrandAt(worldPt, modifiers),
      });
    }
  }

  private handleSelectMove(screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const drag = transient.vertexDrag;

    const gizmoDrag = transient.symmetryGizmoDrag;
    if (gizmoDrag !== null) {
      if (gizmoDrag.kind === "origin") {
        ui.setSymmetry({ origin: dragSymmetryOrigin(gizmoDrag, worldPt, ui) });
      } else {
        ui.setSymmetry({ angleDeg: dragSymmetryAngle(ui.symmetry.origin, worldPt, ui.snapAngle !== (modifiers.shiftKey === true)) });
      }
      return;
    }

    const group = this.groupDrag;
    if (group !== null) {
      const { grabbedStart, pointerStart } = group;
      const target = snapToGrid(
        { x: grabbedStart.x + worldPt.x - pointerStart.x, y: grabbedStart.y + worldPt.y - pointerStart.y },
        ui,
      );
      try {
        const delta = { x: target.x - grabbedStart.x, y: target.y - grabbedStart.y };
        doc.updateProjectLive(withTranslatedVertices(group.base, group.ids, delta));
        ui.clearWarning();
      } catch (err) {
        ui.setWarningMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (drag !== null) {
      const base = this.dragBaseProject ?? doc.project;
      this.dragBaseProject = base;
      const candidateMesh = this.dragMesh ?? projectDataToMesh(base);
      this.dragMesh = candidateMesh;
      const startMesh = this.dragStartMesh ?? projectDataToMesh(base);
      this.dragStartMesh = startMesh;
      const symmetry = this.getSymmetry();
      const tolerance = this.getSymmetryTolerance();

      // Partners merge only where they meet; a face's other corners would fold it. Edge neighbours collapse the edge.
      const excludeVertexIds = faceDiagonalIds(startMesh, drag.vertexId);
      for (const id of findSymmetricVertices(startMesh, drag.vertexId, symmetry, tolerance)) {
        excludeVertexIds.add(id);
      }
      const snap = resolveSnap(worldPt, startMesh, transient.camera, ui, { excludeVertexIds });
      const moves = computeSymmetricVertexMoves(startMesh, drag.vertexId, snap.position, symmetry, tolerance);
      const candidatePos = moves.get(drag.vertexId)!;

      if (snap.snappedVertexId !== null) {
        const merges = findVertexMerges(startMesh, drag.vertexId, snap.snappedVertexId, moves, tolerance);
        const merged = merges === null ? null : tryMerge(base, moves, merges);
        if (merged !== null) {
          this.dragSkippedPartners = 0;
          transient.setVertexDrag({
            ...drag,
            lastValidPos: candidatePos,
            invalidGhostPos: null,
            mergeTargetId: snap.snappedVertexId,
          });
          ui.clearWarning();
          doc.updateProjectLive(merged);
          return;
        }
      } else if (ui.vertexSnapEnabled && symmetry.mode !== "off") {
        // Mirrored or rotated partners meet on an axis or the center: snap there and merge them.
        const meetPos = snapToSymmetryElements(symmetry, snap.position, tolerance);
        if (meetPos !== snap.position) {
          const meetMoves = computeSymmetricVertexMoves(startMesh, drag.vertexId, meetPos, symmetry, tolerance);
          const merges = findCoincidentMerges(meetMoves, drag.vertexId);
          const merged = merges.size === 0 ? null : tryMerge(base, meetMoves, merges);
          if (merged !== null) {
            this.dragSkippedPartners = 0;
            transient.setVertexDrag({
              ...drag,
              lastValidPos: meetMoves.get(drag.vertexId)!,
              invalidGhostPos: null,
              mergeTargetId: null,
            });
            ui.clearWarning();
            doc.updateProjectLive(merged);
            return;
          }
        }
      }

      const { failedIds, lastError } = applyVertexMoves(candidateMesh, moves);
      if (failedIds.has(drag.vertexId)) {
        this.dragMesh = projectDataToMesh(base);
        transient.setVertexDrag({
          ...drag,
          invalidGhostPos: candidatePos,
          mergeTargetId: null,
        });
        doc.updateProjectLive(base);
        ui.setWarningMessage(lastError instanceof Error ? lastError.message : String(lastError));
        return;
      }
      const appliedMoves = new Map([...moves].filter(([id]) => !failedIds.has(id)));
      this.dragSkippedPartners = failedIds.size;
      transient.setVertexDrag({
        ...drag,
        lastValidPos: candidatePos,
        invalidGhostPos: null,
        mergeTargetId: null,
      });
      if (failedIds.size > 0) {
        ui.setWarningMessage(formatSkippedPartners(failedIds.size));
      } else {
        ui.clearWarning();
      }
      this.dragBaseProject = withUpdatedVertexPositions(base, appliedMoves);
      doc.updateProjectLive(this.dragBaseProject);
      return;
    }

    if (this.pendingStrandClick !== null) {
      if (dist(screenPt, this.pendingStrandClick.startScreen) > CLICK_DRAG_THRESHOLD_PX) {
        this.pendingStrandClick.moved = true;
      }
      if (this.pendingStrandClick.moved) {
        transient.setMarquee({ start: this.pendingStrandClick.startWorld, end: worldPt });
        return;
      }
    }

    const derived = doc.getDerived();
    const hitVertex = findNearestVertexInScreenPx(
      derived.mesh,
      screenPt,
      transient.camera,
      pickRadiusPx(VERTEX_PICK_RADIUS_PX, modifiers),
    );
    if (hitVertex !== null) {
      transient.setHover({
        hoveredVertexId: hitVertex.id,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
      });
      return;
    }

    const strandId = this.pickStrandAt(worldPt, modifiers);
    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: null,
      hoveredStrandId: strandId,
    });
  }

  private handleSelectUp(_screenPt: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const drag = transient.vertexDrag;

    if (transient.symmetryGizmoDrag !== null) {
      transient.setSymmetryGizmoDrag(null);
      return;
    }

    if (drag !== null) {
      doc.commitTransaction();
      this.dragMesh = null;
      this.dragStartMesh = null;
      this.dragBaseProject = null;
      transient.setVertexDrag(null);
      const { originalPos, lastValidPos } = drag;
      if (lastValidPos.x === originalPos.x && lastValidPos.y === originalPos.y && drag.invalidGhostPos === null) {
        transient.setSelectedVertexIds([drag.vertexId]);
      }
      if (this.dragSkippedPartners > 0) {
        ui.setWarningMessage(formatSkippedPartners(this.dragSkippedPartners));
      } else if (drag.invalidGhostPos === null) {
        ui.clearWarning();
      }
      this.dragSkippedPartners = 0;
      return;
    }

    if (this.groupDrag !== null) {
      doc.commitTransaction();
      this.groupDrag = null;
      return;
    }

    const pending = this.pendingStrandClick;
    this.pendingStrandClick = null;
    if (pending === null) {
      return;
    }
    if (transient.marquee !== null) {
      const inside = findVerticesInRect(doc.project, pending.startWorld, worldPt);
      const kept = pending.additive ? transient.selectedVertexIds : [];
      transient.setSelectedVertexIds([...new Set([...kept, ...inside])]);
      transient.setMarquee(null);
      return;
    }
    if (!pending.moved) {
      if (!pending.additive) {
        transient.setSelectedVertexIds([]);
      }
      ui.setPinnedStrandId(this.pickStrandAt(worldPt, modifiers));
      ui.clearWarning();
    }
  }

  private updateExtrudeDraft(edgeId: string, anchor: Vec2, worldPt: Vec2, modifiers: PointerModifiers): void {
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const draft = computeExtrudeDraft({
      mesh: this.ctx.doc.getState().getDerived().mesh,
      edgeId,
      anchor,
      pointer: worldPt,
      normalLocked: ui.lockToNormal !== (modifiers.shiftKey === true),
      ui,
      camera: transient.camera,
      symmetry: this.getSymmetry(),
      tolerance: this.getSymmetryTolerance(),
      weldTolerance: getWeldTolerance(ui, transient.camera),
    });
    transient.setExtrudeDraft(draft);
    if (draft.error !== null) {
      ui.setWarningMessage(draft.error);
    } else {
      ui.clearWarning();
    }
  }

  private hoverExtrudeEdge(worldPt: Vec2, modifiers: PointerModifiers): Edge | null {
    const transient = this.ctx.transient.getState();
    const mesh = this.ctx.doc.getState().getDerived().mesh;
    const edgePickPx = pickRadiusPx(EDGE_PICK_RADIUS_PX, modifiers);
    const edge = findBoundaryEdgeAt(mesh, worldPt, edgePickPx / transient.camera.zoom);
    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: edge?.id ?? null,
      hoveredFaceId: null,
      hoveredStrandId: null,
    });
    return edge;
  }

  private handleExtrudeDown(worldPt: Vec2, modifiers: PointerModifiers): void {
    const edge = this.hoverExtrudeEdge(worldPt, modifiers);
    if (edge !== null) {
      this.updateExtrudeDraft(edge.id, worldPt, worldPt, modifiers);
    }
  }

  private handleExtrudeMove(worldPt: Vec2, modifiers: PointerModifiers): void {
    const draft = this.ctx.transient.getState().extrudeDraft;
    if (draft !== null) {
      this.updateExtrudeDraft(draft.edgeId, draft.anchor, worldPt, modifiers);
      return;
    }
    this.hoverExtrudeEdge(worldPt, modifiers);
  }

  private handleExtrudeUp(): void {
    const transient = this.ctx.transient.getState();
    const draft = transient.extrudeDraft;
    if (draft === null) {
      return;
    }
    transient.setExtrudeDraft(null);
    if (!draft.valid) {
      return;
    }
    const doc = this.ctx.doc.getState();
    const project = doc.project;
    const mesh = projectDataToMesh(project);
    const res = applyExtrudeDraft(
      mesh,
      draft,
      this.getSymmetry(),
      this.getSymmetryTolerance(),
      getWeldTolerance(this.ctx.ui.getState(), this.ctx.transient.getState().camera),
    );
    if (!res.ok) {
      this.ctx.ui.getState().setWarningMessage(res.error);
      return;
    }
    doc.setProject(withMesh(project, mesh));
    this.ctx.ui.getState().clearWarning();
  }

  /** Active symmetry, suspended (`off`) while something is being staged. */
  private hoverLinkEdge(worldPt: Vec2, modifiers: PointerModifiers): string | null {
    const { mesh } = this.ctx.doc.getState().getDerived();
    const transient = this.ctx.transient.getState();
    const reach = pickRadiusPx(EDGE_PICK_RADIUS_PX, modifiers) / transient.camera.zoom;
    const edgeId = findEdgeAtMatching(mesh, worldPt, reach, (id) => mesh.isBoundaryEdge(id))?.id ?? null;
    this.clearToolHover();
    transient.setHover({ hoveredEdgeId: edgeId });
    return edgeId;
  }

  private handleLinkUp(worldPt: Vec2, modifiers: PointerModifiers): void {
    const edgeId = this.hoverLinkEdge(worldPt, modifiers);
    if (this.linkPressed && edgeId !== null) {
      pickLinkEdge(this.ctx, edgeId, this.getSymmetry(), this.getSymmetryTolerance());
    }
    this.linkPressed = false;
  }

  private getSymmetry(): SymmetryConfig {
    const symmetry = this.ctx.ui.getState().symmetry;
    if (isStaging(this.ctx.transient.getState()) && symmetry.mode !== "off") {
      return { ...symmetry, mode: "off" };
    }
    return symmetry;
  }

  private getSymmetryTolerance(): number {
    return getSymmetryTolerance(this.ctx.ui.getState(), this.ctx.transient.getState().camera);
  }

  private getBrushBehavior(kind: BrushKind, modifiers: PointerModifiers): {
    findTargetId: (mesh: HalfEdgeMesh, worldPt: Vec2, camera: CameraState) => string | null;
    toHoverPatch: (targetId: string | null) => Partial<HoverState>;
    applyTarget: (
      targetId: string,
      stroke: Pick<BrushStrokeState, "latchedEdgeState" | "latchedChirality" | "latchedCut">,
      mesh: HalfEdgeMesh,
      project: ProjectData,
      ui: UiStoreState,
    ) => {
      readonly nextProject: ProjectData;
      readonly latchedEdgeState: EdgeState | null;
      readonly latchedChirality?: CrossingChirality | null;
      readonly latchedCut?: boolean | null;
      readonly touchedIds: readonly string[];
    };
  } {
    const symmetry = this.getSymmetry();
    const tolerance = this.getSymmetryTolerance();
    const edgePickPx = pickRadiusPx(EDGE_PICK_RADIUS_PX, modifiers);
    const edgeHover = (edgeId: string | null): Partial<HoverState> => ({
      hoveredVertexId: null,
      hoveredEdgeId: edgeId,
      hoveredFaceId: null,
      hoveredStrandId: null,
    });

    if (kind === "vertexCorner") {
      const vertexPickPx = pickRadiusPx(VERTEX_PICK_RADIUS_PX, modifiers);
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findNearestVertexInScreenPx(mesh, worldToScreen(worldPt, camera), camera, vertexPickPx, (id) =>
            mesh.hasWallCornerAtVertex(id),
          )?.id ?? null,
        toHoverPatch: (vertexId) => ({
          hoveredVertexId: vertexId,
          hoveredEdgeId: null,
          hoveredFaceId: null,
          hoveredStrandId: null,
        }),
        applyTarget: (vertexId, _latched, mesh, project, ui) => {
          const style = ui.vertexCornerBrushStyle === "default" ? null : ui.vertexCornerBrushStyle;
          const vertexIds = findSymmetricVertices(mesh, vertexId, symmetry, tolerance).filter((id) =>
            mesh.hasWallCornerAtVertex(id),
          );
          let nextProject = project;
          for (const id of vertexIds) {
            nextProject = withProjectVertexCornerOverride(nextProject, id, style);
          }
          return { nextProject, latchedEdgeState: null, touchedIds: vertexIds };
        },
      };
    }

    if (kind === "edgeCorner") {
      const boundaryOnly = this.ctx.ui.getState().cornerBrushStyle === "arc";
      const paintable = (mesh: HalfEdgeMesh, id: string) =>
        mesh.getEffectiveEdgeState(id) === "wall" && !mesh.isEdgeCut(id) && (!boundaryOnly || mesh.isBoundaryEdge(id));
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findEdgeAtMatching(mesh, worldPt, edgePickPx / camera.zoom, (id) => paintable(mesh, id))?.id ?? null,
        toHoverPatch: edgeHover,
        applyTarget: (edgeId, _latched, mesh, project, ui) => {
          const style = ui.cornerBrushStyle === "default" ? null : ui.cornerBrushStyle;
          const edgeIds = findSymmetricEdges(mesh, edgeId, symmetry, tolerance).filter((id) =>
            paintable(mesh, id),
          );
          let nextProject = project;
          for (const id of edgeIds) {
            const [v0, v1] = mesh.getEdgeEndpoints(id);
            nextProject = withProjectCornerOverride(nextProject, [v0.id, v1.id], style);
          }
          return { nextProject, latchedEdgeState: null, touchedIds: edgeIds };
        },
      };
    }

    if (kind === "width") {
      const derived = this.ctx.doc.getState().getDerived();
      return {
        findTargetId: (_mesh, worldPt, camera) => {
          const isDragging = this.ctx.transient.getState().brushStroke !== null;
          const minLead = isDragging ? PASS_LEAD_PX / camera.zoom : 0;
          return findPassAt(derived, worldPt, edgePickPx / camera.zoom, minLead)?.id ?? null;
        },
        toHoverPatch: (passId) => ({ ...edgeHover(null), hoveredPassId: passId }),
        applyTarget: (passId, _latched, mesh, project, ui) => {
          const spots = getPassSpots(derived);
          const target = spots.find((spot) => spot.id === passId)!;
          const painted = modifiers.shiftKey ? spots.filter((s) => s.strandIndex === target.strandIndex) : [target];
          const nextProject = painted
            .flatMap(({ pass }) => findSymmetricPasses(mesh, pass, symmetry, tolerance))
            .reduce((current, pass) => withProjectPassWidth(current, mesh, pass, ui.widthBrushScale), project);
          return { nextProject, latchedEdgeState: null, touchedIds: [] };
        },
      };
    }

    if (kind === "flip") {
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findEdgeAtMatching(
            mesh,
            worldPt,
            edgePickPx / camera.zoom,
            (id) => mesh.getEffectiveEdgeState(id) === "cross",
          )?.id ?? null,
        toHoverPatch: edgeHover,
        applyTarget: (edgeId, stroke, mesh, project) => {
          const targetChirality: CrossingChirality =
            stroke.latchedChirality ?? (mesh.getEdgeChirality(edgeId) === "left" ? "right" : "left");
          const edgeIds = findSymmetricCrossEdges(mesh, edgeId, symmetry, tolerance);
          let nextProject = project;
          for (const id of edgeIds) {
            const [v0, v1] = mesh.getEdgeEndpoints(id);
            nextProject = withProjectEdgeChirality(nextProject, [v0.id, v1.id], targetChirality);
          }
          return {
            nextProject,
            latchedEdgeState: null,
            latchedChirality: targetChirality,
            touchedIds: edgeIds,
          };
        },
      };
    }

    if (kind === "cut") {
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findEdgeAtMatching(mesh, worldPt, edgePickPx / camera.zoom, (id) => mesh.isBoundaryEdge(id))?.id ?? null,
        toHoverPatch: edgeHover,
        applyTarget: (edgeId, stroke, mesh, project) => {
          const targetCut = stroke.latchedCut ?? !mesh.isEdgeCut(edgeId);
          const edgeIds = findSymmetricEdges(mesh, edgeId, symmetry, tolerance).filter((id) =>
            mesh.isBoundaryEdge(id),
          );
          let nextProject = project;
          for (const id of edgeIds) {
            const [v0, v1] = mesh.getEdgeEndpoints(id);
            nextProject = withProjectEdgeCut(nextProject, [v0.id, v1.id], targetCut);
          }
          return {
            nextProject,
            latchedEdgeState: null,
            latchedCut: targetCut,
            touchedIds: edgeIds,
          };
        },
      };
    }

    if (kind === "edgeState") {
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findEdgeAtMatching(mesh, worldPt, edgePickPx / camera.zoom, (id) => !mesh.isBoundaryEdge(id))?.id ?? null,
        toHoverPatch: edgeHover,
        applyTarget: (edgeId, stroke, mesh, project, ui) => {
          const edge = mesh.getEdge(edgeId);
          if (edge === undefined) {
            return { nextProject: project, latchedEdgeState: stroke.latchedEdgeState, touchedIds: [] };
          }
          const targetState =
            stroke.latchedEdgeState ?? resolveBreaklineTargetState(ui.breaklineMode, edge.state);
          const edgeIds = findSymmetricEdges(mesh, edgeId, symmetry, tolerance).filter(
            (id) => !mesh.isBoundaryEdge(id),
          );
          let nextProject = project;
          for (const id of edgeIds) {
            nextProject = withUpdatedEdgeState(nextProject, mesh, id, targetState);
          }
          return { nextProject, latchedEdgeState: targetState, touchedIds: edgeIds };
        },
      };
    }

    return {
      findTargetId: (mesh, worldPt) => findFaceAtPoint(mesh, worldPt),
      toHoverPatch: (faceId) => ({
        hoveredVertexId: null,
        hoveredEdgeId: null,
        hoveredFaceId: faceId,
        hoveredStrandId: null,
      }),
      applyTarget: (faceId, _latched, mesh, project) => {
        const faceIds = findSymmetricFaces(mesh, faceId, symmetry, tolerance);
        return {
          nextProject: deleteFacesFromProject(project, faceIds),
          latchedEdgeState: null,
          touchedIds: faceIds,
        };
      },
    };
  }

  private beginBrushStroke(kind: BrushKind, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const behavior = this.getBrushBehavior(kind, modifiers);

    doc.beginTransaction();
    const visitedIds = new Set<string>();
    let latchedEdgeState: EdgeState | null = null;
    let latchedChirality: CrossingChirality | null = null;
    let latchedCut: boolean | null = null;
    const targetId = behavior.findTargetId(derived.mesh, worldPt, transient.camera);

    if (targetId !== null) {
      visitedIds.add(targetId);
      const applied = behavior.applyTarget(
        targetId,
        { latchedEdgeState: null, latchedChirality: null, latchedCut: null },
        derived.mesh,
        doc.project,
        ui,
      );
      applied.touchedIds.forEach((id) => visitedIds.add(id));
      latchedEdgeState = applied.latchedEdgeState;
      latchedChirality = applied.latchedChirality ?? null;
      latchedCut = applied.latchedCut ?? null;
      doc.updateProjectLive(applied.nextProject);
    }

    transient.setHover(behavior.toHoverPatch(targetId));
    transient.setBrushStroke({ kind, visitedIds, latchedEdgeState, latchedChirality, latchedCut });
    ui.clearWarning();
  }

  private moveBrushStroke(kind: BrushKind, worldPt: Vec2, modifiers: PointerModifiers): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const behavior = this.getBrushBehavior(kind, modifiers);

    const targetId = behavior.findTargetId(derived.mesh, worldPt, transient.camera);
    transient.setHover(behavior.toHoverPatch(targetId));

    const stroke = transient.brushStroke;
    if (stroke === null || stroke.kind !== kind || targetId === null) {
      return;
    }
    if (stroke.visitedIds.has(targetId)) {
      return;
    }

    const applied = behavior.applyTarget(
      targetId,
      stroke,
      derived.mesh,
      doc.project,
      ui,
    );
    const nextVisited = new Set(stroke.visitedIds);
    nextVisited.add(targetId);
    applied.touchedIds.forEach((id) => nextVisited.add(id));
    transient.setBrushStroke({
      kind,
      visitedIds: nextVisited,
      latchedEdgeState: applied.latchedEdgeState,
      latchedChirality: applied.latchedChirality ?? null,
      latchedCut: applied.latchedCut ?? null,
    });
    doc.updateProjectLive(applied.nextProject);
  }

  private commitBrushStroke(kind: BrushKind): void {
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    if (transient.brushStroke?.kind === kind) {
      doc.commitTransaction();
      transient.setBrushStroke(null);
    }
  }
}
