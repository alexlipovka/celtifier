import { dist, isConvexPolygon, signedArea } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { delaunayFaces } from "./delaunayFaces.ts";
import { ditherFloydSteinberg, imageGridSize, imageWorldSize, sampleInkField } from "./imageField.ts";
import type { ImageRaster, ImageToneOptions, InkField } from "./imageField.ts";
import { stippleField } from "./stipple.ts";
import { assertPositiveFinite, assertPositiveInt } from "./validation.ts";

/**
 * How dithered ink becomes faces: `rings` makes each dot a square cell, `dots` joins the dots as
 * vertices, and `stipple` joins evenly relaxed points instead.
 */
export type ImageMeshStyle = "rings" | "dots" | "stipple";

export const IMAGE_MESH_STYLES: readonly ImageMeshStyle[] = ["rings", "dots", "stipple"];

export interface ImageMeshOptions extends ImageToneOptions {
  readonly style: ImageMeshStyle;
  /** Grid cells along the image's longer side. */
  readonly detail: number;
  /** World size the whole image covers. */
  readonly width?: number;
  readonly height?: number;
  /** Trade evenness of `stipple` for speed, for previews while a control is being dragged. */
  readonly draft?: boolean;
}

/** Keeps every style near 4000 faces or fewer, where editing stays responsive. */
export const MAX_IMAGE_CELLS = 3600;
const MIN_IMAGE_DETAIL = 4;
const MAX_STIPPLE_POINTS = 2000;
const STIPPLE_STEPS = 30;
const DRAFT_STIPPLE_STEPS = 6;

const DEFAULT_CELL_SIZE = 50;

/** Largest `detail` whose grid over `image` stays within `MAX_IMAGE_CELLS`. */
export function maxImageDetail(image: Pick<ImageRaster, "width" | "height">): number {
  const aspect = Math.max(image.width, image.height) / Math.min(image.width, image.height);
  let detail = Math.min(MAX_IMAGE_CELLS, Math.ceil(Math.sqrt(MAX_IMAGE_CELLS * aspect)));
  for (;;) {
    const { cols, rows } = imageGridSize(image, detail);
    if (cols * rows <= MAX_IMAGE_CELLS) {
      return detail;
    }
    detail--;
  }
}

/** Keeps the lightest tones sparse but connected. */
const MIN_DOT_DENSITY = 0.04;
/** Area over longest edge squared; an equilateral triangle scores 0.43. */
const SLIVER_RATIO = 0.12;

/** Strand length grows with the square root of point density, so density follows ink squared. */
function pointDensity(field: InkField): InkField {
  return {
    ...field,
    ink: field.ink.map((ink) => (ink === 0 ? 0 : MIN_DOT_DENSITY + (1 - MIN_DOT_DENSITY) * ink * ink)),
  };
}

type WorldSize = ReturnType<typeof imageWorldSize>;

/** Build `faces` over `points` (in cells), placing the middle of the image at the world origin. */
function buildMesh(
  field: InkField,
  points: readonly Vec2[],
  faces: readonly (readonly number[])[],
  { width, height }: WorldSize,
): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const ids = new Map<number, string>();
  for (const face of faces) {
    mesh.addFace(
      face.map((index) => {
        let id = ids.get(index);
        if (id === undefined) {
          const p = points[index]!;
          id = mesh.addVertex({ x: (p.x / field.cols - 0.5) * width, y: (p.y / field.rows - 0.5) * height }).id;
          ids.set(index, id);
        }
        return id;
      }),
    );
  }
  return mesh;
}

function ringMesh(field: InkField, world: WorldSize): HalfEdgeMesh {
  const dots = ditherFloydSteinberg(field);
  const stride = field.cols + 1;
  const points = Array.from({ length: stride * (field.rows + 1) }, (_, i) => ({
    x: i % stride,
    y: Math.floor(i / stride),
  }));
  const faces: number[][] = [];
  dots.forEach((on, i) => {
    if (on) {
      const corner = Math.floor(i / field.cols) * stride + (i % field.cols);
      faces.push([corner, corner + 1, corner + stride + 1, corner + stride]);
    }
  });
  return buildMesh(field, points, faces, world);
}

