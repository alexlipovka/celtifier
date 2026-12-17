import { useEffect } from "react";
import { isHistoryLocked, isStaging, isZoneStaged, toggleEditedLayerMesh, undoZoneCorner, undoZoneEdit } from "../editor/index.ts";
import type { EditorContext, EditorTool, EditorToolController } from "../editor/index.ts";

export interface ShortcutTargetLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

export interface ShortcutKeyboardEvent {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly defaultPrevented?: boolean;
  readonly target: unknown;
  preventDefault(): void;
}

export interface KeyboardShortcutActions {
  readonly fitToView: () => void;
  readonly toolController: Pick<EditorToolController, "onKeyDown" | "cancelActiveTool"> | null;
}

/** Select moves the corners of a zone that waits to be applied, and Zone adds rings to it. */
const STAGED_ZONE_TOOLS: ReadonlySet<EditorTool> = new Set(["select", "zone", "pan"]);

const ALWAYS_EDITABLE_TAG_NAMES = new Set(["TEXTAREA", "SELECT"]);
const NON_TEXT_INPUT_TYPES = new Set([
  "range",
  "checkbox",
  "radio",
  "color",
  "button",
  "submit",
  "reset",
  "file",
  "image",
  "hidden",
]);

const SINGLE_KEY_TOOL_MAP: Readonly<Record<string, EditorTool>> = {
  v: "select",
  d: "draw",
  z: "zone",
  s: "sketch",
  b: "breakline",
  x: "deleteFace",
  e: "extrude",
  h: "pan",
  t: "strand",
  c: "shape",
};

/** Return true if keyboard focus is inside an editable form field or contentEditable region. */
export function isEditableTarget(target: unknown): boolean {
  if (typeof target !== "object" || target === null) {
    return false;
  }
  const el = target as ShortcutTargetLike;
  const tagName = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (ALWAYS_EDITABLE_TAG_NAMES.has(tagName)) {
    return true;
  }
  if (tagName === "INPUT") {
    const rawType =
      typeof el.type === "string"
        ? el.type
        : typeof el.getAttribute === "function"
          ? el.getAttribute("type")
          : null;
    const inputType = typeof rawType === "string" ? rawType.trim().toLowerCase() : "text";
    return !NON_TEXT_INPUT_TYPES.has(inputType === "" ? "text" : inputType);
  }
  if (el.isContentEditable === true) {
    return true;
  }
  const ceAttr = typeof el.getAttribute === "function" ? el.getAttribute("contenteditable") : null;
  if (ceAttr !== null && ceAttr !== "false") {
    return true;
  }
  return false;
}

function isButton(target: unknown): boolean {
  return (target as ShortcutTargetLike | null)?.tagName?.toUpperCase() === "BUTTON";
}

/**
 * Switch the active editor tool, cancelling any in-progress interaction when changing tools
 * and clearing `hoveredStrandId` whenever switching away from `"select"`.
 */
export function selectEditorTool(
  ctx: EditorContext,
  tool: EditorTool,
  toolController?: Pick<EditorToolController, "cancelActiveTool"> | null,
): void {
  const ui = ctx.ui.getState();
  const prevTool = ui.activeTool;

  if (prevTool !== tool && toolController) {
    toolController.cancelActiveTool();
  }
  if (tool !== "select" && ctx.transient.getState().hoveredStrandId !== null) {
    ctx.transient.getState().setHover({ hoveredStrandId: null });
  }
  ui.setActiveTool(tool);
}

