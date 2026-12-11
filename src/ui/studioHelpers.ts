import type {
  BreaklineMode,
  PointerKind,
  DrawMode,
  EditorTool,
  ThemePreference,
  TransientStoreState,
  UiStoreState,
} from "../editor/index.ts";

export interface ToolHintContext {
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly breaklineMode: BreaklineMode;
  readonly pinnedStrandId: string | null;
  readonly input?: HintInput;
}

/** Wording family for hints: pen shares touch wording, since neither has keys or hover. */
export type HintInput = "mouse" | "touch";

export function hintInputFor(pointerType: PointerKind): HintInput {
  return pointerType === "mouse" ? "mouse" : "touch";
}

export interface StatusReadout {
  readonly zoomText: string;
  readonly strandText: string | null;
  readonly hintText: string;
  readonly isHintError: boolean;
}

const COONS_STAGING_HINT = "Drag handles to shape the patch · Enter applies · Esc cancels";
const VIEWPORT_3D_HINT =
  "Drag to orbit · Right-drag or Shift-drag to pan · Scroll to zoom · F fits view";
const COONS_STAGING_TOUCH_HINT = "Drag handles to shape the patch · Apply or Cancel to finish";
const VIEWPORT_3D_TOUCH_HINT = "Drag to orbit · Two fingers to pan/zoom";

const THEME_CYCLE_ORDER: readonly ThemePreference[] = ["system", "light", "dark"];

/** Cycle theme preference through `system -> light -> dark -> system`. */
export function cycleThemePreference(current: ThemePreference): ThemePreference {
  const index = THEME_CYCLE_ORDER.indexOf(current);
  return THEME_CYCLE_ORDER[(index + 1) % THEME_CYCLE_ORDER.length]!;
}

/** Return the human-readable studio label for a theme preference. */
export function getThemeLabel(pref: ThemePreference): string {
  switch (pref) {
    case "system":
      return "System";
    case "light":
      return "Light";
    case "dark":
      return "Dark";
  }
}

