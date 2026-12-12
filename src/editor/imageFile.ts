import { rgbaToImageRaster } from "../core/index.ts";
import type { ReferenceImage } from "./referenceImage.ts";

/** Ample for the generator's grid, and small enough to resample on every live update. */
const MAX_RASTER_SIDE = 512;
/** Sharp enough for the canvas backdrop without holding a full-size photo in memory. */
const MAX_PICTURE_SIDE = 1600;

function drawScaled(bitmap: ImageBitmap, maxSide: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not create a canvas to read the image");
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

/** Decode an image file in the browser; the file never leaves the device. */
export async function loadReferenceImage(file: File): Promise<ReferenceImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Could not read that file as an image");
  }
  try {
    const { canvas, context } = drawScaled(bitmap, MAX_RASTER_SIDE);
    const { width, height } = canvas;
    return {
      id: `image-${Date.now().toString(36)}`,
      name: file.name,
      width: bitmap.width,
      height: bitmap.height,
      raster: rgbaToImageRaster(context.getImageData(0, 0, width, height).data, width, height),
      picture: drawScaled(bitmap, MAX_PICTURE_SIDE).canvas,
    };
  } finally {
    bitmap.close();
  }
}
