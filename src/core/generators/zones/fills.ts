/**
 * Repeats a small tile of breaks over rows of cells that bend. Cells are numbered from neighbour to neighbour, calm parts
 * first, and a tile is only used where all its cells line up; what is left stays plain weave.
 */
import { solveKnot } from "../../knot/index.ts";
import type { EdgeState, HalfEdgeMesh } from "../../mesh/index.ts";

/** A design repeated over a zone. */
export type ZoneFill = "plain" | "braids" | "loops" | "rings" | "chains" | "hearts" | "medallions";

/** Sides of a cell in the order they are met round it, from the right one. */
type Side = 0 | 1 | 2 | 3;
const SIDES: readonly Side[] = [0, 1, 2, 3];
const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

interface Break {
  readonly col: number;
  readonly row: number;
  readonly side: Side;
  readonly state: EdgeState;
}

interface Tile {
  readonly cols: number;
  readonly rows: number;
  /** A break on the border of the tile is listed for the cells on both sides of it. */
  readonly breaks: readonly Break[];
}

/** `breaks` lists `col,row,side` with `w` for a wall or `s` for strands that run straight on; side 0 is right, 1 below. */
function readTile(cols: number, rows: number, breaks: string): Tile {
  return {
    cols,
    rows,
    breaks: breaks.split(" ").flatMap((code): Break[] => {
      const [col, row, side] = code.slice(0, -1).split(",").map(Number) as [number, number, 0 | 1];
      const state = code.endsWith("w") ? "wall" : "straight";
      const own: Break = { col, row, side, state };
      if (side === 0 && col === cols - 1) {
        return [own, { col: 0, row, side: 2, state }];
      }
      if (side === 1 && row === rows - 1) {
        return [own, { col, row: 0, side: 3, state }];
      }
      return [own];
    }),
  };
}

const TILES: Record<Exclude<ZoneFill, "plain">, Tile> = {
  braids: readTile(2, 2, "1,0,0w 1,1,0w"),
  loops: readTile(2, 2, "0,1,1w 1,0,0w 1,1,0w 1,1,1w"),
  rings: readTile(3, 3, "0,2,1s 1,0,1w 1,1,1w 2,1,0w 2,2,1s"),
  chains: readTile(3, 3, "0,0,0w 0,2,0w 1,0,0w 1,2,0w 2,1,0s"),
  hearts: readTile(3, 3, "0,2,1w 2,0,0w 2,1,0s 2,2,0w 2,2,1w"),
  medallions: readTile(4, 4, "0,0,0s 0,1,0w 0,2,0w 0,3,0s 1,1,1w 2,0,0s 2,1,0w 2,1,1w 2,2,0w 2,3,0s"),
};

export const ZONE_FILLS: readonly ZoneFill[] = ["plain", ...(Object.keys(TILES) as (keyof typeof TILES)[])];

/** Place of a cell in the numbering, and which of its half-edges is the right side. */
interface Place {
  readonly col: number;
  readonly row: number;
  readonly right: number;
}

interface GridCell {
  readonly id: string;
  /** Half-edges round the cell, and the cells across them. */
  readonly sides: readonly string[];
  readonly beside: readonly (GridCell | null)[];
  /** How many cells away the nearest irregular spot is. */
  calm: number;
  place: Place | null;
}

