import type { HalfEdgeMesh } from "../mesh/index.ts";

/**
 * Connects a `(rows + 1)`-row vertex ID grid into `rows` bands of quad faces.
 * When `wrapCols` is true, each row wraps modulo its length (for closed rings).
 */
export function addQuadGridFaces(
  mesh: HalfEdgeMesh,
  grid: readonly (readonly string[])[],
  wrapCols = false,
): void {
  for (let r = 0; r < grid.length - 1; r++) {
    const row0 = grid[r]!;
    const row1 = grid[r + 1]!;
    const colCount = wrapCols ? row0.length : row0.length - 1;
    for (let c = 0; c < colCount; c++) {
      const cNext = wrapCols ? (c + 1) % row0.length : c + 1;
      mesh.addFace([row0[c]!, row0[cNext]!, row1[cNext]!, row1[c]!]);
    }
  }
}
