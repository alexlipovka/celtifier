import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  meshToProjectData,
} from "../../core/index.ts";
import type {
  HalfEdgeMesh,
  HexagonalMeshOptions,
  MatrixMeshOptions,
  PerspectiveMeshOptions,
  PolarRingMeshOptions,
} from "../../core/index.ts";
import type { EditorContext } from "../index.ts";

export type GeneratorKind = "matrix" | "polarRing" | "perspective" | "hexagonal";

export interface GeneratorOptionsMap {
  readonly matrix: MatrixMeshOptions;
  readonly polarRing: PolarRingMeshOptions;
  readonly perspective: PerspectiveMeshOptions;
  readonly hexagonal: HexagonalMeshOptions;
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
    case "hexagonal": {
      const opts = options as HexagonalMeshOptions;
      const mesh = generateHexagonalMesh({
        ...opts,
        origin: opts.origin ?? { x: 0, y: 0 },
      });
      if (opts.origin === undefined) {
        centerMeshVerticesAtOrigin(mesh);
      }
      return mesh;
    }
  }
}

/**
 * Generate a fresh mesh centered around `(0, 0)`, preserve current ribbon parameters,
 * commit as a single undoable step, and clear transient/pin/warning state.
 */
export function applyGenerator<K extends GeneratorKind>(
  ctx: EditorContext,
  kind: K,
  options: GeneratorOptionsMap[K],
): ApplyGeneratorResult {
  try {
    const mesh = buildMeshForGenerator(kind, options);
    const doc = ctx.doc.getState();
    const ui = ctx.ui.getState();
    const transient = ctx.transient.getState();

    if (doc.inTransaction) {
      doc.cancelTransaction();
    }

    const nextProject = meshToProjectData(
      mesh,
      doc.project.ribbon,
      { kind, options: { ...options } },
      doc.project,
    );
    doc.setProject(nextProject);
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
