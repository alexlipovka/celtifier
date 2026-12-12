import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { assertFiniteVec2, assertPositiveFinite, assertPositiveInt } from "./validation.ts";

export interface TriangularMeshOptions {
  readonly rows: number;
  readonly cols: number;
  readonly sideLength?: number;
  readonly origin?: Vec2;
}

const DEFAULT_SIDE_LENGTH = 50;
const SQRT3_OVER_2 = Math.sqrt(3) / 2;

/**
 * Generates a planar `rows x cols` staggered equilateral triangular lattice mesh.
 */
export function generateTriangularMesh(opts: TriangularMeshOptions): HalfEdgeMesh {
  const rows = assertPositiveInt(opts.rows, "rows", 1);
  const cols = assertPositiveInt(opts.cols, "cols", 1);
  const sideLength = assertPositiveFinite(opts.sideLength ?? DEFAULT_SIDE_LENGTH, "sideLength");
  const origin = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const h = SQRT3_OVER_2 * sideLength;
  const mesh = new HalfEdgeMesh();
  const grid: string[][] = [];

  for (let r = 0; r <= rows; r++) {
    const rowIds: string[] = [];
    const xOffset = 0.5 * (r % 2);
    const y = origin.y + r * h;
    for (let c = 0; c <= cols; c++) {
      const v = mesh.addVertex({
        x: origin.x + (c + xOffset) * sideLength,
        y,
      });
      rowIds.push(v.id);
    }
    grid.push(rowIds);
  }

  for (let r = 0; r < rows; r++) {
    const row0 = grid[r]!;
    const row1 = grid[r + 1]!;
    const isEven = r % 2 === 0;
    for (let c = 0; c < cols; c++) {
      const tl = row0[c]!;
      const tr = row0[c + 1]!;
      const bl = row1[c]!;
      const br = row1[c + 1]!;
      if (isEven) {
        mesh.addFace([tl, bl, tr]);
        mesh.addFace([tr, bl, br]);
      } else {
        mesh.addFace([tl, bl, br]);
        mesh.addFace([tl, br, tr]);
      }
    }
  }

  return mesh;
}
