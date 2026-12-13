import { deserializeProject, serializeProject } from "../export/index.ts";
import type { ProjectData } from "../export/index.ts";
import { createDocument, createKnotLayer, getActiveLayer, getEditedKnotLayer, withLayerProject } from "./layers.ts";
import { DOCUMENT_SCHEMA_VERSION } from "./types.ts";
import type { DocumentAsset, DocumentAssets, DocumentData, ImageLayer, Layer } from "./types.ts";

export interface DocumentFile {
  readonly document: DocumentData;
  /** Pictures embedded in the file, by asset id. Empty when the file carries none. */
  readonly assets: DocumentAssets;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  return value;
}

function requireSize(value: unknown, label: string): number {
  const size = requireNumber(value, label);
  if (size <= 0) {
    throw new Error(`${label} must be above 0`);
  }
  return size;
}

function validateLayer(raw: unknown, label: string): Layer {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be an object`);
  }
  const opacity = raw.opacity === undefined ? 1 : requireNumber(raw.opacity, `${label}.opacity`);
  if (opacity < 0 || opacity > 1) {
    throw new Error(`${label}.opacity must be between 0 and 1`);
  }
  if (raw.visible !== undefined && typeof raw.visible !== "boolean") {
    throw new Error(`${label}.visible must be a boolean`);
  }
  const base = {
    id: requireString(raw.id, `${label}.id`),
    name: requireString(raw.name, `${label}.name`),
    visible: raw.visible !== false,
    opacity,
  };
  if (raw.kind === "knot") {
    try {
      return { ...base, kind: "knot", project: deserializeProject(raw.project) };
    } catch (err) {
      throw new Error(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (raw.kind === "image") {
    const image: ImageLayer = {
      ...base,
      kind: "image",
      assetId: requireString(raw.assetId, `${label}.assetId`),
      x: requireNumber(raw.x, `${label}.x`),
      y: requireNumber(raw.y, `${label}.y`),
      width: requireSize(raw.width, `${label}.width`),
      height: requireSize(raw.height, `${label}.height`),
      rotation: raw.rotation === undefined ? 0 : requireNumber(raw.rotation, `${label}.rotation`),
    };
    return image;
  }
  throw new Error(`${label}.kind must be "knot" or "image", received ${String(raw.kind)}`);
}

function validateAssets(raw: unknown): DocumentAssets {
  if (raw === undefined) {
    return {};
  }
  if (!isPlainObject(raw)) {
    throw new Error("assets must be an object");
  }
  const assets: Record<string, DocumentAsset> = {};
  for (const [id, asset] of Object.entries(raw)) {
    if (!isPlainObject(asset)) {
      throw new Error(`assets.${id} must be an object`);
    }
    const dataUrl = requireString(asset.dataUrl, `assets.${id}.dataUrl`);
    if (!dataUrl.startsWith("data:image/")) {
      throw new Error(`assets.${id}.dataUrl must be an image data URL`);
    }
    assets[id] = { name: requireString(asset.name, `assets.${id}.name`), dataUrl };
  }
  return assets;
}

function validateDocument(raw: Record<string, unknown>): DocumentData {
  if (!Array.isArray(raw.layers)) {
    throw new Error("layers must be an array");
  }
  const ids = new Set<string>();
  const layers = raw.layers.map((item, i) => {
    const layer = validateLayer(item, `layers[${i}]`);
    if (ids.has(layer.id)) {
      throw new Error(`Duplicate layer id "${layer.id}"`);
    }
    ids.add(layer.id);
    return layer;
  });
  if (!layers.some((layer) => layer.kind === "knot")) {
    throw new Error("A document needs at least one knot layer");
  }
  const activeLayerId = requireString(raw.activeLayerId, "activeLayerId");
  if (!ids.has(activeLayerId)) {
    throw new Error(`activeLayerId names unknown layer "${activeLayerId}"`);
  }
  const document: DocumentData = { version: DOCUMENT_SCHEMA_VERSION, layers, activeLayerId };
  // One background for the whole document: the bottom knot layer's wins.
  const bottom = layers.find((layer) => layer.kind === "knot")!;
  return withLayerProject(document, bottom.id, bottom.project);
}

/**
 * Parse and strictly validate a saved document. A single-knot project file from before layers
 * (schema 1 or 2) loads as a document with one layer.
 */
export function deserializeDocument(raw: string | unknown): DocumentFile {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Invalid project JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!isPlainObject(parsed)) {
    throw new Error("Project root must be an object");
  }
  if (parsed.version === 1 || parsed.version === 2) {
    return { document: createDocument(deserializeProject(parsed)), assets: {} };
  }
  if (parsed.version !== DOCUMENT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported project schema version: ${String(parsed.version)} (expected 1, 2 or ${DOCUMENT_SCHEMA_VERSION})`,
    );
  }
  return { document: validateDocument(parsed), assets: validateAssets(parsed.assets) };
}

/** The knot that edits would go to in a saved document or single-knot project file, for stamping it. */
export function deserializeProjectFile(raw: string | unknown): ProjectData {
  return getEditedKnotLayer(deserializeDocument(raw).document).project;
}

/**
 * Validate and serialize `document`, embedding those of `assets` that one of its image layers uses.
 * A lone knot layer with nothing set on it is written as a single-knot project file, which older versions open.
 */
export function serializeDocument(document: DocumentData, assets: DocumentAssets = {}): string {
  const [only] = document.layers;
  if (document.layers.length === 1 && only?.kind === "knot") {
    const fresh = createKnotLayer(only.project);
    if (only.name === fresh.name && only.visible && only.opacity === 1) {
      return serializeProject(only.project);
    }
  }
  const validated = validateDocument({ ...document });
  const used: Record<string, DocumentAsset> = {};
  for (const layer of validated.layers) {
    const asset = layer.kind === "image" ? assets[layer.assetId] : undefined;
    if (layer.kind === "image" && asset) {
      used[layer.assetId] = asset;
    }
  }
  const activeLayerId = getActiveLayer(validated).id;
  const file = { ...validated, activeLayerId, ...(Object.keys(used).length > 0 ? { assets: used } : {}) };
  return JSON.stringify(file, null, 2);
}
