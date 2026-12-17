import { imageGridSize, srgbToLinear } from "../imageField.ts";
import type { ImageRaster } from "../imageField.ts";

/** Pixels that zones are found at, per cell of the picture's grid. */
export const PIXELS_PER_CELL = 6;

/** A picture scaled for finding zones, with texture evened out and edges kept. Plain data, so it can go to a worker. */
export interface ZonePicture {
  readonly width: number;
  readonly height: number;
  /** Cells along the picture's longer side. */
  readonly detail: number;
  /** CIELAB lightness (0 to 100), green to red, and blue to yellow. */
  readonly lab: readonly [Float64Array, Float64Array, Float64Array];
  /** 1 where the picture is there, 0 where it is transparent. */
  readonly opaque: Uint8Array;
}

function linearToSrgb(v: number): number {
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}

function labCurve(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/** Scale `image` for `detail`, averaging pixels over white paper, and even out its texture. */
export function prepareZonePicture(image: ImageRaster, detail: number): ZonePicture {
  const { cols: width, rows: height } = imageGridSize(image, detail * PIXELS_PER_CELL);
  const lab = [0, 1, 2].map(() => new Float64Array(width * height)) as [Float64Array, Float64Array, Float64Array];
  const opaque = new Uint8Array(width * height);
  const byte = (i: number, channel: number): number =>
    image.rgb ? image.rgb[i * 3 + channel]! : linearToSrgb(1 - image.darkness[i]!);

  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * image.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * image.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
      const sums = [0, 0, 0];
      let alphas = 0;
      for (let v = y0; v < y1; v++) {
        for (let u = x0; u < x1; u++) {
          const i = v * image.width + u;
          const alpha = image.alpha[i]!;
          alphas += alpha;
          for (let c = 0; c < 3; c++) {
            sums[c]! += 255 + alpha * (byte(i, c) - 255);
          }
        }
      }
      const count = (x1 - x0) * (y1 - y0);
      const [r, g, b] = sums.map((sum) => srgbToLinear(sum / count)) as [number, number, number];
      const fx = labCurve((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
      const fy = labCurve(0.2126 * r + 0.7152 * g + 0.0722 * b);
      const fz = labCurve((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
      const i = y * width + x;
      lab[0][i] = 116 * fy - 16;
      lab[1][i] = 500 * (fx - fy);
      lab[2][i] = 200 * (fy - fz);
      opaque[i] = alphas / count >= 0.5 ? 1 : 0;
    }
  }
  evenOutTexture(lab, width, height);
  return { width, height, detail, lab, opaque };
}

const ROUNDS = 4;
const RADIUS = 4;
/** Colour distance within which pixels count as alike. */
const LIKE = 9;
/** Entries of the likeness table per unit of squared colour distance. */
const PER_UNIT = 64;

/** Bilateral filter, a few times: each pixel becomes the average of the ones nearby that look like it. */
function evenOutTexture([L, A, B]: ZonePicture["lab"], width: number, height: number): void {
  const side = 2 * RADIUS + 1;
  const nearness = Float64Array.from({ length: side * side }, (_, i) =>
    Math.exp(-(((i % side) - RADIUS) ** 2 + (Math.floor(i / side) - RADIUS) ** 2) / RADIUS ** 2),
  );
  // Looking likeness up is far quicker than working it out; past the end of the table it is next to nothing.
  const likeness = Float64Array.from({ length: 40 * LIKE * LIKE * PER_UNIT }, (_, i) =>
    Math.exp(-(i + 0.5) / PER_UNIT / (2 * LIKE * LIKE)),
  );
  for (let round = 0; round < ROUNDS; round++) {
    const fromL = L.slice();
    const fromA = A.slice();
    const fromB = B.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        let weights = 0;
        let l = 0;
        let a = 0;
        let b = 0;
        for (let v = Math.max(0, y - RADIUS); v <= Math.min(height - 1, y + RADIUS); v++) {
          for (let u = Math.max(0, x - RADIUS); u <= Math.min(width - 1, x + RADIUS); u++) {
            const j = v * width + u;
            const dl = fromL[j]! - fromL[i]!;
            const da = fromA[j]! - fromA[i]!;
            const db = fromB[j]! - fromB[i]!;
            const entry = ((dl * dl + da * da + db * db) * PER_UNIT) | 0;
            if (entry >= likeness.length) {
              continue;
            }
            const weight = likeness[entry]! * nearness[(v - y + RADIUS) * side + u - x + RADIUS]!;
            weights += weight;
            l += weight * fromL[j]!;
            a += weight * fromA[j]!;
            b += weight * fromB[j]!;
          }
        }
        L[i] = l / weights;
        A[i] = a / weights;
        B[i] = b / weights;
      }
    }
  }
}
