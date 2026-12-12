import { describe, expect, test } from "bun:test";
import { solveKnot } from "../../knot/index.ts";
import { IMAGE_MESH_STYLES, MAX_IMAGE_CELLS, generateImageMesh, imageGridSize, maxImageDetail, rgbaToImageRaster } from "../index.ts";
import type { ImageRaster } from "../index.ts";
import { delaunayFaces } from "../delaunayFaces.ts";
import { ditherFloydSteinberg, sampleInkField } from "../imageField.ts";

/** Opaque raster whose darkness at each pixel is `darkness(x, y)`. */
function raster(width: number, height: number, darkness: (x: number, y: number) => number): ImageRaster {
  return {
    width,
    height,
    darkness: Float32Array.from({ length: width * height }, (_, i) => darkness(i % width, Math.floor(i / width))),
    alpha: new Float32Array(width * height).fill(1),
  };
}

const sum = (values: ArrayLike<number>): number => Array.from(values).reduce((a, b) => a + b, 0);

describe("rgbaToImageRaster", () => {
  test("measures darkness in linear light and keeps opacity separate", () => {
    const { darkness, alpha } = rgbaToImageRaster([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 51], 3, 1);
    expect(darkness[0]).toBeCloseTo(1, 6);
    expect(darkness[1]).toBeCloseTo(0, 6);
    // sRGB 128 is about 21.6% linear light, not 50%.
    expect(darkness[2]).toBeCloseTo(0.784, 3);
    expect(alpha[2]).toBeCloseTo(0.2, 6);
  });

  test("rejects a pixel buffer of the wrong size", () => {
    expect(() => rgbaToImageRaster([0, 0, 0, 255], 2, 1)).toThrow("Expected 8 RGBA bytes");
  });
});

describe("sampleInkField", () => {
  test("keeps the aspect ratio and averages pixels per cell", () => {
    const field = sampleInkField(raster(80, 40, (x) => (x % 2 === 0 ? 1 : 0)), 8);
    expect([field.cols, field.rows]).toEqual([8, 4]);
    expect([...field.ink].every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
  });

  test("transparent pixels stay empty even when inverted", () => {
    const image = raster(8, 8, () => 0);
    image.alpha.fill(0, 0, 32);
    const { ink } = sampleInkField(image, 8, { invert: true });
    expect(sum(ink.slice(0, 32))).toBe(0);
    expect(sum(ink.slice(32))).toBe(32);
  });

  test("background cutoff empties light cells; brightness lightens", () => {
    const image = raster(8, 8, (x) => (x < 4 ? 0.2 : 0.8));
    expect(sum(sampleInkField(image, 8, { background: 0.3 }).ink)).toBeCloseTo(32 * 0.8, 4);
    expect(sampleInkField(image, 8, { brightness: 0.1 }).ink[7]).toBeCloseTo(0.7, 5);
  });
});

describe("ditherFloydSteinberg", () => {
  test.each([0.25, 0.5, 0.75])("keeps the average tone of a flat %p field", (tone) => {
    const dots = ditherFloydSteinberg({ cols: 40, rows: 40, ink: new Float64Array(1600).fill(tone) });
    expect(Math.abs(sum(dots) / 1600 - tone)).toBeLessThan(0.02);
  });

  test("never puts a dot on the background", () => {
    const ink = Float64Array.from({ length: 400 }, (_, i) => (i % 20 < 10 ? 0.49 : 0));
    const dots = ditherFloydSteinberg({ cols: 20, rows: 20, ink });
    expect(sum(dots)).toBeGreaterThan(0);
    expect([...dots].every((on, i) => on === 0 || i % 20 < 10)).toBe(true);
  });
});

describe("delaunayFaces", () => {
  test("joins lattice points into squares and leaves other points as triangles", () => {
    const lattice = Array.from({ length: 12 }, (_, i) => ({ x: i % 4, y: Math.floor(i / 4) }));
    const squares = delaunayFaces(lattice);
    expect(squares).toHaveLength(6);
    expect(squares.every((f) => f.length === 4)).toBe(true);

    const withApex = delaunayFaces([...lattice, { x: 1.5, y: 3.2 }]);
    expect(withApex.filter((f) => f.length === 4)).toHaveLength(6);
    expect(withApex.some((f) => f.length === 3)).toBe(true);
  });

  test("gives no faces for too few or collinear points", () => {
    expect(delaunayFaces([])).toEqual([]);
    expect(delaunayFaces([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }])).toEqual([]);
  });
});

