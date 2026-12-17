import type { KnotClassification, KnotInvariants, ProjectData } from "../core/index.ts";
import { formatRolfsenUnicode } from "./KnotMath.tsx";
import {
  getPaintTarget,
  getStampError,
  isDirectInput,
  isZoneStaged,
  startStampStagingFromJson,
  type BreaklineMode,
  type DrawMode,
  type EditorContext,
  type EditorTool,
  type PaintTarget,
  type PointerKind,
  type ShapeMode,
  type SketchMode,
  type StrandMode,
  type ThemePreference,
  type TransientStoreState,
  type UiStoreState,
} from "../editor/index.ts";

export interface ToolHintContext {
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly sketchMode?: SketchMode;
  readonly breaklineMode: BreaklineMode;
  readonly strandMode?: StrandMode;
  readonly shapeMode?: ShapeMode;
  readonly pinnedStrandId: string | null;
  /** Whether Link mode has its first edge and waits for the second. */
  readonly linkPicked?: boolean;
  readonly input?: HintInput;
}

/** Wording family for hints: pen shares touch wording, since neither has keys or hover. */
export type HintInput = "mouse" | "touch";

export function hintInputFor(pointerType: PointerKind): HintInput {
  return isDirectInput(pointerType) ? "touch" : "mouse";
}

type Wording = Readonly<Record<HintInput, string>>;

export interface StatusReadout {
  readonly strandText: string | null;
  readonly hintText: string;
  readonly isHintError: boolean;
}

const COONS_STAGING_HINT: Wording = {
  mouse: "Drag handles to shape the patch · Enter applies · Esc cancels",
  touch: "Drag handles to shape the patch · Apply or Cancel to finish",
};
const STAMP_STAGING_HINT: Wording = {
  mouse: "Drag to place the stamp · R rotates · F flips · Enter applies · Esc cancels",
  touch: "Drag to place the stamp · Apply or Cancel to finish",
};
const ZONE_OUTLINE_HINT: Wording = {
  mouse: "Click corners to outline a zone, or a zone to edit it · Enter or click start closes · Esc cancels",
  touch: "Press and drag to place corners, or tap a zone to edit it · Tap start or Close to finish",
};
const ZONE_OUTLINED_HINT: Wording = {
  mouse: "Enter adds the knot · Draw inside for a hole · Backspace reopens the ring · Esc cancels",
  touch: "Draw inside for a hole · Apply adds the knot",
};
const ZONE_CORNERS_HINT: Wording = {
  mouse: "Drag corners to reshape the zone · Enter applies · Ctrl+Z undoes · Esc cancels",
  touch: "Drag corners to reshape the zone · Apply or Cancel to finish",
};
const ZONE_STAGING_HINT: Wording = {
  mouse: "Click a zone to hide or show it · M merges · Ctrl+Z undoes · Enter applies · Esc cancels",
  touch: "Tap a zone to hide or show it · Done or Cancel to finish",
};
const ZONE_PICK_HINT: Wording = {
  mouse: "Click a zone to merge it into another · M stops merging",
  touch: "Tap a zone to merge it into another",
};
const ZONE_MERGE_HINT: Wording = {
  mouse: "Click a highlighted zone to merge into it · Ctrl+Z lets go",
  touch: "Tap a highlighted zone to merge into it · Undo lets go",
};
const VIEWPORT_3D_HINT: Wording = {
  mouse: "Drag to orbit · Right-drag or Shift-drag to pan · Scroll to zoom · F fits view",
  touch: "Drag to orbit · Two fingers to pan/zoom",
};

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