function readCells(mesh: HalfEdgeMesh): GridCell[] {
  const byFace = new Map<string, GridCell & { beside: (GridCell | null)[] }>();
  for (const { id } of mesh.getFaces()) {
    const sides = mesh.getFaceHalfEdges(id).map((side) => side.id);
    byFace.set(id, { id, sides, beside: [], calm: Infinity, place: null });
  }
  const cells = [...byFace.values()];
  for (const cell of cells) {
    for (const side of cell.sides) {
      const { face } = mesh.requireHalfEdge(mesh.requireHalfEdge(side).twin);
      cell.beside.push(face === null ? null : byFace.get(face)!);
    }
  }

  const isIrregular = (cell: GridCell): boolean =>
    cell.sides.length !== 4 ||
    mesh.getFaceVertices(cell.id).some((v) => {
      const edges = mesh.getVertexEdges(v.id);
      return edges.length !== 4 && !edges.some((edge) => mesh.isBoundaryEdge(edge.id));
    });
  let front: Iterable<GridCell> = cells.filter(isIrregular);
  for (let calm = 0; ; calm++) {
    const next = new Set<GridCell>();
    for (const cell of front) {
      cell.calm = calm;
    }
    for (const cell of front) {
      for (const other of cell.beside) {
        if (other?.calm === Infinity) {
          next.add(other);
        }
      }
    }
    if (next.size === 0) {
      return cells;
    }
    front = next;
  }
}

/** Connected pieces of the mesh. */
function splitPieces(cells: readonly GridCell[]): GridCell[][] {
  const seen = new Set<GridCell>();
  return cells.flatMap((start) => {
    if (seen.has(start)) {
      return [];
    }
    seen.add(start);
    const piece = [start];
    for (let i = 0; i < piece.length; i++) {
      for (const other of piece[i]!.beside) {
        if (other !== null && !seen.has(other)) {
          seen.add(other);
          piece.push(other);
        }
      }
    }
    return [piece];
  });
}

/** Number all four-sided cells that can be reached from the calmest of `cells`, and return them. */
function numberCells(mesh: HalfEdgeMesh, cells: readonly GridCell[]): GridCell[] {
  const seed = cells.reduce((a, b) => (b.calm > a.calm ? b : a));
  const sideX = seed.sides.map((side) => mesh.getEdgeMidpoint(mesh.requireHalfEdge(side).edge).x);
  seed.place = { col: 0, row: 0, right: sideX.indexOf(Math.max(...sideX)) };
  const reached = [seed];
  // Calm cells go first, so that the numbering goes round irregular spots and breaks up behind them.
  const waiting = new Map<number, GridCell[]>([[seed.calm, [seed]]]);
  while (waiting.size > 0) {
    const calmest = Math.max(...waiting.keys());
    const queue = waiting.get(calmest)!;
    const cell = queue.shift()!;
    if (queue.length === 0) {
      waiting.delete(calmest);
    }
    const { col, row, right } = cell.place!;
    for (const side of SIDES) {
      const i = (right + side) % 4;
      const next = cell.beside[i] ?? null;
      if (next === null || next.place !== null || next.sides.length !== 4) {
        continue;
      }
      const back = next.sides.indexOf(mesh.requireHalfEdge(cell.sides[i]!).twin);
      next.place = { col: col + STEP[side][0], row: row + STEP[side][1], right: (back - side + 6) % 4 };
      reached.push(next);
      const others = waiting.get(next.calm);
      if (others) {
        others.push(next);
      } else {
        waiting.set(next.calm, [next]);
      }
    }
  }
  return reached;
}

const wrap = (value: number, size: number): number => ((value % size) + size) % size;

/** Cells by their place in the tile. */
type WholeTile = ReadonlyMap<string, GridCell>;

/** Every tile over `cells` that is whole when one of them starts at `shiftCol`, `shiftRow`. */
function findWholeTiles(cells: readonly GridCell[], { cols, rows }: Tile, shiftCol: number, shiftRow: number): WholeTile[] {
  const seen = new Set<GridCell>();
  const tiles: WholeTile[] = [];
  for (const start of cells) {
    if (seen.has(start)) {
      continue;
    }
    const left = Math.floor((start.place!.col - shiftCol) / cols) * cols + shiftCol;
    const top = Math.floor((start.place!.row - shiftRow) / rows) * rows + shiftRow;
    const tile = new Map<string, GridCell>();
    const stack = [start];
    seen.add(start);
    let isWhole = true;
    while (stack.length > 0) {
      const cell = stack.pop()!;
      const { col, row, right } = cell.place!;
      const key = `${wrap(col - shiftCol, cols)},${wrap(row - shiftRow, rows)}`;
      // Behind an irregular spot, two cells can have the same number.
      isWhole &&= !tile.has(key);
      tile.set(key, cell);
      for (const side of SIDES) {
        const next = cell.beside[(right + side) % 4] ?? null;
        const nextCol = col + STEP[side][0];
        const nextRow = row + STEP[side][1];
        const isInTile = nextCol >= left && nextCol < left + cols && nextRow >= top && nextRow < top + rows;
        if (next === null || !isInTile || next.place?.col !== nextCol || next.place.row !== nextRow || seen.has(next)) {
          continue;
        }
        seen.add(next);
        stack.push(next);
      }
    }
    if (isWhole && tile.size === cols * rows) {
      tiles.push(tile);
    }
  }
  return tiles;
}

