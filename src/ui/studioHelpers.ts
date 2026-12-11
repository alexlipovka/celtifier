import type {
  BreaklineMode,
  DrawMode,
  EditorTool,
  ThemePreference,
} from "../editor/index.ts";

export interface ToolHintContext {
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly breaklineMode: BreaklineMode;
  readonly pinnedStrandId: string | null;
}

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
      return ctx.breaklineMode === "toggle"
        ? "Click or brush interior edges to toggle wall/cross"
        : `Click or brush interior edges to paint ${ctx.breaklineMode}`;
    case "deleteFace":
      return "Click or brush faces to delete";
    case "pan":
      return "Drag to pan · Scroll to zoom";
  }
}

/** Trigger a browser file download from an in-memory string payload. */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
