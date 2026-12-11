import { HalfEdgeMesh } from "../mesh/index.ts";
import { addQuadGridFaces } from "./quadGrid.ts";
import { normalizeRectGridOptions, type RectGridOptions } from "./validation.ts";

export type MatrixMeshOptions = RectGridOptions;

/**
 * Generates a planar `rows x cols` rectangular quad grid as a manifold `HalfEdgeMesh`.
 */
export function generateMatrixMesh(opts: MatrixMeshOptions): HalfEdgeMesh {
  const { rows, cols, innerWidth, innerHeight, startX, startY } = normalizeRectGridOptions(opts);

  const mesh = new HalfEdgeMesh();
  const grid: string[][] = [];

  for (let r = 0; r <= rows; r++) {
    const rowIds: string[] = [];
    const y = startY + (r / rows) * innerHeight;
    for (let c = 0; c <= cols; c++) {
      const x = startX + (c / cols) * innerWidth;
      rowIds.push(mesh.addVertex({ x, y }).id);
    }
    grid.push(rowIds);
  }

  addQuadGridFaces(mesh, grid);

  return mesh;
}
