import {
  HalfEdgeMesh,
  addLayer,
  createImageLayer,
  createKnotLayer,
  duplicateLayer,
  getEditedKnotLayer,
  moveLayer,
  removeLayer,
  withActiveLayer,
} from "../core/index.ts";
import type { DocumentAsset, DocumentData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { withMesh } from "./projectEdits.ts";

/** A picture ready to become an image layer, with its size in pixels. */
export interface EncodedImage extends DocumentAsset {
  readonly width: number;
  readonly height: number;
}

/** Share of the view's smaller side that a newly placed image fills. */
const NEW_IMAGE_VIEW_SHARE = 0.8;
/** Width of a new image when the view has no size yet. */
const FALLBACK_IMAGE_WIDTH = 400;

/** Ids of the pictures that the image layers of `document` show. */
export function getUsedAssetIds(document: DocumentData): Set<string> {
  return new Set(document.layers.flatMap((layer) => (layer.kind === "image" ? [layer.assetId] : [])));
}

/**
 * Replace the layers as one undo step. Selections, hover and the pinned strand belong to the layer that was
 * being edited, so they are dropped.
 */
function changeLayers(ctx: EditorContext, change: (document: DocumentData) => DocumentData): void {
  const doc = ctx.doc.getState();
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  const edited = doc.project;
  doc.setDocument(change(doc.document));
  if (ctx.doc.getState().project !== edited) {
    ctx.transient.getState().resetTransientInteractions();
    ctx.ui.getState().setPinnedStrandId(null);
  }
}

export function selectLayer(ctx: EditorContext, layerId: string): void {
  changeLayers(ctx, (document) => withActiveLayer(document, layerId));
}

/** A new layer may reuse the id of a deleted one, and must not inherit its hidden mesh. */
function showActiveLayerMesh(ctx: EditorContext): void {
  ctx.ui.getState().setLayerMeshShown(ctx.doc.getState().document.activeLayerId, true);
}

/** Show or hide the mesh of the knot layer being edited. */
export function toggleEditedLayerMesh(ctx: EditorContext): void {
  ctx.ui.getState().toggleLayerMesh(getEditedKnotLayer(ctx.doc.getState().document).id);
}

/** Add an empty knot layer above the active one, with the ribbon and colours of the layer being edited. */
export function addKnotLayer(ctx: EditorContext): void {
  const { generator: _generator, ...project } = withMesh(ctx.doc.getState().project, new HalfEdgeMesh());
  changeLayers(ctx, (document) => addLayer(document, createKnotLayer(project, document)));
  showActiveLayerMesh(ctx);
}

export function deleteLayer(ctx: EditorContext, layerId: string): void {
  changeLayers(ctx, (document) => removeLayer(document, layerId));
}

export function copyLayer(ctx: EditorContext, layerId: string): void {
  changeLayers(ctx, (document) => duplicateLayer(document, layerId));
  showActiveLayerMesh(ctx);
}

/** Move a layer `steps` places up the stack, or down when negative. */
export function raiseLayer(ctx: EditorContext, layerId: string, steps: number): void {
  changeLayers(ctx, (document) =>
    moveLayer(document, layerId, document.layers.findIndex((layer) => layer.id === layerId) + steps),
  );
}

/** Add `image` as a layer above the active one, centred in the view, as one undo step; returns the layer's id. */
export async function addImageLayer(ctx: EditorContext, image: EncodedImage): Promise<string> {
  const assetId = await ctx.assets.getState().add({ name: image.name, dataUrl: image.dataUrl });
  const { camera, viewportSize } = ctx.transient.getState();
  const view = viewportSize ?? { width: 0, height: 0 };
  const aspect = image.width > 0 && image.height > 0 ? image.width / image.height : 1;
  const side = (Math.min(view.width, view.height) * NEW_IMAGE_VIEW_SHARE) / camera.zoom;
  const width = side > 0 ? (aspect >= 1 ? side : side * aspect) : FALLBACK_IMAGE_WIDTH;

  const { document } = ctx.doc.getState();
  const name = image.name.replace(/\.[a-z0-9]+$/i, "").trim() || undefined;
  const layer = createImageLayer(
    {
      assetId,
      x: (view.width / 2 - camera.x) / camera.zoom,
      y: (view.height / 2 - camera.y) / camera.zoom,
      width,
      height: width / aspect,
    },
    document,
    name,
  );
  changeLayers(ctx, (current) => addLayer(current, layer));
  return layer.id;
}