describe("generateImageMesh", () => {
  const ramp = raster(96, 96, (x) => 0.1 + (0.9 * x) / 95);
  const leftShare = (style: (typeof IMAGE_MESH_STYLES)[number]): number => {
    const mesh = generateImageMesh(ramp, { style, detail: 32, width: 32, height: 32 });
    const left = mesh.getFaces().filter((f) => mesh.getFaceCentroid(f.id).x < 0).length;
    return left / mesh.getFaces().length;
  };

  test.each([...IMAGE_MESH_STYLES])("%s: solvable, repeatable, and denser where the image is darker", (style) => {
    const options = { style, detail: 32, width: 320, height: 320 };
    const mesh = generateImageMesh(ramp, options);
    expect(solveKnot(mesh).crossings.length).toBeGreaterThan(100);
    expect(generateImageMesh(ramp, options).getVertices()).toEqual(mesh.getVertices());
    expect(leftShare(style)).toBeLessThan(0.35);
  });

  test("rings: a black image fills the grid, and an even 50% tone gives separate loops", () => {
    expect(generateImageMesh(raster(8, 8, () => 1), { style: "rings", detail: 8 }).getFaces()).toHaveLength(64);
    const topology = solveKnot(generateImageMesh(raster(8, 8, () => 0.5), { style: "rings", detail: 8 }));
    expect(topology.crossings).toHaveLength(0);
    expect(topology.loopCount).toBe(32);
  });

  test.each(["dots", "stipple"] as const)("%s: does not bridge a gap between two shapes", (style) => {
    const image = raster(90, 90, (x) => (x < 30 || x >= 60 ? 0.8 : 0));
    const mesh = generateImageMesh(image, { style, detail: 30, width: 30, height: 30 });
    const centers = mesh.getFaces().map((f) => mesh.getFaceCentroid(f.id).x);
    expect(centers.some((x) => x < -5)).toBe(true);
    expect(centers.some((x) => x > 5)).toBe(true);
    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(a.x < 0).toBe(b.x < 0);
    }
  });

  test.each([...IMAGE_MESH_STYLES])("%s: the darkest image at full detail stays near the face budget", (style) => {
    for (const image of [raster(60, 60, () => 1), raster(90, 30, () => 1)]) {
      const mesh = generateImageMesh(image, { style, detail: maxImageDetail(image) });
      expect(mesh.getFaces().length).toBeLessThanOrEqual(4000);
    }
  });

  test.each([[60, 60], [300, 200], [100, 400], [512, 1], [1, 1]])("%i x %i: the highest detail just fits the cell budget", (width, height) => {
    const cells = (detail: number): number => {
      const { cols, rows } = imageGridSize({ width, height }, detail);
      return cols * rows;
    };
    const max = maxImageDetail({ width, height });
    expect(cells(max)).toBeLessThanOrEqual(MAX_IMAGE_CELLS);
    expect(cells(max + 1)).toBeGreaterThan(MAX_IMAGE_CELLS);
  });

  test.each([8, 10, 13])("detail %i: the mesh spans exactly the requested size", (detail) => {
    const mesh = generateImageMesh(raster(30, 20, () => 1), { style: "rings", detail, width: 300, height: 200 });
    expect(Math.max(...mesh.getVertices().map((v) => v.x))).toBeCloseTo(150, 6);
    expect(Math.max(...mesh.getVertices().map((v) => v.y))).toBeCloseTo(100, 6);
  });

  test("centers the image, not the mesh, on the origin", () => {
    const image = raster(8, 8, (x) => (x < 4 ? 1 : 0));
    const xs = generateImageMesh(image, { style: "rings", detail: 8, width: 8, height: 8 }).getVertices().map((v) => v.x);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-4, 0]);
  });

  test("a draft stipple keeps the same number of points", () => {
    const options = { style: "stipple", detail: 32 } as const;
    const draft = generateImageMesh(ramp, { ...options, draft: true }).getVertices().length;
    const final = generateImageMesh(ramp, options).getVertices().length;
    expect(Math.abs(draft - final)).toBeLessThan(final * 0.1);
  });

  test("rejects blank images and bad options", () => {
    for (const style of IMAGE_MESH_STYLES) {
      expect(() => generateImageMesh(raster(8, 8, () => 0), { style, detail: 8 })).toThrow("too light");
    }
    expect(() => generateImageMesh(ramp, { style: "rings", detail: maxImageDetail(ramp) + 1 })).toThrow("detail");
    expect(() => generateImageMesh(ramp, { style: "nope" as never, detail: 8 })).toThrow("Invalid image style");
  });
});
