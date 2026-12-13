import {
  BASEPLATE_THEME_COLORS,
  deserializeDocument,
  combineSvgLayers,
  exportToBinaryStl,
  exportToSvg,
  getEditedKnotLayer,
  getKnotLayers,
  formatFabricationResultToSvg,
  serializeDocument,
  serializeProject,
} from "../core/index.ts";
import type {
  CornerJoin,
  DocumentAssets,
  DocumentData,
  FabricationSvgAppearance,
  FabricationSvgUnit,
  KnotLayer,
  KnotMesh3d,
  ProjectData,
  SvgLayer,
} from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { buildBodyMesh3d, getKnotBodies } from "./knotBodies.ts";
import type { DerivedKnotState } from "./pipeline.ts";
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

export interface Export3dMeshOptions {
  readonly targetWidthMm?: number;
}

export type GlbMeshExporter = (
  mesh: KnotMesh3d,
  options?: {
    readonly strandColors?: readonly string[];
    readonly defaultStrandColor?: string;
    readonly baseplateColor?: string;
    readonly targetWidthMm?: number;
  },
) => Promise<Uint8Array>;

export type GlbBodiesExporter = (
  bodies: readonly {
    readonly name: string;
    readonly mesh: KnotMesh3d;
    readonly strandColors?: readonly string[];
    readonly defaultStrandColor?: string;
  }[],
  options?: { readonly baseplateColor?: string; readonly targetWidthMm?: number },
) => Promise<Uint8Array>;

const DEFAULT_SVG_PADDING = 16;

/** Validate and serialize `project` to clean versioned JSON without UI preferences. */
export function exportProjectJson(project: ProjectData): string {
  return serializeProject(project);
}

/** The whole document as a project file, with the pictures of its image layers inside. */
export function exportDocumentJson(ctx: EditorContext): string {
  return serializeDocument(ctx.doc.getState().document, ctx.assets.getState().toDocumentAssets());
}

/**
 * Parse and validate a raw project JSON string, replacing the active document and clearing history
 * on success, or recording a UI warning without mutating the document on failure.
 */
export function importProjectJson(ctx: EditorContext, raw: string): ImportProjectResult {
  let document: DocumentData;
  let assets: DocumentAssets;
  try {
    ({ document, assets } = deserializeDocument(raw));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.ui.getState().setWarningMessage(message);
    return { ok: false, error: message };
  }

  void ctx.assets.getState().addAll(assets);
  ctx.doc.getState().replaceDocumentAndClearHistory(document);
  ctx.transient.getState().resetTransientInteractions();
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
  return { ok: true };
}

interface ExportedKnotLayer {
  readonly layer: KnotLayer;
  readonly derived: DerivedKnotState;
}

/**
 * The knot layers an export shows, bottom to top: the visible ones, or the one being edited when it is the
 * only layer or none is visible.
 */
function getExportedKnotLayers(ctx: EditorContext): ExportedKnotLayer[] {
  const doc = ctx.doc.getState();
  const visible = getKnotLayers(doc.document).filter((layer) => layer.visible);
  const layers = visible.length > 0 ? visible : [getEditedKnotLayer(doc.document)];
  return layers.map((layer) => ({ layer, derived: doc.getLayerDerived(layer.id)! }));
}

/**
 * Export the knot as standalone SVG with each layer's style resolved against the active theme.
 * Several visible knot layers become one group each; image layers are left out.
 */
export function exportProjectSvg(ctx: EditorContext, options?: ExportSvgOptions): string {
  const ui = ctx.ui.getState();
  const layers = getExportedKnotLayers(ctx);
  const backgroundColor =
    options?.transparentBackground === true
      ? undefined
      : resolveUiCanvasColors(ui, layers[0]!.layer.project.style).backgroundColor;
  const padding = options?.padding ?? DEFAULT_SVG_PADDING;
  const single = layers.length === 1 && layers[0]!.layer.opacity === 1;

  const svgs = layers.map(({ layer, derived }): SvgLayer => {
    const { project } = layer;
    const colors = resolveUiCanvasColors(ui, project.style);
    const svg = exportToSvg(derived.geometry, {
      strokeColor: colors.inkColor,
      backgroundColor: single ? backgroundColor : undefined,
      haloColor: single ? undefined : backgroundColor,
      padding,
      ribbonStroke: project.ribbonStroke,
      style: project.style,
      theme: colors.resolvedTheme,
    });
    return { id: layer.id, name: layer.name, opacity: layer.opacity, svg };
  });
  return single ? svgs[0]!.svg : combineSvgLayers(svgs, { backgroundColor });
}