/** Route global editor keyboard shortcuts on keydown, returning true if handled. */
export function handleEditorKeyDown(
  event: ShortcutKeyboardEvent,
  ctx: EditorContext,
  actions: KeyboardShortcutActions,
): boolean {
  if (event.defaultPrevented || isEditableTarget(event.target)) {
    return false;
  }

  const lowerKey = event.key.toLowerCase();
  const hasPrimaryModifier = event.ctrlKey || event.metaKey;
  const { stampDraft, zoneDraft } = ctx.transient.getState();
  const stampStaged = stampDraft !== null;
  const zonesStaged = zoneDraft !== null;

  if (isHistoryLocked(ctx.transient.getState()) && hasPrimaryModifier && (lowerKey === "z" || lowerKey === "y")) {
    event.preventDefault();
    if (lowerKey === "z" && !event.shiftKey) {
      if (zonesStaged) {
        undoZoneEdit(ctx);
      } else {
        undoZoneCorner(ctx);
      }
    }
    return true;
  }

  if (hasPrimaryModifier && !event.altKey) {
    if (lowerKey === "z") {
      event.preventDefault();
      if (event.shiftKey) {
        ctx.doc.getState().redo();
      } else {
        ctx.doc.getState().undo();
      }
      return true;
    }
    if (lowerKey === "y" && !event.shiftKey) {
      event.preventDefault();
      ctx.doc.getState().redo();
      return true;
    }
    return false;
  }

  if (event.altKey) {
    return false;
  }

  const is3dView = ctx.ui.getState().viewMode === "3d";

  if (stampStaged && (lowerKey === "r" || lowerKey === "f")) {
    if (!event.repeat) {
      actions.toolController?.onKeyDown(lowerKey);
    }
    return true;
  }

  if (!event.shiftKey && lowerKey === "f") {
    actions.fitToView();
    return true;
  }

  if (is3dView) {
    return false;
  }

  if (event.code === "Space" || event.key === " ") {
    event.preventDefault();
    if (!event.repeat) {
      ctx.transient.getState().setSpacePanning(true);
    }
    return true;
  }

  if (event.key === "Escape" || event.key === "Backspace" || event.key === "Delete" || event.key === "Enter") {
    if (event.key === "Enter" && (zonesStaged || isZoneStaged(ctx.transient.getState())) && isButton(event.target)) {
      return false;
    }
    const ui = ctx.ui.getState();
    const enterHandled = ui.activeTool === "draw" || ui.activeTool === "zone" || isStaging(ctx.transient.getState());
    if (event.key === "Backspace" || (event.key === "Enter" && enterHandled)) {
      event.preventDefault();
    }
    if (event.key === "Enter" && !enterHandled) {
      return false;
    }
    actions.toolController?.onKeyDown(event.key);
    return true;
  }

  if (event.shiftKey || stampStaged) {
    return false;
  }
  if (zonesStaged) {
    if (lowerKey === "m" && !event.repeat) {
      actions.toolController?.onKeyDown("m");
    }
    return lowerKey === "m";
  }

  const mappedTool = SINGLE_KEY_TOOL_MAP[lowerKey];
  if (mappedTool !== undefined) {
    if (isZoneStaged(ctx.transient.getState()) && !STAGED_ZONE_TOOLS.has(mappedTool)) {
      return false;
    }
    selectEditorTool(ctx, mappedTool, actions.toolController);
    return true;
  }

  if (lowerKey === "m") {
    toggleEditedLayerMesh(ctx);
    return true;
  }
  if (lowerKey === "g") {
    ctx.ui.getState().toggleShowGrid();
    return true;
  }

  return false;
}

/** Handle global keyup events (releases temporary spacebar panning). */
export function handleEditorKeyUp(event: ShortcutKeyboardEvent, ctx: EditorContext): boolean {
  if (event.code === "Space" || event.key === " ") {
    if (ctx.transient.getState().spacePanning) {
      ctx.transient.getState().setSpacePanning(false);
    }
    return true;
  }
  return false;
}

/** Attach global window keyboard shortcuts for tools, overlays, undo/redo, fit, and spacebar pan. */
export function useKeyboardShortcuts(
  ctx: EditorContext,
  getActions: () => KeyboardShortcutActions,
): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      handleEditorKeyDown(e, ctx, getActions());
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      handleEditorKeyUp(e, ctx);
    };
    const onBlur = (): void => {
      if (ctx.transient.getState().spacePanning) {
        ctx.transient.getState().setSpacePanning(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [ctx, getActions]);
}
