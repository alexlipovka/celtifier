import { canCloseZoneRing, canUndoZoneEdit, isZoneStaged } from "../editor/index.ts";
import type { EditorToolController, TransientStoreState, UiStoreState } from "../editor/index.ts";

export type ActionStripActionId =
  | "undoPoint"
  | "closePolygon"
  | "cancelDraw"
  | "applyCoons"
  | "cancelCoons"
  | "rotateStamp"
  | "flipStamp"
  | "applyStamp"
  | "cancelStamp"
  | "mergeZones"
  | "undoZoneEdit"
  | "applyZones"
  | "cancelZones"
  | "undoCorner"
  | "closeRing"
  | "applyZone"
  | "cancelZone"
  | "unpin"
  | "deleteSelection"
  | "deselect";

export interface ActionStripAction {
  readonly id: ActionStripActionId;
  readonly label: string;
  readonly enabled: boolean;
}

/** The slice of editor state the strip depends on; all primitives so React selectors stay stable. */
export interface ActionStripState {
  readonly viewMode: UiStoreState["viewMode"];
  readonly activeTool: UiStoreState["activeTool"];
  readonly drawMode: UiStoreState["drawMode"];
  readonly hasPinnedStrand: boolean;
  readonly hasCoonsDraft: boolean;
  readonly hasStampDraft: boolean;
  readonly hasZoneDraft: boolean;
  readonly isMergingZones: boolean;
  readonly canUndoZoneEdit: boolean;
  readonly drawPointCount: number;
  readonly zoneCornerCount: number;
  readonly canCloseRing: boolean;
  readonly hasZoneRing: boolean;
  readonly canApplyZone: boolean;
  readonly hasSelection: boolean;
}

const MIN_POLYGON_POINTS = 3;

export function readActionStripState(
  ui: Pick<UiStoreState, "viewMode" | "activeTool" | "drawMode" | "pinnedStrandId">,
  transient: Pick<TransientStoreState, "coonsDraft" | "stampDraft" | "zoneDraft" | "zoneOutline" | "drawDraft" | "selectedVertexIds">,
): ActionStripState {
  return {
    viewMode: ui.viewMode,
    activeTool: ui.activeTool,
    drawMode: ui.drawMode,
    hasPinnedStrand: ui.pinnedStrandId !== null,
    hasCoonsDraft: transient.coonsDraft !== null,
    hasStampDraft: transient.stampDraft !== null,
    hasZoneDraft: transient.zoneDraft !== null,
    isMergingZones: transient.zoneDraft?.isMerging ?? false,
    canUndoZoneEdit: transient.zoneDraft !== null && canUndoZoneEdit(transient.zoneDraft),
    drawPointCount: transient.drawDraft.points.length,
    zoneCornerCount: transient.zoneOutline?.corners.length ?? 0,
    canCloseRing: canCloseZoneRing(transient.zoneOutline),
    hasZoneRing: isZoneStaged(transient),
    canApplyZone: transient.zoneOutline !== null && transient.zoneOutline.preview !== null && !transient.zoneOutline.isWeaving,
    hasSelection: transient.selectedVertexIds.length > 0,
  };
}

/** Buttons for the in-progress interaction, matching what its keys would do. */
export function resolveActionStrip(state: ActionStripState): readonly ActionStripAction[] {
  if (state.viewMode !== "2d") {
    return [];
  }
  if (state.hasCoonsDraft) {
    return [
      { id: "applyCoons", label: "Apply", enabled: true },
      { id: "cancelCoons", label: "Cancel", enabled: true },
    ];
  }
  if (state.hasStampDraft) {
    return [
      { id: "rotateStamp", label: "Rotate", enabled: true },
      { id: "flipStamp", label: "Flip", enabled: true },
      { id: "applyStamp", label: "Apply", enabled: true },
      { id: "cancelStamp", label: "Cancel", enabled: true },
    ];
  }
  if (state.hasZoneDraft) {
    return [
      { id: "mergeZones", label: state.isMergingZones ? "Stop merging" : "Merge", enabled: true },
      { id: "undoZoneEdit", label: "Undo", enabled: state.canUndoZoneEdit },
      { id: "applyZones", label: "Done", enabled: true },
      { id: "cancelZones", label: "Cancel", enabled: true },
    ];
  }
  if (state.zoneCornerCount > 0) {
    return [
      { id: "undoCorner", label: "Undo point", enabled: true },
      { id: "closeRing", label: "Close", enabled: state.canCloseRing },
      { id: "cancelZone", label: "Cancel", enabled: true },
    ];
  }
  if (state.hasZoneRing) {
    return [
      { id: "undoCorner", label: "Reopen", enabled: true },
      { id: "applyZone", label: "Apply", enabled: state.canApplyZone },
      { id: "cancelZone", label: "Cancel", enabled: true },
    ];
  }
  if (state.activeTool === "draw" && state.drawMode === "polygon" && state.drawPointCount > 0) {
    return [
      { id: "undoPoint", label: "Undo point", enabled: true },
      { id: "closePolygon", label: "Close", enabled: state.drawPointCount >= MIN_POLYGON_POINTS },
      { id: "cancelDraw", label: "Cancel", enabled: true },
    ];
  }
  if (state.activeTool === "select" && state.hasSelection) {
    return [
      { id: "deleteSelection", label: "Delete", enabled: true },
      { id: "deselect", label: "Deselect", enabled: true },
    ];
  }
  if (state.activeTool === "select" && state.hasPinnedStrand) {
    return [{ id: "unpin", label: "Unpin", enabled: true }];
  }
  return [];
}

const ACTION_KEYS: Readonly<Record<ActionStripActionId, string>> = {
  undoPoint: "Backspace",
  closePolygon: "Enter",
  cancelDraw: "Escape",
  applyCoons: "Enter",
  cancelCoons: "Escape",
  rotateStamp: "r",
  flipStamp: "f",
  applyStamp: "Enter",
  cancelStamp: "Escape",
  mergeZones: "m",
  undoZoneEdit: "Backspace",
  applyZones: "Enter",
  cancelZones: "Escape",
  undoCorner: "Backspace",
  closeRing: "Enter",
  applyZone: "Enter",
  cancelZone: "Escape",
  unpin: "Escape",
  deleteSelection: "Delete",
  deselect: "Escape",
};

export function runActionStripAction(
  id: ActionStripActionId,
  toolController: Pick<EditorToolController, "onKeyDown"> | null,
): void {
  toolController?.onKeyDown(ACTION_KEYS[id]);
}
