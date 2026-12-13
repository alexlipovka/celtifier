import { findLayer } from "../core/index.ts";
import type { ImageRaster, ProjectData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";

/** An image layer as the Image generator reads it. */
export interface ReferenceImage {
  /** Id of the image layer. */
  readonly id: string;
  readonly name: string;
  /** Proportions of the picture; for a layer, its world size. */
  readonly width: number;
  readonly height: number;
  readonly raster: ImageRaster;
  /** Where the layer's centre is and how it is turned; the origin and unturned when left out. */
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
}

/** The image layer `layerId` for the Image generator, or null while its picture is missing or still decoding. */
export function getReferenceImage(ctx: EditorContext, layerId: string | null): ReferenceImage | null {
  const layer = layerId === null ? null : findLayer(ctx.doc.getState().document, layerId);
  if (layer?.kind !== "image") {
    return null;
  }
  const raster = ctx.assets.getState().assets[layer.assetId]?.raster;
  const { id, name, width, height, x, y, rotation } = layer;
  return raster ? { id, name, width, height, raster, x, y, rotation } : null;
}

/** World-space size of the image layer a mesh was generated over. */
export interface ImagePlacement {
  /** Id of the image layer. */
  readonly imageId: string;
  readonly width: number;
  readonly height: number;
}

/** The image layer `project` was generated over and its size then, or null when it was not generated from an image. */
export function getImagePlacement(project: ProjectData): ImagePlacement | null {
  if (project.generator?.kind !== "image") {
    return null;
  }
  const { imageId, width, height } = project.generator.options ?? {};
  return typeof imageId === "string" && typeof width === "number" && typeof height === "number"
    ? { imageId, width, height }
    : null;
}
