import { buildKnotGeometry, exportToSvg, fitRibbonWidth, rgbaToImageRaster, solveKnot } from "../../src/core/index.ts";
import type { HalfEdgeMesh, ImageRaster, Vec2 } from "../../src/core/index.ts";
import { sampleInkField } from "../../src/core/generators/imageField.ts";
import type { ImageToneOptions, InkField } from "../../src/core/generators/imageField.ts";

/** World units per grid cell. */
export const CELL = 50;

export async function loadRaster(path: string, size = 640): Promise<ImageRaster> {
  const [w, h] = (await Bun.$`magick ${path} -resize ${size}x${size} -format "%w %h" info:`.text()).trim().split(" ").map(Number);
  const rgba = new Uint8Array(await Bun.$`magick ${path} -resize ${size}x${size} -colorspace sRGB -depth 8 rgba:-`.arrayBuffer());
  return rgbaToImageRaster(rgba, w!, h!);
}

export interface Field extends InkField {
  /** Ink at a point in cell units, 0 outside. */
  at(x: number, y: number): number;
}

export function fieldOf(image: ImageRaster, detail: number, tone: ImageToneOptions): Field {
  const f = sampleInkField(image, detail, tone);
  return {
    ...f,
    at: (x, y) => (x < 0 || y < 0 || x >= f.cols || y >= f.rows ? 0 : f.ink[Math.floor(y) * f.cols + Math.floor(x)]!),
  };
}

export const toWorld = (f: InkField, p: Vec2): Vec2 => ({ x: (p.x - f.cols / 2) * CELL, y: (p.y - f.rows / 2) * CELL });
export const toCell = (f: InkField, p: Vec2): Vec2 => ({ x: p.x / CELL + f.cols / 2, y: p.y / CELL + f.rows / 2 });

/** Strand length per area around each face: the chords that join consecutive edge midpoints. */
export function strandDensity(mesh: HalfEdgeMesh): { density: Map<string, number>; area: Map<string, number> } {
  const density = new Map<string, number>();
  const area = new Map<string, number>();
  for (const face of mesh.getFaces()) {
    const v = mesh.getFaceVertices(face.id);
    let a = 0;
    let chords = 0;
    v.forEach((p, i) => {
      const q = v[(i + 1) % v.length]!;
      const r = v[(i + 2) % v.length]!;
      a += (p.x * q.y - p.y * q.x) / 2;
      chords += Math.hypot(r.x - p.x, r.y - p.y) / 2;
    });
    density.set(face.id, chords / Math.abs(a));
    area.set(face.id, Math.abs(a));
  }
  return { density, area };
}

/**
 * Halftone by ribbon width: give every crossing the width whose coverage matches the ink around it.
 * Returns the base ribbon width the painted scales refer to.
 */
export function paintWidths(mesh: HalfEdgeMesh, field: Field, { min = 0.06, max = 0.42, gamma = 1, bold = (_: string): boolean => false } = {}): number {
  const { density, area } = strandDensity(mesh);
  const wanted = new Map<string, number>();
  for (const edge of mesh.getEdges()) {
    const he = mesh.getHalfEdge(edge.halfEdge)!;
    const faces = [he.face, mesh.getHalfEdge(he.twin)!.face].filter((f) => f !== null);
    const rho = faces.reduce((s, f) => s + density.get(f)!, 0) / faces.length;
    const size = Math.sqrt(faces.reduce((s, f) => s + area.get(f)!, 0) / faces.length);
    const m = toCell(field, mesh.getEdgeMidpoint(edge.id));
    const r = (0.5 * size) / CELL;
    let ink = 0;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) ink += field.at(m.x + (i * r) / 2, m.y + (j * r) / 2) / 25;
    const covered = Math.min(0.97, ink ** gamma);
    const width = (2 * (1 - Math.sqrt(1 - covered))) / rho;
    wanted.set(edge.id, bold(edge.id) ? max * size : Math.min(max * size, Math.max(min * size, width)));
  }
  const sorted = [...wanted.values()].sort((a, b) => a - b);
  const base = Math.sqrt(sorted[Math.floor(sorted.length * 0.01)]! * sorted[Math.floor(sorted.length * 0.99)]!);
  for (const [id, w] of wanted) {
    const s = Math.min(3, Math.max(0.25, w / base));
    mesh.setEdgeWidthScales(id, [s, s, s, s]);
  }
  return base;
}