/** A number input's value, or null while it is empty or mid-edit (`Number("")` would read as 0). */
export function parseNumberInput(raw: string): number | null {
  if (raw.trim() === "") {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Format loop count for the studio strand badge (`1 strand` vs `N strands`). */
export function formatStrandCount(loopCount: number): string {
  return loopCount === 1 ? "1 strand" : `${loopCount} strands`;
}

/** Format camera zoom scalar as an integer percentage string (e.g. `100%`). */
export function formatZoomPercent(zoom: number): string {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    return "100%";
  }
  return `${Math.round(zoom * 100)}%`;
}

/** Return a concise contextual hint for the active studio tool and sub-mode. */
export function getToolHint(ctx: ToolHintContext): string {
  return ctx.input === "touch" ? getTouchToolHint(ctx) : getMouseToolHint(ctx);
}

function getMouseToolHint(ctx: ToolHintContext): string {
  switch (ctx.activeTool) {
    case "select":
      return ctx.pinnedStrandId !== null
        ? "Esc clears pin · Drag vertices to reshape"
        : "Drag vertices · Click strand to pin";
    case "draw":
      return ctx.drawMode === "quad"
        ? "Click 4 corners to add quad · Esc cancels"
        : "Click 3+ corners · Enter or click start to close · Backspace undoes";
    case "breakline":
      return breaklineHint("Click", ctx.breaklineMode);
    case "deleteFace":
      return "Click or brush faces to delete";
    case "extrude":
      return "Drag a boundary edge to extrude · Shift locks to normal · Esc cancels";
    case "pan":
      return "Drag to pan · Scroll to zoom";
  }
}

function getTouchToolHint(ctx: ToolHintContext): string {
  switch (ctx.activeTool) {
    case "select":
      return ctx.pinnedStrandId !== null
        ? "Drag vertices to reshape · Unpin clears the pin"
        : "Drag vertices · Tap strand to pin";
    case "draw":
      return ctx.drawMode === "quad"
        ? "Press and drag to place 4 corners"
        : "Press and drag to place 3+ corners · Tap start or Close to finish";
    case "breakline":
      return breaklineHint("Tap", ctx.breaklineMode);
    case "deleteFace":
      return "Tap or brush faces to delete";
    case "extrude":
      return "Drag a boundary edge to extrude";
    case "pan":
      return "Drag to pan · Pinch to zoom";
  }
}

function breaklineHint(verb: "Click" | "Tap", mode: BreaklineMode): string {
  if (mode === "corner") {
    return `${verb} or brush wall edges to paint corner styles`;
  }
  return mode === "toggle"
    ? `${verb} or brush interior edges to toggle wall/cross`
    : `${verb} or brush interior edges to paint ${mode}`;
}

/** Modifier-finger state reported by touch input arbitration. */
export interface ModifierFingerState {
  /** A touch drag has reached the active tool, so a second finger now acts as Shift. */
  readonly touchDragActive: boolean;
}

const NO_MODIFIER_FINGER: ModifierFingerState = { touchDragActive: false };

/** Whether a touch or pen drag currently owns the active tool. */
export function isTouchToolDrag(toolDrag: TransientStoreState["toolDrag"]): boolean {
  return toolDrag !== null && (toolDrag.pointerType === "touch" || toolDrag.pointerType === "pen");
}

/** What a second finger (Shift) does in the current drag, or null when the drag ignores Shift. */
export function getModifierFingerHint(
  ui: Pick<UiStoreState, "snapAngle" | "lockToNormal">,
  transient: Pick<TransientStoreState, "extrudeDraft" | "symmetryGizmoDrag">,
): string | null {
  if (transient.symmetryGizmoDrag?.kind === "angle") {
    return ui.snapAngle ? "+ finger: free angle" : "+ finger: snap angle";
  }
  if (transient.extrudeDraft !== null) {
    return ui.lockToNormal ? "+ finger: free offset" : "+ finger: lock to normal";
  }
  return null;
}

/** Resolve the live status-pill zoom, strand readout, and contextual/error hint text. */
export function resolveStatusReadout(
  ui: Pick<
    UiStoreState,
    "activeTool" | "drawMode" | "breaklineMode" | "pinnedStrandId" | "snapAngle" | "lockToNormal"
  > & {
    readonly viewMode?: UiStoreState["viewMode"];
  },
  transient: Pick<
    TransientStoreState,
    | "camera"
    | "hoveredStrandId"
    | "drawDraft"
    | "coonsDraft"
    | "lastPointerType"
    | "extrudeDraft"
    | "symmetryGizmoDrag"
  >,
  modifierFinger: ModifierFingerState = NO_MODIFIER_FINGER,
): StatusReadout {
  const input = hintInputFor(transient.lastPointerType);
  if (ui.viewMode === "3d") {
    return {
      zoomText: "3D",
      strandText: null,
      hintText: input === "touch" ? VIEWPORT_3D_TOUCH_HINT : VIEWPORT_3D_HINT,
      isHintError: false,
    };
  }

  const zoomText = formatZoomPercent(transient.camera.zoom);

  let strandText: string | null = null;
  if (ui.activeTool === "select") {
    if (ui.pinnedStrandId !== null) {
      strandText = `Pinned: ${ui.pinnedStrandId}`;
    } else if (transient.hoveredStrandId !== null) {
      strandText = `Strand: ${transient.hoveredStrandId}`;
    }
  }

  if (transient.coonsDraft !== null) {
    const hintText = input === "touch" ? COONS_STAGING_TOUCH_HINT : COONS_STAGING_HINT;
    return { zoomText, strandText: null, hintText, isHintError: false };
  }

  const isHintError =
    ui.activeTool === "draw" &&
    !transient.drawDraft.previewValid &&
    transient.drawDraft.previewError !== null;
  const toolHint = isHintError
    ? transient.drawDraft.previewError!
    : getToolHint({
        activeTool: ui.activeTool,
        drawMode: ui.drawMode,
        breaklineMode: ui.breaklineMode,
        pinnedStrandId: ui.pinnedStrandId,
        input,
      });
  const fingerHint = modifierFinger.touchDragActive ? getModifierFingerHint(ui, transient) : null;
  const hintText = fingerHint !== null && !isHintError ? `${toolHint} · ${fingerHint}` : toolHint;

  return { zoomText, strandText, hintText, isHintError };
}

/** Below this width a coarse-pointer device (tablet) needs the canvas more than the open Inspector. */
const COARSE_INSPECTOR_COLLAPSE_WIDTH = 1100;

/** Inspector open state for a first visit with no saved preference. */
export function defaultInspectorOpen(env: {
  readonly coarsePointer: boolean;
  readonly viewportWidth: number;
}): boolean {
  return !(env.coarsePointer && env.viewportWidth < COARSE_INSPECTOR_COLLAPSE_WIDTH);
}

function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Trigger a browser file download from an in-memory string payload. */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  triggerBlobDownload(filename, new Blob([content], { type: mimeType }));
}

/** Trigger a browser file download from an in-memory binary payload. */
export function downloadBinaryFile(filename: string, bytes: Uint8Array, mimeType: string): void {
  const copy = new Uint8Array(bytes);
  triggerBlobDownload(filename, new Blob([copy], { type: mimeType }));
}
