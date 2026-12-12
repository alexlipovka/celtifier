import type { FlatCenterlines } from "./flattenCenterlines.ts";

const MAX_CELLS_PER_PIECE = 2;

export interface PieceGrid {
  /** Visit each indexed piece whose bounds may touch the box once. */
  forEachIn(minX: number, minY: number, maxX: number, maxY: number, visit: (piece: number) => void): void;
}

export function buildPieceGrid({ x, y, next }: FlatCenterlines, pieces: readonly number[]): PieceGrid {
  const count = pieces.length;
  let originX = Infinity;
  let originY = Infinity;
  let endX = -Infinity;
  let endY = -Infinity;
  let totalLength = 0;
  for (const i of pieces) {
    const j = next[i]!;
    originX = Math.min(originX, x[i]!, x[j]!);
    originY = Math.min(originY, y[i]!, y[j]!);
    endX = Math.max(endX, x[i]!, x[j]!);
    endY = Math.max(endY, y[i]!, y[j]!);
    totalLength += Math.hypot(x[j]! - x[i]!, y[j]! - y[i]!);
  }
  const width = endX - originX;
  const height = endY - originY;
  const cellSize = Math.max((2 * totalLength) / count, Math.sqrt((width * height) / (MAX_CELLS_PER_PIECE * count)), 1e-9);
  const cols = Math.floor(width / cellSize) + 1;
  const rows = Math.floor(height / cellSize) + 1;
  const clampCol = (value: number): number => Math.min(cols - 1, Math.max(0, Math.floor((value - originX) / cellSize)));
  const clampRow = (value: number): number => Math.min(rows - 1, Math.max(0, Math.floor((value - originY) / cellSize)));

  // Pieces of all cells in one array; those of cell `c` start at `cellStart[c]`.
  const cellStart = new Int32Array(cols * rows + 1);
  const forEachCell = (i: number, visit: (cell: number) => void): void => {
    const j = next[i]!;
    const firstCol = clampCol(Math.min(x[i]!, x[j]!));
    const lastCol = clampCol(Math.max(x[i]!, x[j]!));
    const lastRow = clampRow(Math.max(y[i]!, y[j]!));
    for (let row = clampRow(Math.min(y[i]!, y[j]!)); row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        visit(row * cols + col);
      }
    }
  };
  for (const i of pieces) {
    forEachCell(i, (cell) => cellStart[cell + 1]!++);
  }
  for (let cell = 0; cell < cols * rows; cell++) {
    cellStart[cell + 1]! += cellStart[cell]!;
  }
  const filled = cellStart.slice();
  const cellPieces = new Int32Array(cellStart[cols * rows]!);
  for (const i of pieces) {
    forEachCell(i, (cell) => {
      cellPieces[filled[cell]!++] = i;
    });
  }

  const lastQuery = new Int32Array(x.length);
  let query = 0;
  return {
    forEachIn(minX, minY, maxX, maxY, visit) {
      query++;
      const firstCol = clampCol(minX);
      const lastCol = clampCol(maxX);
      const lastRow = clampRow(maxY);
      for (let row = clampRow(minY); row <= lastRow; row++) {
        // Cells of a row are adjacent in `cellPieces`.
        const end = cellStart[row * cols + lastCol + 1]!;
        for (let k = cellStart[row * cols + firstCol]!; k < end; k++) {
          const piece = cellPieces[k]!;
          if (lastQuery[piece] !== query) {
            lastQuery[piece] = query;
            visit(piece);
          }
        }
      }
    },
  };
}
