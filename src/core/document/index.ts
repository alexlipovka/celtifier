export { deserializeDocument, deserializeProjectFile, serializeDocument } from "./json.ts";
export type { DocumentFile } from "./json.ts";
export {
  addLayer,
  addLayerBelow,
  canRemoveLayer,
  createDocument,
  createImageLayer,
  createKnotLayer,
  duplicateLayer,
  findLayer,
  getActiveLayer,
  getEditedKnotLayer,
  getKnotLayers,
  moveLayer,
  removeLayer,
  updateLayer,
  withActiveLayer,
  withImageTransform,
  withLayerProject,
  withLayerProps,
} from "./layers.ts";
export type { ImageLayerPlacement, ImageTransform, LayerProps } from "./layers.ts";
export { DOCUMENT_SCHEMA_VERSION } from "./types.ts";
export type { DocumentAsset, DocumentAssets, DocumentData, ImageLayer, KnotLayer, Layer } from "./types.ts";
