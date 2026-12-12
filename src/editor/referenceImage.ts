import type { ImageRaster, ProjectData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";

/** An image opened in this session, as a source for the Image generator and a backdrop on the canvas. */
export interface ReferenceImage {
  readonly id: string;
  readonly name: string;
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

/**
 * Zoom the camera whenever a mesh changes size but keeps its image (other options, undo, redo), so the
 * image stays put on screen. Returns a function that stops it.
 */
export function keepImageInPlace(ctx: EditorContext): () => void {
  return ctx.doc.subscribe(({ project }, { project: previousProject }) => {
    if (project.generator === previousProject.generator) {
      return;
    }
    const next = getImagePlacement(project);
    const previous = getImagePlacement(previousProject);
    if (next === null || previous === null || next.imageId !== previous.imageId) {
      return;
    }
    const scale = Math.max(previous.width, previous.height) / Math.max(next.width, next.height);
    if (scale !== 1) {
      const { camera, setCamera } = ctx.transient.getState();
      setCamera({ ...camera, zoom: camera.zoom * scale });
    }
  });
}
