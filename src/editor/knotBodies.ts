import { buildKnotMesh3d, getEditedKnotLayer, getKnotLayers } from "../core/index.ts";
import type { KnotLayer, KnotMesh3d } from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import type { DerivedKnotState } from "./pipeline.ts";
import { resolveStrandColors, resolveUiCanvasColors } from "./theme.ts";
import type { ResolvedCanvasColors } from "./theme.ts";

/** One knot layer as it appears in the 3D view and in 3D exports. */
export interface KnotBody {
  readonly layer: KnotLayer;
  readonly derived: DerivedKnotState;
  readonly colors: ResolvedCanvasColors;
  readonly strandColors: readonly string[];
}

/**
 * The knot layers shown in 3D, bottom first: every visible one, or only the one being edited when the
 * All Layers preference is off or no knot layer is visible.
 */
export function getKnotBodies(ctx: EditorContext): KnotBody[] {
  const doc = ctx.doc.getState();
  const ui = ctx.ui.getState();
  const visible = ui.allLayers3d ? getKnotLayers(doc.document).filter((layer) => layer.visible) : [];
  const layers = visible.length > 0 ? visible : [getEditedKnotLayer(doc.document)];
  return layers.map((layer) => {
    const derived = doc.getLayerDerived(layer.id)!;
    const colors = resolveUiCanvasColors(ui, layer.project.style);
    const strandColors = resolveStrandColors(layer.project.style, derived.geometry.strands.length, colors);
    return { layer, derived, colors, strandColors };
  });
}

/** The solid of `body` under the 3D Extrusion preferences. */
export function buildBodyMesh3d(ctx: EditorContext, { layer, derived }: KnotBody): KnotMesh3d {
  return buildKnotMesh3d(derived.geometry, {
    ...ctx.ui.getState().extrusion3d,
    ribbonStroke: layer.project.ribbonStroke,
    topology: derived.topology,
  });
}
