/**
 * Repeats a small tile of breaks over a mesh of bent rows. Cells are numbered from neighbour to neighbour, calm parts
 * first, and a tile is only used where all its cells line up; what is left stays plain weave.
 */
import { solveKnot } from "../../src/core/index.ts";
import type { EdgeState, HalfEdgeMesh } from "../../src/core/index.ts";

/** Sides of a cell in the order they are met round it. */
type Side = 0 | 1 | 2 | 3;
const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

export interface Motif {
  readonly cols: number;
  readonly rows: number;
  /** Breaks as `col,row,side` and `w` for a wall or `s` for strands that run straight on; side 0 is right, 1 below. */
  readonly breaks: string;
}

export const MOTIFS = {
  Braids: { cols: 2, rows: 2, breaks: "1,0,0w 1,1,0w" },
  Loops: { cols: 2, rows: 2, breaks: "0,1,1w 1,0,0w 1,1,0w 1,1,1w" },
  Rings: { cols: 3, rows: 3, breaks: "0,2,1s 1,0,1w 1,1,1w 2,1,0w 2,2,1s" },
  Chains: { cols: 3, rows: 3, breaks: "0,0,0w 0,2,0w 1,0,0w 1,2,0w 2,1,0s" },
  Hearts: { cols: 3, rows: 3, breaks: "0,2,1w 2,0,0w 2,1,0s 2,2,0w 2,2,1w" },
  Medallions: { cols: 4, rows: 4, breaks: "0,0,0s 0,1,0w 0,2,0w 0,3,0s 1,1,1w 2,0,0s 2,1,0w 2,1,1w 2,2,0w 2,3,0s" },
} satisfies Record<string, Motif>;

export type MotifName = keyof typeof MOTIFS;

interface Break { readonly col: number; readonly row: number; readonly side: Side; readonly state: EdgeState }

/** Every break as seen from each tile it touches: one on a border is listed for the tiles on both sides. */
function readBreaks({ cols, rows, breaks }: Motif): Break[] {
  return breaks.split(" ").flatMap((code): Break[] => {
    const [col, row, side] = code.split(",").map((part) => Number.parseInt(part, 10)) as [number, number, 0 | 1];
    const state = code.endsWith("w") ? "wall" : "straight";
    const here = { col, row, side, state } as const;
    if (side === 0 && col === cols - 1) return [here, { col: 0, row, side: 2, state }];
    if (side === 1 && row === rows - 1) return [here, { col, row: 0, side: 3, state }];
    return [here];
  });
}

interface Cell {
  readonly id: string;
  /** Half-edges round the cell, and the cells across them. */
  readonly sides: readonly string[];
  readonly beside: readonly (number | undefined)[];
  /** How many cells away the nearest irregular spot is. */
  calm: number;
  /** Number across and down, and which of `sides` is the right one. Undefined until reached. */
  at?: { readonly col: number; readonly row: number; readonly right: number };
}

function readCells(mesh: HalfEdgeMesh): Cell[] {
  const faces = mesh.getFaces();
  const indexOf = new Map(faces.map((f, i) => [f.id, i]));
  const cells = faces.map((f): Cell => {
    const sides = mesh.getFaceHalfEdges(f.id);
    return {
      id: f.id,
      sides: sides.map((h) => h.id),
      beside: sides.map((h) => { const face = mesh.requireHalfEdge(h.twin).face; return face === null ? undefined : indexOf.get(face); }),
      calm: Infinity,
    };
  });
  let front = cells.filter((c) => c.sides.length !== 4 || mesh.getFaceVertices(c.id).some((v) => {
    const edges = mesh.getVertexEdges(v.id);
    return edges.length !== 4 && !edges.some((e) => mesh.isBoundaryEdge(e.id));
  }));
  for (let calm = 0; front.length > 0; calm++) {
    for (const c of front) c.calm = Math.min(c.calm, calm);
    front = [...new Set(front.flatMap((c) => c.beside.flatMap((k) => (k !== undefined && cells[k]!.calm === Infinity ? [cells[k]!] : []))))];
  }
  return cells;
}

/** Number all four-sided cells that can be reached from the calmest one of `piece`, and return them. */
function numberCells(mesh: HalfEdgeMesh, cells: readonly Cell[], piece: readonly number[]): number[] {
  const seed = piece.reduce((a, b) => (cells[b]!.calm > cells[a]!.calm ? b : a));
  const middle = mesh.getFaceCentroid(cells[seed]!.id);
  const right = cells[seed]!.sides
    .map((h, i) => ({ i, x: mesh.getEdgeMidpoint(mesh.requireHalfEdge(h).edge).x - middle.x }))
    .reduce((a, b) => (b.x > a.x ? b : a)).i;
  cells[seed]!.at = { col: 0, row: 0, right };
  const reached = [seed];
  // By calmness, so that the numbering goes round irregular spots and breaks up behind them.
  const waiting = new Map<number, number[]>([[cells[seed]!.calm, [seed]]]);
  while (waiting.size > 0) {
    const calmest = Math.max(...waiting.keys());
    const list = waiting.get(calmest)!;
    const cell = cells[list.shift()!]!;
    if (list.length === 0) waiting.delete(calmest);
    const { col, row, right } = cell.at!;
    for (const side of [0, 1, 2, 3] as const) {
      const i = (right + side) % 4;
      const next = cell.beside[i];
      if (next === undefined || cells[next]!.at || cells[next]!.sides.length !== 4) continue;
      const back = cells[next]!.sides.indexOf(mesh.requireHalfEdge(cell.sides[i]!).twin);
      cells[next]!.at = { col: col + STEP[side][0], row: row + STEP[side][1], right: (back - side + 6) % 4 };
      reached.push(next);
      const calm = cells[next]!.calm;
      waiting.set(calm, [...(waiting.get(calm) ?? []), next]);
    }
  }
  return reached;
}