/** The most whole tiles that fit over `piece`. */
function placeTiles(mesh: HalfEdgeMesh, piece: readonly GridCell[], tile: Tile): WholeTile[] {
  const out: WholeTile[] = [];
  // Irregular cells can cut a piece into parts that are out of each other's reach.
  let rest = piece.filter((cell) => cell.sides.length === 4);
  while (rest.length > 0) {
    const part = numberCells(mesh, rest);
    let best: WholeTile[] = [];
    for (let col = 0; col < tile.cols; col++) {
      for (let row = 0; row < tile.rows; row++) {
        const found = findWholeTiles(part, tile, col, row);
        if (found.length > best.length) {
          best = found;
        }
      }
    }
    out.push(...best);
    rest = rest.filter((cell) => cell.place === null);
  }
  return out;
}

/** Fewest crossings that a loop between a fill and the weave around it may have. */
const SHORTEST_LOOP = 3;
const MENDING_ROUNDS = 8;

/** Cross strands again at one of the `broken` edges of every loop that breaks have made too short. */
function mendShortLoops(mesh: HalfEdgeMesh, broken: Set<string>): void {
  for (let round = 0; round < MENDING_ROUNDS && broken.size > 0; round++) {
    const edges = solveKnot(mesh)
      .strands.filter(({ steps }) => steps.filter((step) => step.transition === "cross").length < SHORTEST_LOOP)
      .flatMap(({ steps }) => steps.find((step) => broken.has(step.targetEdgeId))?.targetEdgeId ?? []);
    if (edges.length === 0) {
      return;
    }
    for (const edge of edges) {
      mesh.setEdgeState(edge, "cross");
      broken.delete(edge);
    }
  }
}

/** Cells of one connected piece of the mesh that a fill covers, out of all its cells. */
export interface FilledPiece {
  readonly faceId: string;
  readonly filled: number;
  readonly cells: number;
}

/**
 * Repeat the fill that `chooseFill` gives for each connected piece of `mesh`, told by one of its faces. All crossings are
 * expected to be there still.
 */
export function applyFills(mesh: HalfEdgeMesh, chooseFill: (faceId: string) => ZoneFill): FilledPiece[] {
  const broken = new Set<string>();
  const pieces = splitPieces(readCells(mesh)).map((piece): FilledPiece => {
    const faceId = piece[0]!.id;
    const fill = chooseFill(faceId);
    if (fill === "plain") {
      return { faceId, filled: 0, cells: piece.length };
    }
    const tile = TILES[fill];
    if (tile === undefined) {
      throw new Error(`Invalid zone fill "${String(fill)}"`);
    }
    const tiles = placeTiles(mesh, piece, tile);
    for (const cells of tiles) {
      for (const { col, row, side, state } of tile.breaks) {
        const cell = cells.get(`${col},${row}`)!;
        const { edge } = mesh.requireHalfEdge(cell.sides[(cell.place!.right + side) % 4]!);
        if (!mesh.isBoundaryEdge(edge)) {
          mesh.setEdgeState(edge, state);
          broken.add(edge);
        }
      }
    }
    return { faceId, filled: tiles.length * tile.cols * tile.rows, cells: piece.length };
  });
  mendShortLoops(mesh, broken);
  return pieces;
}
