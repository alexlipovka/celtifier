import {
  DEFAULT_IMAGE_TONE,
  generateBraidFriezeMesh,
  generateHexagonalMesh,
  generateImageMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generatePrimeKnotMesh,
  generateTriangularMesh,
  imageGridSize,
  meshToProjectData,
} from "../../core/index.ts";
import type {
  BraidFriezeMeshOptions,
  HalfEdgeMesh,
  HexagonalMeshOptions,
  ImageMeshOptions,
  ImageMeshStyle,
  MatrixMeshOptions,
  PerspectiveMeshOptions,
  PolarRingMeshOptions,
  PrimeKnotMeshOptions,
  ProjectData,
  ProjectGeneratorMetadata,
  TriangularMeshOptions,
  Vec2,
} from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { getImagePlacement } from "../referenceImage.ts";
import type { ImagePlacement, ReferenceImage } from "../referenceImage.ts";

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
    case "primeKnot": {
      const opts = options as PrimeKnotMeshOptions;
      return generatePrimeKnotMesh({
        ...opts,
        origin: opts.origin ?? { x: 0, y: 0 },
      });
    }
    case "braidFrieze":
      return buildOriginCenteredMesh(options as BraidFriezeMeshOptions, generateBraidFriezeMesh);
  }
}

/**
 * Commit the mesh from `build` as a single undoable step, preserve current ribbon parameters,
 * and clear transient/pin/warning state. A failing `build` becomes an inline warning.
 * With `live`, the mesh joins the open transaction instead of replacing it.
 */
function commitGeneratedMesh(
  ctx: EditorContext,
  build: () => HalfEdgeMesh,
  generator: ProjectGeneratorMetadata,
  live = false,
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

    const nextProject = meshToProjectData(
      mesh,
      doc.project.ribbon,
      generator,
      doc.project,
    );
    if (joinsTransaction) {
      doc.updateProjectLive(nextProject);
    } else {
      doc.setProject(nextProject);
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

export type ImageGeneratorOptions = Required<Omit<ImageMeshOptions, "cellSize" | "draft">>;

export const DEFAULT_IMAGE_GENERATOR_OPTIONS: ImageGeneratorOptions = {
  style: "dots",
  detail: 40,
  ...DEFAULT_IMAGE_TONE,
};

/** Options the open project was generated with, or null when it did not come from `image`. */
export function getAppliedImageOptions(project: ProjectData, image: ReferenceImage | null): ImageGeneratorOptions | null {
  if (image === null || getImagePlacement(project)?.imageId !== image.id) {
    return null;
  }
  const { imageId: _id, width: _width, height: _height, ...options } = project.generator!.options!;
  return options as unknown as ImageGeneratorOptions;
}

/** Cell size in ribbon widths: narrower cells clog the dark areas, wider ones look wiry. */
const CELL_SIZE_IN_RIBBON_WIDTHS: Record<ImageMeshStyle, number> = { rings: 5, dots: 6.5, stipple: 6.5 };

export interface ApplyImageOptions {
  /** Join the open transaction, for updates while a control is being dragged. */
  readonly live?: boolean;
  readonly draft?: boolean;
}

/** Build a mesh from `image`, sized to the current ribbon width, and commit it to the document. */
export function applyImageGenerator(
  ctx: EditorContext,
  image: ReferenceImage,
  options: ImageGeneratorOptions,
  { live = false, draft = false }: ApplyImageOptions = {},
): ApplyGeneratorResult {
  const { project } = ctx.doc.getState();
  const cellSize = project.ribbon.ribbonWidth * CELL_SIZE_IN_RIBBON_WIDTHS[options.style];
  const { cols, rows } = imageGridSize(image.raster, options.detail);
  const placement: ImagePlacement = { imageId: image.id, width: cols * cellSize, height: rows * cellSize };

  return commitGeneratedMesh(
    ctx,
    () => generateImageMesh(image.raster, { ...options, cellSize, draft }),
    { kind: "image", options: { ...options, ...placement } },
    live,
  );
}
