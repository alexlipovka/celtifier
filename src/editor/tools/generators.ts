import {
  DEFAULT_IMAGE_TONE,
  DEFAULT_ZONE_DETAIL,
  DEFAULT_ZONE_FILLS,
  DEFAULT_ZONE_OPTIONS,
  DEFAULT_ZONE_WEAVE_OPTIONS,
  MAX_ZONE_DETAIL,
  ZONE_RIBBON_WIDTH,
  findLayer,
  generateBraidFriezeMesh,
  generateHexagonalMesh,
  generateImageMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generatePrimeKnotMesh,
  generateTriangularMesh,
  getEditedKnotLayer,
  imageWorldSize,
  maxImageDetail,
  meshToProjectData,
  withImageTransform,
  withLayerProject,
} from "../../core/index.ts";
import type {
  BraidFriezeMeshOptions,
  DocumentData,
  HalfEdgeMesh,
  HexagonalMeshOptions,
  ImageMeshOptions,
  ImageMeshStyle,
  ImageRaster,
  MatrixMeshOptions,
  PerspectiveMeshOptions,
  PolarRingMeshOptions,
  PrimeKnotMeshOptions,
  ProjectData,
  ProjectGeneratorMetadata,
  ProjectVertex,
  RibbonParams,
  RibbonStrokeStyle,
  TriangularMeshOptions,
  Vec2,
  ZoneFills,
  ZoneOptions,
  ZoneWeaveOptions,
} from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { getImagePlacement } from "../referenceImage.ts";
import type { ImagePlacement, ReferenceImage } from "../referenceImage.ts";
import { startStampStaging } from "./stampStaging.ts";

export type GeneratorKind =
  | "matrix"
  | "polarRing"
  | "perspective"
  | "hexagonal"
  | "triangular"
  | "primeKnot"
  | "braidFrieze";

export interface GeneratorOptionsMap {
  readonly matrix: MatrixMeshOptions;
  readonly polarRing: PolarRingMeshOptions;
  readonly perspective: PerspectiveMeshOptions;
  readonly hexagonal: HexagonalMeshOptions;
  readonly triangular: TriangularMeshOptions;
  readonly primeKnot: PrimeKnotMeshOptions;
  readonly braidFrieze: BraidFriezeMeshOptions;
}

export type ApplyGeneratorResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

const DEFAULT_RECT_WIDTH = 400;
const DEFAULT_RECT_HEIGHT = 400;

export const DEFAULT_GENERATOR_OPTIONS: {
  readonly [K in GeneratorKind]: GeneratorOptionsMap[K];
} = {
  matrix: { rows: 3, cols: 4, width: 400, height: 300, margin: 0 },
  polarRing: { rings: 2, sectors: 6, innerRadius: 50, outerRadius: 200, center: { x: 0, y: 0 } },
  perspective: { rows: 3, cols: 4, width: 400, height: 300, margin: 0, topScale: 0.5 },
  hexagonal: { rows: 3, cols: 3, radius: 40 },
  triangular: { rows: 3, cols: 4, sideLength: 56 },
  primeKnot: { knot: "3_1", size: 300 },
  braidFrieze: { rows: 2, bays: 8, preset: "mercat1of3", period: 3, offset: 0, cellRadius: 36 },
};

function computeCenteredRectOrigin(width: number | undefined, height: number | undefined) {
  const w = width ?? DEFAULT_RECT_WIDTH;
  const h = height ?? DEFAULT_RECT_HEIGHT;
  return { x: -w / 2, y: -h / 2 };
}

function centerMeshVerticesAtOrigin(mesh: HalfEdgeMesh): void {
  const verts = mesh.getVertices();
  if (verts.length === 0) {
    return;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of verts) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  for (const v of verts) {
    v.x -= cx;
    v.y -= cy;
  }
}

function buildOriginCenteredMesh<T extends { readonly origin?: Vec2 }>(
  opts: T,
  generate: (resolved: T & { readonly origin: Vec2 }) => HalfEdgeMesh,
): HalfEdgeMesh {
  const mesh = generate({ ...opts, origin: opts.origin ?? { x: 0, y: 0 } });
  if (opts.origin === undefined) {
    centerMeshVerticesAtOrigin(mesh);
  }
  return mesh;
}

