import { assertPositiveFinite, assertPositiveInt } from "./validation.ts";

/** Per-pixel darkness (0 white to 1 black, linear light) and opacity. */
export interface ImageRaster {
  readonly width: number;
  readonly height: number;
  readonly darkness: Float32Array;
  readonly alpha: Float32Array;
  /** Red, green and blue bytes of each pixel. Without it the picture counts as grey. */
  readonly rgb?: Uint8Array;
}

export interface ImageToneOptions {
  /** Added to the image's lightness, -1 to 1. */
  readonly brightness?: number;
  readonly contrast?: number;
  readonly invert?: boolean;
  /** Ink at or below this counts as empty background. */
  readonly background?: number;
}

/** Wanted ink per grid cell, 0 to 1, with background cells at exactly 0. */
export interface InkField {
  readonly cols: number;
  readonly rows: number;
  readonly ink: Float64Array;
}

export const DEFAULT_IMAGE_TONE: Required<ImageToneOptions> = {
  brightness: 0,
  contrast: 1,
  invert: false,
  background: 0.03,
};

export function srgbToLinear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const LINEAR_BY_BYTE = Float64Array.from({ length: 256 }, (_, byte) => srgbToLinear(byte));

/** Convert non-premultiplied 8-bit sRGB RGBA pixels (canvas `ImageData`) to an `ImageRaster`. */
export function rgbaToImageRaster(rgba: ArrayLike<number>, width: number, height: number): ImageRaster {
  assertPositiveInt(width, "width");
  assertPositiveInt(height, "height");
  const count = width * height;
  if (rgba.length !== count * 4) {
    throw new Error(`Expected ${count * 4} RGBA bytes for ${width} x ${height}, received ${rgba.length}`);
  }
  const darkness = new Float32Array(count);
  const alpha = new Float32Array(count);
  const rgb = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const luminance =
      0.2126 * LINEAR_BY_BYTE[rgba[i * 4]!]! +
      0.7152 * LINEAR_BY_BYTE[rgba[i * 4 + 1]!]! +
      0.0722 * LINEAR_BY_BYTE[rgba[i * 4 + 2]!]!;
    darkness[i] = 1 - luminance;
    alpha[i] = rgba[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) {
      rgb[i * 3 + c] = rgba[i * 4 + c]!;
    }
  }
  return { width, height, darkness, alpha, rgb };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function imageGridSize(image: Pick<ImageRaster, "width" | "height">, detail: number): { cols: number; rows: number } {
  const longest = Math.max(image.width, image.height);
  return {
    cols: Math.max(1, Math.round((detail * image.width) / longest)),
    rows: Math.max(1, Math.round((detail * image.height) / longest)),
  };
}

/** World width and height of `image` when its longer side measures `size`. */
export function imageWorldSize(image: Pick<ImageRaster, "width" | "height">, size: number): { width: number; height: number } {
  const scale = size / Math.max(image.width, image.height);
  return { width: image.width * scale, height: image.height * scale };
}

/** Average `raster` into a grid with `detail` cells along its longer side, then apply the tone controls. */
export function sampleInkField(raster: ImageRaster, detail: number, tone: ImageToneOptions = {}): InkField {
  assertPositiveInt(detail, "detail");
  const { brightness, contrast, invert, background } = { ...DEFAULT_IMAGE_TONE, ...tone };
  assertPositiveFinite(contrast, "contrast");
  const { cols, rows } = imageGridSize(raster, detail);
  const ink = new Float64Array(cols * rows);

  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor((row * raster.height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * raster.height) / rows));
    for (let col = 0; col < cols; col++) {
      const x0 = Math.floor((col * raster.width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * raster.width) / cols));
      let darkness = 0;
      let alpha = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * raster.width + x;
          darkness += raster.darkness[i]! * raster.alpha[i]!;
          alpha += raster.alpha[i]!;
        }
      }
      if (alpha === 0) {
        continue;
      }
      const mean = darkness / alpha;
      const toned = clamp01(((invert ? 1 - mean : mean) - 0.5) * contrast + 0.5 - brightness);
      const value = toned * (alpha / ((x1 - x0) * (y1 - y0)));
      ink[row * cols + col] = value <= background ? 0 : value;
    }
  }
  return { cols, rows, ink };
}

/**
 * Serpentine Floyd-Steinberg dithering of `field` to one bit per cell. Background cells stay empty and
 * discard the error they receive, so dots never leak past the subject's outline.
 */
export function ditherFloydSteinberg(field: InkField): Uint8Array {
  const { cols, rows, ink } = field;
  const values = Float64Array.from(ink);
  const out = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    const dir = row % 2 === 0 ? 1 : -1;
    for (let step = 0; step < cols; step++) {
      const col = dir === 1 ? step : cols - 1 - step;
      const i = row * cols + col;
      if (ink[i] === 0) {
        continue;
      }
      const on = values[i]! >= 0.5 ? 1 : 0;
      out[i] = on;
      const error = values[i]! - on;
      const spread = (dx: number, dy: number, weight: number): void => {
        const x = col + dx * dir;
        const y = row + dy;
        if (x >= 0 && x < cols && y < rows) {
          values[y * cols + x]! += error * weight;
        }
      };
      spread(1, 0, 7 / 16);
      spread(-1, 1, 3 / 16);
      spread(0, 1, 5 / 16);
      spread(1, 1, 1 / 16);
    }
  }
  return out;
}
