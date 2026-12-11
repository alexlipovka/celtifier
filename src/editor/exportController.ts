import { deserializeProject, exportToSvg, serializeProject } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { getStrandPalette, resolveCanvasColors } from "./theme.ts";

export type ImportProjectResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export interface ExportSvgOptions {
  readonly padding?: number;
  readonly transparentBackground?: boolean;
}

const DEFAULT_SVG_PADDING = 16;

/** Validate and serialize `project` to clean versioned JSON without UI preferences. */
export function exportProjectJson(project: ProjectData): string {
  return serializeProject(project);
}

/**
 * Parse and validate a raw project JSON string, replacing the active document and clearing history
 * on success, or recording a UI warning without mutating the document on failure.
 */
export function importProjectJson(ctx: EditorContext, raw: string): ImportProjectResult {
  let project: ProjectData;
  try {
    project = deserializeProject(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.ui.getState().setWarningMessage(message);
    return { ok: false, error: message };
  }

  ctx.doc.getState().replaceProjectAndClearHistory(project);
  ctx.transient.getState().resetTransientInteractions();
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
  return { ok: true };
}

/**
 * Export the current knot geometry as a standalone SVG string using active canvas theme/custom
 * colors and optional strand palette, or a transparent background with white crossing halos.
 */
export function exportProjectSvg(ctx: EditorContext, options?: ExportSvgOptions): string {
  const { geometry } = ctx.doc.getState().getDerived();
  const ui = ctx.ui.getState();

  const colors = resolveCanvasColors({
    themePreference: ui.themePreference,
    systemDark: ui.systemDark,
    customBackgroundColor: ui.customBackgroundColor,
    customInkColor: ui.customInkColor,
  });

  const strandColors = ui.colorByStrand ? getStrandPalette(colors.resolvedTheme) : undefined;
  const padding = options?.padding ?? DEFAULT_SVG_PADDING;
  const backgroundColor =
    options?.transparentBackground === true ? undefined : colors.backgroundColor;

  return exportToSvg(geometry, {
    strokeColor: colors.inkColor,
    backgroundColor,
    padding,
    strandColors,
  });
}
