import type { ProjectData } from "../export/index.ts";
import { DOCUMENT_SCHEMA_VERSION } from "./types.ts";
import type { DocumentData, ImageLayer, KnotLayer, Layer } from "./types.ts";

function isKnotLayer(layer: Layer): layer is KnotLayer {
  return layer.kind === "knot";
}

/** An id of the form `prefix-n` that no layer of `document` has. */
function nextLayerId(document: DocumentData | null, prefix: string): string {
  const taken = new Set(document?.layers.map((layer) => layer.id));
  let n = (document?.layers.length ?? 0) + 1;
  while (taken.has(`${prefix}-${n}`)) {
    n += 1;
  }
  return `${prefix}-${n}`;
}

/** A name of the form `Base n` that no layer of `document` has. */
function nextLayerName(document: DocumentData | null, base: string): string {
  const taken = new Set(document?.layers.map((layer) => layer.name));
  let n = (document?.layers.filter((layer) => layer.name.startsWith(base)).length ?? 0) + 1;
  while (taken.has(`${base} ${n}`)) {
    n += 1;
  }
  return `${base} ${n}`;
}

/** A visible, opaque knot layer holding `project`, named and numbered so it fits into `document`. */
export function createKnotLayer(project: ProjectData, document: DocumentData | null = null, name?: string): KnotLayer {
  return {
    id: nextLayerId(document, "knot"),
    name: name ?? nextLayerName(document, "Knot"),
    kind: "knot",
    visible: true,
    opacity: 1,
    project,
  };
}

/** A new image is see-through, as it is there to be traced over. */
const DEFAULT_IMAGE_OPACITY = 0.5;

export type ImageLayerPlacement = Pick<ImageLayer, "assetId" | "x" | "y" | "width" | "height"> & {
  readonly rotation?: number;
  readonly opacity?: number;
};

/** A visible image layer at `placement`, named and numbered so it fits into `document`. */
export function createImageLayer(placement: ImageLayerPlacement, document: DocumentData | null = null, name?: string): ImageLayer {
  const { opacity = DEFAULT_IMAGE_OPACITY, rotation = 0, ...rest } = placement;
  return {
    id: nextLayerId(document, "image"),
    name: name ?? nextLayerName(document, "Image"),
    kind: "image",
    visible: true,
    opacity,
    rotation,
    ...rest,
  };
}

/** A document whose only layer holds `project`. */
export function createDocument(project: ProjectData): DocumentData {
  const layer = createKnotLayer(project);
  return { version: DOCUMENT_SCHEMA_VERSION, layers: [layer], activeLayerId: layer.id };
}

export function findLayer(document: DocumentData, layerId: string): Layer | null {
  return document.layers.find((layer) => layer.id === layerId) ?? null;
}

export function getActiveLayer(document: DocumentData): Layer {
  return findLayer(document, document.activeLayerId) ?? document.layers[0]!;
}

export function getKnotLayers(document: DocumentData): KnotLayer[] {
  return document.layers.filter(isKnotLayer);
}

/**
 * The knot layer that edits go to: the active layer, or while an image is active the nearest knot layer
 * below it, or failing that above it.
 */
export function getEditedKnotLayer(document: DocumentData): KnotLayer {
  const index = document.layers.findIndex((layer) => layer.id === document.activeLayerId);
  const below = document.layers.slice(0, index + 1).findLast(isKnotLayer);
  const found = below ?? document.layers.find(isKnotLayer);
  if (!found) {
    throw new Error("A document needs at least one knot layer");
  }
  return found;
}

/** `document` with `layerId` replaced by `update(layer)`; unchanged when there is no such layer or nothing changed. */
export function updateLayer(document: DocumentData, layerId: string, update: (layer: Layer) => Layer): DocumentData {
  let changed = false;
  const layers = document.layers.map((layer) => {
    if (layer.id !== layerId) {
      return layer;
    }
    const next = update(layer);
    changed ||= next !== layer;
    return next;
  });
  return changed ? { ...document, layers } : document;
}

/**
 * `document` with `project` in knot layer `layerId`. The background colour belongs to the whole document,
 * so a new one is copied to every other knot layer.
 */
