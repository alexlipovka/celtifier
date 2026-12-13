import { rgbaToImageRaster } from "../core/index.ts";
import type { EncodedImage } from "./layerActions.ts";
import type { DecodedPicture } from "./imageAssetStore.ts";

/** Ample for the generator's grid, and small enough to resample on every live update. */
const MAX_RASTER_SIDE = 512;
/** Sharp enough on the canvas without holding a full-size photo in memory or in the project file. */
const MAX_PICTURE_SIDE = 1600;

function drawScaled(bitmap: ImageBitmap | HTMLImageElement, maxSide: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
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

/** Decode a stored picture for drawing, with a reduced copy of its pixels for the Image generator. */
export function decodePicture(dataUrl: string): Promise<DecodedPicture> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined") {
      reject(new Error("No picture decoder here"));
      return;
    }
    const picture = new Image();
    picture.onload = () => {
      try {
        const { canvas, context } = drawScaled(picture, MAX_RASTER_SIDE);
        const { width, height } = canvas;
        resolve({ picture, raster: rgbaToImageRaster(context.getImageData(0, 0, width, height).data, width, height) });
      } catch (err) {
        reject(err);
      }
    };
    picture.onerror = () => reject(new Error("Could not decode the picture"));
    picture.src = dataUrl;
  });
}

/** Read an image file as a picture for an image layer, reduced to at most `MAX_PICTURE_SIDE` a side. */
export async function encodeImageFile(file: File): Promise<EncodedImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Could not read that file as an image");
  }
  try {
    const { canvas } = drawScaled(bitmap, MAX_PICTURE_SIDE);
    // Browsers that cannot write WebP fall back to PNG by themselves.
    return { name: file.name, dataUrl: canvas.toDataURL("image/webp", 0.9), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}
