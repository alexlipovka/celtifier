import {
  deserializeProject,
  exportToSvg,
  formatFabricationResultToSvg,
  serializeProject,
} from "../core/index.ts";
import type {
  CornerJoin,
  FabricationSvgAppearance,
  FabricationSvgUnit,
  ProjectData,
} from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { resolveUiCanvasColors } from "./theme.ts";

export type ImportProjectResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export interface ExportSvgOptions {
  readonly padding?: number;
  readonly transparentBackground?: boolean;
}

export interface ExportFabricationSvgOptions {
  readonly appearance?: FabricationSvgAppearance;
  readonly cornerJoin?: CornerJoin;
  readonly mergeSilhouette?: boolean;
  readonly padding?: number;
  readonly transparentBackground?: boolean;
  readonly unit?: FabricationSvgUnit;
  readonly targetWidth?: number;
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

/** Export the knot as standalone SVG with the project's style resolved against the active theme. */
export function exportProjectSvg(ctx: EditorContext, options?: ExportSvgOptions): string {
  const { geometry, project } = ctx.doc.getState().getDerived();
  const colors = resolveUiCanvasColors(ctx.ui.getState(), project.style);

  return exportToSvg(geometry, {
    strokeColor: colors.inkColor,
    backgroundColor: options?.transparentBackground === true ? undefined : colors.backgroundColor,
    padding: options?.padding ?? DEFAULT_SVG_PADDING,
    ribbonStroke: project.ribbonStroke,
    style: project.style,
    theme: colors.resolvedTheme,
  });
}

/**
 * Export trimmed zero-overlap fabrication SVG using the document's lazy fabrication cache
 * and resolved project/theme colors.
 */
export function exportProjectFabricationSvg(
  ctx: EditorContext,
  options?: ExportFabricationSvgOptions,
): string {
  const docState = ctx.doc.getState();
  const { geometry, project } = docState.getDerived();
  const colors = resolveUiCanvasColors(ctx.ui.getState(), project.style);
  const appearance = options?.appearance ?? "hairline";
  const transparent = options?.transparentBackground ?? appearance === "hairline";

  const fabrication = docState.getFabricationOutlines({
    cornerJoin: options?.cornerJoin,
    mergeSilhouette: options?.mergeSilhouette,
  });

  return formatFabricationResultToSvg(fabrication, geometry.params.ribbonWidth, {
    appearance,
    cornerJoin: options?.cornerJoin,
    mergeSilhouette: options?.mergeSilhouette,
    padding: options?.padding ?? 0,
    unit: options?.unit ?? "px",
    targetWidth: options?.targetWidth,
    strokeColor: colors.inkColor,
    backgroundColor: transparent ? undefined : colors.backgroundColor,
    ribbonStroke: project.ribbonStroke,
    style: project.style,
    theme: colors.resolvedTheme,
  });
}