export function withLayerProject(document: DocumentData, layerId: string, project: ProjectData): DocumentData {
  const backgroundColor = project.style.backgroundColor;
  let changed = false;
  const layers = document.layers.map((layer): Layer => {
    if (layer.kind !== "knot") {
      return layer;
    }
    if (layer.id === layerId) {
      changed ||= layer.project !== project;
      return layer.project === project ? layer : { ...layer, project };
    }
    if (layer.project.style.backgroundColor === backgroundColor) {
      return layer;
    }
    changed = true;
    return { ...layer, project: { ...layer.project, style: { ...layer.project.style, backgroundColor } } };
  });
  return changed ? { ...document, layers } : document;
}

export type LayerProps = Partial<Pick<Layer, "name" | "visible" | "opacity">>;

export function withLayerProps(document: DocumentData, layerId: string, props: LayerProps): DocumentData {
  return updateLayer(document, layerId, (layer) => {
    const next = { ...layer, ...props, opacity: Math.min(1, Math.max(0, props.opacity ?? layer.opacity)) };
    const same = next.name === layer.name && next.visible === layer.visible && next.opacity === layer.opacity;
    return same ? layer : next;
  });
}

export type ImageTransform = Partial<Pick<ImageLayer, "x" | "y" | "width" | "height" | "rotation">>;

export function withImageTransform(document: DocumentData, layerId: string, transform: ImageTransform): DocumentData {
  return updateLayer(document, layerId, (layer) => (layer.kind === "image" ? { ...layer, ...transform } : layer));
}

/** `document` with the layer `layerId` active; the list of layers is left as it is. */
export function withActiveLayer(document: DocumentData, layerId: string): DocumentData {
  return layerId === document.activeLayerId || findLayer(document, layerId) === null
    ? document
    : { ...document, activeLayerId: layerId };
}

/** `document` with `layer` placed just above the active layer and made active. */
export function addLayer(document: DocumentData, layer: Layer): DocumentData {
  const index = document.layers.findIndex((other) => other.id === document.activeLayerId);
  const layers = document.layers.toSpliced(index + 1, 0, layer);
  return { ...document, layers, activeLayerId: layer.id };
}

/** `document` with `layer` placed just below `aboveId`, or at the bottom when there is no such layer; the active layer stays. */
export function addLayerBelow(document: DocumentData, layer: Layer, aboveId: string): DocumentData {
  const index = Math.max(0, document.layers.findIndex((other) => other.id === aboveId));
  return { ...document, layers: document.layers.toSpliced(index, 0, layer) };
}

/** Whether `layerId` can be removed: the last knot layer cannot. */
export function canRemoveLayer(document: DocumentData, layerId: string): boolean {
  const layer = findLayer(document, layerId);
  return layer !== null && (layer.kind !== "knot" || getKnotLayers(document).length > 1);
}

/** `document` without `layerId`; if it was active, the layer below it (or else the new bottom layer) becomes active. */
export function removeLayer(document: DocumentData, layerId: string): DocumentData {
  if (!canRemoveLayer(document, layerId)) {
    return document;
  }
  const index = document.layers.findIndex((layer) => layer.id === layerId);
  const layers = document.layers.toSpliced(index, 1);
  const activeLayerId =
    document.activeLayerId === layerId ? layers[Math.max(0, index - 1)]!.id : document.activeLayerId;
  return { ...document, layers, activeLayerId };
}

/** `document` with `layerId` moved to position `toIndex`, counted from the bottom. */
export function moveLayer(document: DocumentData, layerId: string, toIndex: number): DocumentData {
  const from = document.layers.findIndex((layer) => layer.id === layerId);
  const to = Math.min(document.layers.length - 1, Math.max(0, Math.round(toIndex)));
  if (from < 0 || from === to) {
    return document;
  }
  const layers = document.layers.toSpliced(from, 1).toSpliced(to, 0, document.layers[from]!);
  return { ...document, layers };
}

/** A copy of `layerId` just above it, made active. */
export function duplicateLayer(document: DocumentData, layerId: string): DocumentData {
  const index = document.layers.findIndex((layer) => layer.id === layerId);
  const layer = document.layers[index];
  if (!layer) {
    return document;
  }
  const copy: Layer = { ...layer, id: nextLayerId(document, layer.kind), name: `${layer.name} copy` };
  return { ...document, layers: document.layers.toSpliced(index + 1, 0, copy), activeLayerId: copy.id };
}