export interface Render {
  readonly svg: string;
  readonly faces: number;
  readonly crossings: number;
  readonly loops: number;
  /** Widest ribbon that clears everything, over the one drawn: below 1 something touches. */
  readonly room: number;
}

/** SVG of the solved knot, with the image's rectangle as its view box so results line up. */
export function render(mesh: HalfEdgeMesh, field: InkField, ribbonWidth: number, gap = 2.5, extra = {}, measure = true): Render {
  const topology = solveKnot(mesh);
  const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth, crossingGap: gap, ...extra });
  const raw = exportToSvg(geometry, { strokeColor: "#111111", backgroundColor: "#ffffff", ribbonStroke: { ribbonStyle: "solid" } });
  const w = field.cols * CELL;
  const h = field.rows * CELL;
  const svg = raw
    .replace(/viewBox="[^"]*"/, `viewBox="${-w / 2} ${-h / 2} ${w} ${h}"`)
    .replace(/(<svg[^>]*?) width="[^"]*"/, `$1 width="${w}"`)
    .replace(/(<svg[^>]*?) height="[^"]*"/, `$1 height="${h}"`);
  return { svg, faces: mesh.getFaces().length, crossings: topology.crossings.length, loops: topology.strands.length, room: !measure ? NaN : (fitRibbonWidth(mesh, topology, { crossingGap: gap }, { minWidth: 0.01, maxWidth: ribbonWidth * 4 }).ribbonWidth ?? 0) / ribbonWidth };
}

/** Pearson correlation of ink between the source and a render, both blurred by `sigma` cells. */
export async function toneMatch(png: string, image: ImageRaster, tone: ImageToneOptions, field: InkField, sigma: number): Promise<number> {
  const scale = 4;
  const [w, h] = [field.cols * scale, field.rows * scale];
  const bytes = new Uint8Array(
    await Bun.$`magick ${png} -background white -flatten -colorspace gray -resize ${w}x${h}! -depth 8 gray:-`.arrayBuffer(),
  );
  const got = blur(Float64Array.from(bytes, (b) => 1 - b / 255), w, h, sigma * scale);
  const src = sampleInkField(image, Math.max(w, h), tone);
  const want = blur(Float64Array.from({ length: w * h }, (_, i) => src.ink[Math.min(src.rows - 1, Math.floor(i / w)) * src.cols + Math.min(src.cols - 1, i % w)]!), w, h, sigma * scale);
  const mean = (a: Float64Array): number => a.reduce((s, x) => s + x, 0) / a.length;
  const [mg, mw] = [mean(got), mean(want)];
  let [sxy, sxx, syy] = [0, 0, 0];
  got.forEach((g, i) => {
    sxy += (g - mg) * (want[i]! - mw);
    sxx += (g - mg) ** 2;
    syy += (want[i]! - mw) ** 2;
  });
  return sxy / Math.sqrt(sxx * syy);
}

export function blur(a: Float64Array, w: number, h: number, sigma: number): Float64Array {
  const r = Math.ceil(sigma * 3);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const pass = (src: Float64Array, dx: number, dy: number): Float64Array =>
    src.map((_, i) => {
      const x = i % w;
      const y = Math.floor(i / w);
      let [s, t] = [0, 0];
      for (let d = -r; d <= r; d++) {
        const X = x + d * dx;
        const Y = y + d * dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h) {
          s += src[Y * w + X]! * k[d + r]!;
          t += k[d + r]!;
        }
      }
      return s / t;
    });
  return pass(pass(a, 1, 0), 0, 1);
}