/**
 * Export trimmed zero-overlap fabrication SVG using the document's lazy fabrication cache
 * and resolved project/theme colors. Several visible knot layers become one group each.
 */
export function exportProjectFabricationSvg(
  ctx: EditorContext,
  options?: ExportFabricationSvgOptions,
): string {
  const docState = ctx.doc.getState();
  const ui = ctx.ui.getState();
  const layers = getExportedKnotLayers(ctx);
  const appearance = options?.appearance ?? "hairline";
  const transparent = options?.transparentBackground ?? appearance === "hairline";
  const backgroundColor = transparent
    ? undefined
    : resolveUiCanvasColors(ui, layers[0]!.layer.project.style).backgroundColor;
  const single = layers.length === 1;
  const padding = options?.padding ?? 0;
  const unit = options?.unit ?? "px";

  const svgs = layers.map(({ layer, derived }): SvgLayer => {
    const { project } = layer;
    const colors = resolveUiCanvasColors(ui, project.style);
    const cornerJoin = options?.cornerJoin ?? project.ribbonStroke.cornerJoin;
    const fabrication = docState.getLayerFabricationOutlines(layer.id, {
      cornerJoin,
      mergeSilhouette: options?.mergeSilhouette,
    })!;
    const svg = formatFabricationResultToSvg(fabrication, derived.geometry.params.ribbonWidth, {
      appearance,
      cornerJoin,
      mergeSilhouette: options?.mergeSilhouette,
      padding,
      // The size of a combined document is set once, for all the layers together.
      unit: single ? unit : "px",
      targetWidth: single ? options?.targetWidth : undefined,
      strokeColor: colors.inkColor,
      backgroundColor: single ? backgroundColor : undefined,
      ribbonStroke: project.ribbonStroke,
      style: project.style,
      theme: colors.resolvedTheme,
    });
    return { id: layer.id, name: layer.name, svg };
  });
  return single ? svgs[0]!.svg : combineSvgLayers(svgs, { backgroundColor, unit, targetWidth: options?.targetWidth });
}

/** Export the knot's watertight 3D solid mesh as pure-TS binary `.stl` without loading Three.js. */
export function exportProjectStl(ctx: EditorContext, options?: Export3dMeshOptions): Uint8Array {
  const meshes = getKnotBodies(ctx).map((body) => buildBodyMesh3d(ctx, body));
  return exportToBinaryStl(meshes.length === 1 ? meshes[0]! : meshes, { targetWidthMm: options?.targetWidthMm });
}

/**
 * Export the knot's 3D mesh as binary `.glb` via the lazily loaded Three.js `GLTFExporter`.
 * Several knot layers become one named group each.
 */
export async function exportProjectGlb(
  ctx: EditorContext,
  options?: Export3dMeshOptions & {
    readonly exporter?: GlbMeshExporter;
    readonly bodiesExporter?: GlbBodiesExporter;
  },
): Promise<Uint8Array> {
  const bodies = getKnotBodies(ctx);
  const first = bodies[0]!;
  const shared = {
    baseplateColor: BASEPLATE_THEME_COLORS[first.colors.resolvedTheme],
    targetWidthMm: options?.targetWidthMm,
  };
  if (bodies.length === 1) {
    const exportGlb =
      options?.exporter ?? (await import("../renderers/three3d/glbExport.ts")).exportKnotMeshToGlb;
    return exportGlb(buildBodyMesh3d(ctx, first), {
      strandColors: first.strandColors,
      defaultStrandColor: first.colors.inkColor,
      ...shared,
    });
  }
  const exportBodies =
    options?.bodiesExporter ?? (await import("../renderers/three3d/glbExport.ts")).exportKnotBodiesToGlb;
  return exportBodies(
    bodies.map((body) => ({
      name: body.layer.name,
      mesh: buildBodyMesh3d(ctx, body),
      strandColors: body.strandColors,
      defaultStrandColor: body.colors.inkColor,
    })),
    shared,
  );
}