function buildMeshForGenerator<K extends GeneratorKind>(
  kind: K,
  options: GeneratorOptionsMap[K],
): HalfEdgeMesh {
  switch (kind) {
    case "matrix": {
      const opts = options as MatrixMeshOptions;
      return generateMatrixMesh({
        ...opts,
        origin: opts.origin ?? computeCenteredRectOrigin(opts.width, opts.height),
      });
    }
    case "polarRing": {
      const opts = options as PolarRingMeshOptions;
      return generatePolarRingMesh({
        ...opts,
        center: opts.center ?? { x: 0, y: 0 },
      });
    }
    case "perspective": {
      const opts = options as PerspectiveMeshOptions;
      return generatePerspectiveMesh({
        ...opts,
        origin: opts.origin ?? computeCenteredRectOrigin(opts.width, opts.height),
      });
    }
    case "hexagonal":
      return buildOriginCenteredMesh(options as HexagonalMeshOptions, generateHexagonalMesh);
    case "triangular":
      return buildOriginCenteredMesh(options as TriangularMeshOptions, generateTriangularMesh);
    case "primeKnot":
      return buildOriginCenteredMesh(options as PrimeKnotMeshOptions, generatePrimeKnotMesh);
    case "braidFrieze":
      return buildOriginCenteredMesh(options as BraidFriezeMeshOptions, generateBraidFriezeMesh);
  }
}

function scaleRibbon(ribbon: RibbonParams, scale: number): RibbonParams {
  return { ...ribbon, ribbonWidth: ribbon.ribbonWidth * scale, crossingGap: ribbon.crossingGap * scale };
}

function scaleStroke(stroke: RibbonStrokeStyle, scale: number): RibbonStrokeStyle {
  return { ...stroke, outlineWidth: stroke.outlineWidth * scale };
}

interface CommitMeshOptions {
  /** The knot layer that gets the mesh; the one being edited when left out. */
  readonly layerId?: string;
  readonly live?: boolean;
  readonly ribbonScale?: number;
  /** Where each vertex of the generated mesh goes; it must keep the faces convex and wound the same way. */
  readonly place?: (vertex: ProjectVertex) => ProjectVertex;
  /** A change to the layers that belongs to the same undo step. */
  readonly prepare?: (document: DocumentData) => DocumentData;
}

/**
 * Commit the mesh from `build` as a single undoable step, scale the ribbon's lengths by `ribbonScale`,
 * and clear transient/pin/warning state. A failing `build` becomes an inline warning.
 * With `live`, the mesh joins the open transaction instead of replacing it.
 */
function commitGeneratedMesh(
  ctx: EditorContext,
  build: () => HalfEdgeMesh,
  generator: ProjectGeneratorMetadata,
  { layerId, live = false, ribbonScale = 1, place, prepare }: CommitMeshOptions = {},
): ApplyGeneratorResult {
  try {
    const mesh = build();
    const doc = ctx.doc.getState();
    const ui = ctx.ui.getState();
    const transient = ctx.transient.getState();

    const joinsTransaction = live && doc.inTransaction;
    if (doc.inTransaction && !joinsTransaction) {
      doc.cancelTransaction();
    }

    const target = layerId === undefined ? null : findLayer(doc.document, layerId);
    const project = target?.kind === "knot" ? target.project : doc.project;
    const generated = meshToProjectData(mesh, scaleRibbon(project.ribbon, ribbonScale), generator, {
      ...project,
      ribbonStroke: scaleStroke(project.ribbonStroke, ribbonScale),
    });
    const nextProject = place ? { ...generated, vertices: generated.vertices.map(place) } : generated;
    const document = prepare?.(doc.document) ?? doc.document;
    const nextDocument = withLayerProject(document, target?.id ?? getEditedKnotLayer(document).id, nextProject);
    if (joinsTransaction) {
      doc.updateDocumentLive(nextDocument);
    } else {
      doc.setDocument(nextDocument);
    }
    ui.setPinnedStrandId(null);
    ui.clearWarning();
    transient.resetTransientInteractions();
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    ctx.ui.getState().setWarningMessage(error);
    return { ok: false, error };
  }
}