/** Return the human-readable studio label for a theme preference. */
export function getThemeLabel(pref: ThemePreference): string {
  switch (pref) {
    case "system":
      return "Auto";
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

/** Format a Rolfsen table classification as `"Name (3₁)"`, or just `"6₂"` when identical. */
export function formatClassificationLabel(classification: KnotClassification): string {
  const rolfsen = formatRolfsenUnicode(classification.rolfsen);
  return classification.name === classification.rolfsen
    ? rolfsen
    : `${classification.name} (${rolfsen})`;
}

/** Format compact knot/link badge for the status pill, or `null` when empty; overlapping links leave the knot undefined. */
export function formatKnotBadge(invariants: KnotInvariants, linksOverlap = false): string | null {
  if (invariants.strandCount === 0) {
    return null;
  }
  if (linksOverlap) {
    return `${formatStrandCount(invariants.strandCount)} · links overlap`;
  }
  const unit = invariants.reducedCrossingCount === 1 ? "crossing" : "crossings";
  if (invariants.openStrandCount > 0) {
    const openLabel =
      invariants.loopCount > 0
        ? `${invariants.openStrandCount} open, ${invariants.loopCount} ${invariants.loopCount === 1 ? "loop" : "loops"}`
        : invariants.openStrandCount === 1
          ? "1 open strand"
          : `${invariants.openStrandCount} open strands`;
    return `${openLabel} · ${invariants.reducedCrossingCount} ${unit}`;
  }
  const { classification } = invariants;
  if (classification !== null) {
    return formatClassificationLabel(classification);
  }
  const kind = invariants.strandCount === 1 ? "Knot" : `${invariants.strandCount}-link`;
  return `${kind} · ${invariants.reducedCrossingCount} ${unit}`;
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
  return toolHintWording(ctx)[ctx.input ?? "mouse"];
}

function toolHintWording(ctx: ToolHintContext): Wording {
  switch (ctx.activeTool) {
    case "select":
      return ctx.pinnedStrandId !== null
        ? {
            mouse: "Esc clears pin · Drag vertices to reshape",
            touch: "Drag vertices to reshape · Unpin clears the pin",
          }
        : {
            mouse: "Drag vertices · Drag a box to select · Click strand to pin",
            touch: "Drag vertices · Drag a box to select · Tap strand to pin",
          };
    case "draw":
      return ctx.drawMode === "quad"
        ? { mouse: "Click 4 corners to add quad · Esc cancels", touch: "Press and drag to place 4 corners" }
        : {
            mouse: "Click 3+ corners · Enter or click start to close · Backspace undoes",
            touch: "Press and drag to place 3+ corners · Tap start or Close to finish",
          };
    case "zone":
      return ZONE_OUTLINE_HINT;
    case "sketch":
      return ctx.sketchMode === "erase"
        ? { mouse: "Click or brush strokes to erase them", touch: "Tap or brush strokes to erase them" }
        : {
            mouse: "Drag to draw a stroke; each one crosses, and again at every bend · Esc cancels",
            touch: "Drag to draw a stroke; each one crosses, and again at every bend",
          };
    case "breakline":
    case "strand":
    case "shape": {
      if (ctx.activeTool === "shape" && ctx.shapeMode === "adjust") {
        return {
          mouse: "Drag a turn's handle · Shift: no snapping · Double-click resets · Esc cancels",
          touch: "Drag a turn's handle · Second finger: no snapping · Double-tap resets",
        };
      }
      const target = getPaintTarget({ ...ctx, strandMode: ctx.strandMode ?? "width", shapeMode: ctx.shapeMode ?? "edge" })!;
      if (target === "link" && ctx.linkPicked) {
        return {
          mouse: "Click a second boundary edge to link · Esc cancels",
          touch: "Tap a second boundary edge to link · Tap the first again to cancel",
        };
      }
      const rest = paintHintRest(target, ctx.breaklineMode);
      return { mouse: `Click ${rest}`, touch: `Tap ${rest.split(" · ")[0]}` };
    }
    case "deleteFace":
      return { mouse: "Click or brush faces to delete", touch: "Tap or brush faces to delete" };
    case "extrude":
      return {
        mouse: "Drag a boundary edge to extrude · Shift locks to normal · Esc cancels",
        touch: "Drag a boundary edge to extrude",
      };
    case "pan":
      return {
        mouse: "Drag to pan · Scroll to zoom",
        touch: "Drag to pan · Pinch to zoom · Two-finger tap undoes, three-finger redoes",
      };
  }
}

function paintHintRest(target: PaintTarget, breaklineMode: BreaklineMode): string {
  switch (target) {
    case "edgeCorner":
      return "or brush wall edges to paint bend styles";
    case "vertexCorner":
      return "or brush wall corners to paint corner styles";
    case "width":
      return "or brush strands to paint their width · Shift paints the whole strand";
    case "flip":
      return "or brush crossings to flip over/under";
    case "cut":
      return "or brush boundary edges to cut or rejoin strands";
    case "link":
      return "two boundary edges to link them, or a linked one to unlink";
    default:
      return breaklineMode === "toggle"
        ? "or brush interior edges to toggle wall/cross"
        : `or brush interior edges to paint ${breaklineMode}`;
  }
}

/** Whether a finger drag owns the active tool, so a second finger acts as Shift; beside a pen it may be a palm. */
export function isTouchToolDrag(toolDrag: TransientStoreState["toolDrag"]): boolean {
  return toolDrag?.pointerType === "touch";
}

/** What a second finger (Shift) does in the current drag, or null when the drag ignores Shift. */
export function getModifierFingerHint(
  ui: Pick<UiStoreState, "snapAngle" | "lockToNormal">,
  transient: Pick<TransientStoreState, "extrudeDraft" | "symmetryGizmoDrag" | "stampDraft"> &
    Partial<Pick<TransientStoreState, "turnDrag">>,
): string | null {
  if (transient.turnDrag != null) {
    return "+ finger: no snapping";
  }
  if (transient.stampDraft?.drag?.kind === "rotate") {
    return "+ finger: snap angle";
  }
  if (transient.symmetryGizmoDrag?.kind === "angle") {
    return ui.snapAngle ? "+ finger: free angle" : "+ finger: snap angle";
  }
  if (transient.extrudeDraft !== null) {
    return ui.lockToNormal ? "+ finger: free offset" : "+ finger: lock to normal";
  }
  return null;
}

/** Resolve the live status-pill zoom, strand readout, and contextual/error hint text; `project` is what a stamp is checked against. */
export function resolveStatusReadout(
  ui: Pick<
    UiStoreState,
    "activeTool" | "drawMode" | "breaklineMode" | "pinnedStrandId" | "snapAngle" | "lockToNormal"
  > & {
    readonly strandMode?: UiStoreState["strandMode"];
    readonly shapeMode?: UiStoreState["shapeMode"];
    readonly sketchMode?: UiStoreState["sketchMode"];
    readonly viewMode?: UiStoreState["viewMode"];
  },
  transient: Pick<
    TransientStoreState,
    | "camera"
    | "hoveredStrandId"
    | "drawDraft"
    | "coonsDraft"
    | "stampDraft"
    | "zoneDraft"
    | "lastPointerType"
    | "extrudeDraft"
    | "symmetryGizmoDrag"
  > &
    Partial<Pick<TransientStoreState, "linkStart" | "turnDrag" | "zoneOutline">>,
  touchToolDrag = false,
  project: ProjectData | null = null,
): StatusReadout {
  const input = hintInputFor(transient.lastPointerType);
  if (ui.viewMode === "3d") {
    return {
      strandText: null,
      hintText: VIEWPORT_3D_HINT[input],
      isHintError: false,
    };
  }

  let strandText: string | null = null;
  if (ui.activeTool === "select") {
    if (ui.pinnedStrandId !== null) {
      strandText = `Pinned: ${ui.pinnedStrandId}`;
    } else if (transient.hoveredStrandId !== null) {
      strandText = `Strand: ${transient.hoveredStrandId}`;
    }
  }

  if (transient.coonsDraft !== null) {
    return { strandText: null, hintText: COONS_STAGING_HINT[input], isHintError: false };
  }

  if (transient.zoneDraft !== null) {
    const { isMerging, pickedZone } = transient.zoneDraft;
    const hint = !isMerging ? ZONE_STAGING_HINT : pickedZone === null ? ZONE_PICK_HINT : ZONE_MERGE_HINT;
    return { strandText: null, hintText: hint[input], isHintError: false };
  }

  const { zoneOutline = null } = transient;
  if (zoneOutline !== null && isZoneStaged({ zoneOutline })) {
    const { corners, isWeaving, problem } = zoneOutline;
    if (corners.length > 0) {
      return { strandText: null, hintText: ZONE_OUTLINE_HINT[input], isHintError: false };
    }
    const hintText = isWeaving ? "Weaving…" : (problem ?? (ui.activeTool === "select" ? ZONE_CORNERS_HINT : ZONE_OUTLINED_HINT)[input]);
    return { strandText: null, hintText, isHintError: problem !== null };
  }

  const fingerHint = touchToolDrag ? getModifierFingerHint(ui, transient) : null;
  const withFingerHint = (hint: string): string => (fingerHint === null ? hint : `${hint} · ${fingerHint}`);

  if (transient.stampDraft !== null) {
    const error = project === null ? null : getStampError(transient.stampDraft, project);
    return {
      strandText: null,
      hintText: error ?? withFingerHint(STAMP_STAGING_HINT[input]),
      isHintError: error !== null,
    };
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
        sketchMode: ui.sketchMode,
        breaklineMode: ui.breaklineMode,
        strandMode: ui.strandMode,
        shapeMode: ui.shapeMode,
        pinnedStrandId: ui.pinnedStrandId,
        linkPicked: (transient.linkStart ?? null) !== null,
        input,
      });
  const hintText = isHintError ? toolHint : withFingerHint(toolHint);

  return { strandText, hintText, isHintError };
}

/** Pass the text of `file` to `use`; if reading or `use` throws, only leave a warning. */
export async function withFileText(
  ctx: EditorContext,
  file: Pick<File, "text">,
  use: (raw: string) => void,
): Promise<void> {
  try {
    use(await file.text());
  } catch (err) {
    ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : "Could not read selected file");
  }
}

/** Stage the project in `file` as a stamp; a bad or unreadable file only leaves a warning. */
export async function stageStampFile(ctx: EditorContext, file: Pick<File, "text">): Promise<void> {
  await withFileText(ctx, file, (raw) => startStampStagingFromJson(ctx, raw));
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

/** The sharpest corner, in degrees between its sides, whose miter stays within `miterLimit`. */
export function miterLimitToAngle(miterLimit: number): number {
  return (2 * Math.asin(1 / miterLimit) * 180) / Math.PI;
}

/** The miter limit that a corner of `degrees` between its sides meets, with a hair to spare so that rounding cannot trim it. */
export function angleToMiterLimit(degrees: number): number {
  return (1 + 1e-4) / Math.sin((degrees * Math.PI) / 360);
}
