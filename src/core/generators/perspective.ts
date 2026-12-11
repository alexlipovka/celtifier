import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { addQuadGridFaces } from "./quadGrid.ts";
import { normalizeRectGridOptions } from "./validation.ts";

export interface PerspectiveMeshOptions {
  readonly rows: number;
  readonly cols: number;
  readonly width?: number;
  readonly height?: number;
  readonly margin?: number;
  readonly topScale?: number;
  readonly origin?: Vec2;
}

const DEFAULT_TOP_SCALE = 0.5;

/**
 * Generates a foreshortened 1-point perspective `rows x cols` quad grid.
 * `topScale` in `(0, 1]` sets the top edge width relative to the full bottom width;
 * row heights foreshorten projectively toward the top horizon.
 */
export function generatePerspectiveMesh(opts: PerspectiveMeshOptions): HalfEdgeMesh {
  const { rows, cols, innerWidth, innerHeight, startX, startY } = normalizeRectGridOptions(opts);
  const topScale = opts.topScale ?? DEFAULT_TOP_SCALE;

  if (typeof topScale !== "number" || !Number.isFinite(topScale) || topScale <= 0 || topScale > 1) {
    throw new Error(`topScale must be a finite number in (0, 1], received ${String(topScale)}`);
  }

  const xCenter = startX + innerWidth / 2;
  const mesh = new HalfEdgeMesh();
  const grid: string[][] = [];

  for (let r = 0; r <= rows; r++) {
    const u = r / rows;
    const rowScale = topScale === 1 ? 1 : topScale / (1 - u * (1 - topScale));
    const t = topScale === 1 ? u : (rowScale - topScale) / (1 - topScale);
    const y = startY + t * innerHeight;
    const rowWidth = innerWidth * rowScale;
    const rowLeft = xCenter - rowWidth / 2;

    const rowIds: string[] = [];
    for (let c = 0; c <= cols; c++) {
      const x = rowLeft + (c / cols) * rowWidth;
      rowIds.push(mesh.addVertex({ x, y }).id);
    }
    grid.push(rowIds);
  }

  addQuadGridFaces(mesh, grid);

  return mesh;
}