const wrap = (a: number, n: number): number => ((a % n) + n) % n;

/** Cells by their place in the tile, for every tile that is whole when the first one starts at `shiftCol`, `shiftRow`. */
function wholeTiles(cells: readonly Cell[], piece: readonly number[], { cols, rows }: Motif, shiftCol: number, shiftRow: number): Map<string, number>[] {
  const tileOf = (k: number): string => { const { col, row } = cells[k]!.at!; return `${Math.floor((col - shiftCol) / cols)},${Math.floor((row - shiftRow) / rows)}`; };
  const seen = new Set<number>();
  const tiles: Map<string, number>[] = [];
  for (const start of piece) {
    if (seen.has(start) || !cells[start]!.at) continue;
    const tile = new Map<string, number>();
    const stack = [start];
    seen.add(start);
    let whole = true;
    while (stack.length > 0) {
      const k = stack.pop()!;
      const { col, row, right } = cells[k]!.at!;
      const place = `${wrap(col - shiftCol, cols)},${wrap(row - shiftRow, rows)}`;
      if (tile.has(place)) whole = false;
      tile.set(place, k);
      for (const side of [0, 1, 2, 3] as const) {
        const next = cells[k]!.beside[(right + side) % 4];
        const there = next === undefined ? undefined : cells[next]!.at;
        if (next === undefined || !there || there.col !== col + STEP[side][0] || there.row !== row + STEP[side][1] || tileOf(next) !== tileOf(k) || seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
    if (whole && tile.size === cols * rows) tiles.push(tile);
  }
  return tiles;
}

/** Shortest loop, in crossings, that a motif may leave behind next to plain weave. */
const SHORTEST_LOOP = 3;

/**
 * Break crossings of `mesh` in the pattern that `choose` gives for each separate piece, told by one of its cells. Returns
 * the share of cells that are part of a motif.
 */
export function applyMotifs(mesh: HalfEdgeMesh, choose: (faceId: string) => Motif | null): number {
  for (const edge of mesh.getEdges()) if (!mesh.isBoundaryEdge(edge.id) && edge.state !== "cross") mesh.setEdgeState(edge.id, "cross");
  const cells = readCells(mesh);
  const seen = new Set<number>();
  const broken = new Set<string>();
  let used = 0;
  cells.forEach((_, start) => {
    if (seen.has(start)) return;
    const piece = [start];
    seen.add(start);
    for (const k of piece) for (const next of cells[k]!.beside) if (next !== undefined && !seen.has(next)) (seen.add(next), piece.push(next));
    const motif = choose(cells[start]!.id);
    if (!motif) return;
    const breaks = readBreaks(motif);
    const tiles: Map<string, number>[] = [];
    // Irregular cells can cut a piece into parts that are out of each other's reach.
    for (let rest = piece.filter((k) => cells[k]!.sides.length === 4); rest.length > 0; rest = rest.filter((k) => !cells[k]!.at)) {
      const part = numberCells(mesh, cells, rest);
      let best: Map<string, number>[] = [];
      for (let col = 0; col < motif.cols; col++) for (let row = 0; row < motif.rows; row++) {
        const found = wholeTiles(cells, part, motif, col, row);
        if (found.length > best.length) best = found;
      }
      tiles.push(...best);
    }
    for (const tile of tiles) {
      used += tile.size;
      for (const { col, row, side, state } of breaks) {
        const cell = cells[tile.get(`${col},${row}`)!]!;
        const { edge } = mesh.requireHalfEdge(cell.sides[(cell.at!.right + side) % 4]!);
        if (mesh.isBoundaryEdge(edge)) continue;
        mesh.setEdgeState(edge, state);
        broken.add(edge);
      }
    }
  });
  for (let round = 0; round < 8; round++) {
    const again = solveKnot(mesh).strands
      .filter((s) => s.steps.filter((step) => step.transition === "cross").length < SHORTEST_LOOP)
      .flatMap((s) => s.steps.find((step) => broken.has(step.targetEdgeId))?.targetEdgeId ?? []);
    if (again.length === 0) break;
    for (const edge of again) (mesh.setEdgeState(edge, "cross"), broken.delete(edge));
  }
  return used / cells.length;
}