/** Generate a fresh mesh centered around `(0, 0)` and commit it to the document. */
export function applyGenerator<K extends GeneratorKind>(
  ctx: EditorContext,
  kind: K,
  options: GeneratorOptionsMap[K],
): ApplyGeneratorResult {
  return commitGeneratedMesh(ctx, () => buildMeshForGenerator(kind, options), { kind, options: { ...options } });
}

/** Generate a mesh and stage it as a stamp, to be placed beside or welded onto what is on the canvas. */
export function stageGenerator<K extends GeneratorKind>(
  ctx: EditorContext,
  kind: K,
  options: GeneratorOptionsMap[K],
): ApplyGeneratorResult {
  const { project } = ctx.doc.getState();
  try {
    const stamp = meshToProjectData(buildMeshForGenerator(kind, options), project.ribbon, undefined, project);
    return startStampStaging(ctx, stamp);
  } catch (err) {
    return fail(ctx, err);
  }
}

/** `zones` weaves areas of similar tone or colour one by one, in the background; the others dither the whole image. */
export type ImageStyle = ImageMeshStyle | "zones";

/** What only the `zones` style uses. */
export interface ZoneSettings extends Required<ZoneOptions>, Required<ZoneWeaveOptions> {
  readonly widthVariability: number;
  readonly fills: ZoneFills;
}

export const DEFAULT_ZONE_SETTINGS: ZoneSettings = {
  ...DEFAULT_ZONE_OPTIONS,
  ...DEFAULT_ZONE_WEAVE_OPTIONS,
  widthVariability: 0,
  fills: DEFAULT_ZONE_FILLS,
};

export interface ImageGeneratorOptions
  extends Required<Omit<ImageMeshOptions, "width" | "height" | "draft" | "style">> {
  readonly style: ImageStyle;
  /** World length of the image's longer side. */
  readonly size: number;
  readonly zones: ZoneSettings;
}

const DEFAULT_DITHER_DETAIL = 40;

export const DEFAULT_IMAGE_GENERATOR_OPTIONS: ImageGeneratorOptions = {
  style: "dots",
  detail: DEFAULT_DITHER_DETAIL,
  /** Fits the default ribbon width at the default style and detail. */
  size: 2600,
  ...DEFAULT_IMAGE_TONE,
  zones: DEFAULT_ZONE_SETTINGS,
};

function getDefaultImageDetail(style: ImageStyle): number {
  return style === "zones" ? DEFAULT_ZONE_DETAIL : DEFAULT_DITHER_DETAIL;
}

/** What to change for another style. A detail still at the old style's default becomes the new one's. */
export function switchImageStyle(
  { style: from, detail }: Pick<ImageGeneratorOptions, "style" | "detail">,
  style: ImageStyle,
): Pick<ImageGeneratorOptions, "style" | "detail"> {
  return { style, detail: detail === getDefaultImageDetail(from) ? getDefaultImageDetail(style) : detail };
}

export function getMaxImageDetail(image: Pick<ImageRaster, "width" | "height">, style: ImageStyle): number {
  return style === "zones" ? MAX_ZONE_DETAIL : maxImageDetail(image);
}

/** Options the open project was generated with, or null when it did not come from `image`. */
export function getAppliedImageOptions(project: ProjectData, image: ReferenceImage | null): ImageGeneratorOptions | null {
  if (image === null || getImagePlacement(project)?.imageId !== image.id) {
    return null;
  }
  const { imageId: _id, width: _width, height: _height, zones, ...options } = project.generator!.options!;
  return {
    ...DEFAULT_IMAGE_GENERATOR_OPTIONS,
    ...options,
    zones: { ...DEFAULT_ZONE_SETTINGS, ...(zones as Partial<ZoneSettings> | undefined) },
  };
}