/** Whether `face` lies over the subject rather than bridging a gap or notch in its outline. */
function coversSubject(field: InkField, corners: readonly Vec2[]): boolean {
  const hasInk = (x: number, y: number): boolean =>
    field.ink[Math.min(field.rows - 1, Math.floor(y)) * field.cols + Math.min(field.cols - 1, Math.floor(x))]! > 0;
  const center = corners.reduce((sum, p) => ({ x: sum.x + p.x, y: sum.y + p.y }), { x: 0, y: 0 });
  if (!hasInk(center.x / corners.length, center.y / corners.length)) {
    return false;
  }
  return corners.every((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    return [0.25, 0.5, 0.75].every((t) => hasInk(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
  });
}

function isSliver(corners: readonly Vec2[]): boolean {
  const longest = Math.max(...corners.map((a, i) => dist(a, corners[(i + 1) % corners.length]!)));
  return Math.abs(signedArea(corners)) < SLIVER_RATIO * longest * longest;
}

/** For each face, how many of its edges are shared with another face in `faces`. */
function countSharedEdges(faces: readonly (readonly number[])[]): number[] {
  const directed = new Set(faces.flatMap((f) => f.map((v, i) => `${v},${f[(i + 1) % f.length]!}`)));
  return faces.map((f) => f.filter((v, i) => directed.has(`${f[(i + 1) % f.length]!},${v}`)).length);
}

/** Drop slivers reachable from the outline, leaving interior ones so no holes open up. */
function peelOutlineSlivers(points: readonly Vec2[], faces: readonly number[][]): number[][] {
  let kept = [...faces];
  for (;;) {
    const shared = countSharedEdges(kept);
    const next = kept.filter((f, i) => shared[i] === f.length || !isSliver(f.map((v) => points[v]!)));
    if (next.length === kept.length) {
      return next;
    }
    kept = next;
  }
}

/** Drop faces with no neighbour, which would show as stray loops. */
function dropLoneFaces(faces: readonly number[][]): number[][] {
  const shared = countSharedEdges(faces);
  return faces.filter((_, i) => shared[i]! > 0);
}

function pointMesh(field: InkField, points: readonly Vec2[], world: WorldSize): HalfEdgeMesh {
  const faces = delaunayFaces(points).filter((face) => {
    const corners = face.map((v) => points[v]!);
    return isConvexPolygon(corners) && coversSubject(field, corners);
  });
  return buildMesh(field, points, dropLoneFaces(peelOutlineSlivers(points, faces)), world);
}

function dotPoints(field: InkField): Vec2[] {
  const points: Vec2[] = [];
  ditherFloydSteinberg(pointDensity(field)).forEach((on, i) => {
    if (on) {
      points.push({ x: (i % field.cols) + 0.5, y: Math.floor(i / field.cols) + 0.5 });
    }
  });
  return points;
}

function stipplePoints(field: InkField, steps: number): Vec2[] {
  const density = pointDensity(field);
  const count = Math.round(density.ink.reduce((sum, d) => sum + d, 0));
  // Relaxed points settle with density near the square root of the weight, hence ink to the fourth.
  const weight = { ...field, ink: density.ink.map((d) => d * d) };
  return count < 3 ? [] : stippleField(weight, Math.min(MAX_STIPPLE_POINTS, count), steps);
}

/**
 * Convert `image` into a knot mesh whose strands are denser where the image is darker. The middle of
 * the image lands on the world origin, so changing the options never shifts the mesh.
 */
export function generateImageMesh(image: ImageRaster, opts: ImageMeshOptions): HalfEdgeMesh {
  if (!IMAGE_MESH_STYLES.includes(opts.style)) {
    throw new Error(`Invalid image style "${String(opts.style)}"`);
  }
  const maxDetail = maxImageDetail(image);
  if (assertPositiveInt(opts.detail, "detail", MIN_IMAGE_DETAIL) > maxDetail) {
    throw new Error(`detail must be at most ${maxDetail} for this image, received ${opts.detail}`);
  }
  const fallback = imageWorldSize(image, opts.detail * DEFAULT_CELL_SIZE);
  const world = {
    width: assertPositiveFinite(opts.width ?? fallback.width, "width"),
    height: assertPositiveFinite(opts.height ?? fallback.height, "height"),
  };
  const field = sampleInkField(image, opts.detail, opts);

  let mesh: HalfEdgeMesh;
  switch (opts.style) {
    case "rings":
      mesh = ringMesh(field, world);
      break;
    case "dots":
      mesh = pointMesh(field, dotPoints(field), world);
      break;
    case "stipple":
      mesh = pointMesh(field, stipplePoints(field, opts.draft ? DRAFT_STIPPLE_STEPS : STIPPLE_STEPS), world);
      break;
  }
  if (mesh.getFaces().length === 0) {
    throw new Error("The image is too light to build a knot from; lower Brightness or Background, or try Invert");
  }
  return mesh;
}
