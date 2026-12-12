import type { ImageRaster, ProjectData } from "../core/index.ts";

/** An image opened in this session, as a source for the Image generator and a backdrop on the canvas. */
export interface ReferenceImage {
  readonly id: string;
  readonly name: string;
  /** Pixel size of the file; the raster's own size is reduced and rounded. */
  readonly width: number;
  readonly height: number;
  readonly raster: ImageRaster;
  readonly picture: CanvasImageSource;
}

/** World-space size of the image behind a generated mesh; it is centered on the world origin. */
export interface ImagePlacement {
  readonly imageId: string;
  readonly width: number;
  readonly height: number;
}

/** Where the source image sits behind `project`, or null when it was not generated from an image. */
export function getImagePlacement(project: ProjectData): ImagePlacement | null {
  if (project.generator?.kind !== "image") {
    return null;
  }
  const { imageId, width, height } = project.generator.options ?? {};
  return typeof imageId === "string" && typeof width === "number" && typeof height === "number"
    ? { imageId, width, height }
    : null;
}