/** Cell size in ribbon widths: narrower cells clog the dark areas, wider ones look wiry. */
const CELL_SIZE_IN_RIBBON_WIDTHS: Record<ImageStyle, number> = {
  rings: 5,
  dots: 6.5,
  stipple: 6.5,
  zones: 1 / ZONE_RIBBON_WIDTH,
};

function fittingRibbonWidth({ size, detail, style }: Pick<ImageGeneratorOptions, "size" | "detail" | "style">): number {
  return size / detail / CELL_SIZE_IN_RIBBON_WIDTHS[style];
}

/** Scale that fits the ribbon to the new cells, keeping any adjustment made since the last image mesh. */
function imageRibbonScale(project: ProjectData, options: ImageGeneratorOptions): number {
  const placement = getImagePlacement(project);
  const { detail, style } = (project.generator?.options ?? {}) as unknown as ImageGeneratorOptions;
  const previous =
    placement === null
      ? NaN
      : fittingRibbonWidth({ size: Math.max(placement.width, placement.height), detail, style });
  const base = Number.isFinite(previous) && previous > 0 ? previous : project.ribbon.ribbonWidth;
  return fittingRibbonWidth(options) / base;
}

export interface ApplyImageOptions {
  /** Join the open transaction, for updates while a control is being dragged. */
  readonly live?: boolean;
  readonly draft?: boolean;
  /** A change to the layers that belongs to the same undo step, such as adding the image's layer. */
  readonly prepare?: (document: DocumentData) => DocumentData;
}

export interface ImageMeshCommit extends Pick<ApplyImageOptions, "live" | "prepare"> {
  readonly image: ReferenceImage;
  readonly options: ImageGeneratorOptions;
  /** The knot layer that gets the mesh; the one being edited when left out. */
  readonly layerId?: string;
  /** Build the mesh at this size, with its middle at the origin. */
  build(world: { readonly width: number; readonly height: number }): HalfEdgeMesh;
}

/**
 * Commit a mesh over `image`, with the ribbon scaled to suit its cells. The image's layer is resized so that its longer
 * side is `size`, and the mesh follows the layer's position and rotation.
 */
export function commitImageMesh(
  ctx: EditorContext,
  { image, options, layerId, build, live, prepare }: ImageMeshCommit,
): ApplyGeneratorResult {
  const { document, project: edited } = ctx.doc.getState();
  const target = layerId === undefined ? null : findLayer(document, layerId);
  const project = target?.kind === "knot" ? target.project : edited;
  const world = imageWorldSize(image, options.size);
  const placement: ImagePlacement = { imageId: image.id, ...world };
  const { x: cx = 0, y: cy = 0, rotation = 0 } = image;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  return commitGeneratedMesh(
    ctx,
    () => build(world),
    { kind: "image", options: { ...options, ...placement } },
    {
      layerId,
      live,
      ribbonScale: imageRibbonScale(project, options),
      place: ({ id, x, y }) => ({ id, x: cx + x * cos - y * sin, y: cy + x * sin + y * cos }),
      prepare: (before) => withImageTransform(prepare?.(before) ?? before, image.id, world),
    },
  );
}

/**
 * Dither `image` into a mesh and commit it to the knot layer being edited, as `commitImageMesh` does. The `zones` style
 * takes too long for this; `getZoneGenerator` weaves it in the background.
 */
export function applyImageGenerator(
  ctx: EditorContext,
  image: ReferenceImage,
  requested: ImageGeneratorOptions,
  { live, draft = false, prepare }: ApplyImageOptions = {},
): ApplyGeneratorResult {
  const { style } = requested;
  if (style === "zones") {
    throw new Error("The zones style cannot be applied at once");
  }
  // A detail set for one image can be too high for another of different proportions.
  const options = { ...requested, detail: Math.min(requested.detail, maxImageDetail(image.raster)) };
  return commitImageMesh(ctx, {
    image,
    options,
    live,
    prepare,
    build: (world) => generateImageMesh(image.raster, { ...options, ...world, style, draft }),
  });
}
