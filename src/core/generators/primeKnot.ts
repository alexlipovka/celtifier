import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh, type EdgeState } from "../mesh/index.ts";
import { addQuadGridFaces } from "./quadGrid.ts";
import { assertFiniteVec2, assertPositiveFinite } from "./validation.ts";

export type PrimeKnotId =
  | "2^2_1"
  | "3_1"
  | "4_1"
  | "5_1"
  | "5_2"
  | "6_1"
  | "6_2"
  | "6_3"
  | "7_1"
  | "7_2"
  | "7_3"
  | "7_4"
  | "7_5"
  | "7_6"
  | "7_7";

export interface PrimeKnotPresetInfo {
  readonly id: PrimeKnotId;
  readonly name: string;
  readonly crossings: number;
  readonly strands: number;
}

export const PRIME_KNOT_PRESETS: readonly PrimeKnotPresetInfo[] = [
  { id: "2^2_1", name: "Hopf link", crossings: 2, strands: 2 },
  { id: "3_1", name: "Trefoil", crossings: 3, strands: 1 },
  { id: "4_1", name: "Figure-eight", crossings: 4, strands: 1 },
  { id: "5_1", name: "Cinquefoil", crossings: 5, strands: 1 },
  { id: "5_2", name: "Three-twist", crossings: 5, strands: 1 },
  { id: "6_1", name: "Stevedore", crossings: 6, strands: 1 },
  { id: "6_2", name: "6_2", crossings: 6, strands: 1 },
  { id: "6_3", name: "6_3", crossings: 6, strands: 1 },
  { id: "7_1", name: "Septafoil", crossings: 7, strands: 1 },
  { id: "7_2", name: "7_2", crossings: 7, strands: 1 },
  { id: "7_3", name: "7_3", crossings: 7, strands: 1 },
  { id: "7_4", name: "7_4", crossings: 7, strands: 1 },
  { id: "7_5", name: "7_5", crossings: 7, strands: 1 },
  { id: "7_6", name: "7_6", crossings: 7, strands: 1 },
  { id: "7_7", name: "7_7", crossings: 7, strands: 1 },
];

const PRIME_KNOT_ID_SET = new Set<string>(PRIME_KNOT_PRESETS.map((p) => p.id));

/** True when `value` is one of the 15 supported prime knot / Hopf link preset IDs. */
export function isPrimeKnotId(value: unknown): value is PrimeKnotId {
  return typeof value === "string" && PRIME_KNOT_ID_SET.has(value);
}

export interface PrimeKnotMeshOptions {
  readonly knot: PrimeKnotId;
  readonly size?: number;
  readonly origin?: Vec2;
}

const DEFAULT_SIZE = 300;
const STAR_SPOKES: Partial<Record<PrimeKnotId, number>> = {
  "3_1": 3,
  "5_1": 5,
  "7_1": 7,
};

function buildStarTorusMesh(spokes: number, size: number, origin: Vec2): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const radius = size / 2;
  const center = mesh.addVertex({ x: origin.x, y: origin.y }).id;
  const ring: string[] = [];
  for (let i = 0; i < spokes; i++) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / spokes;
    ring.push(
      mesh.addVertex({
        x: origin.x + radius * Math.cos(angle),
        y: origin.y + radius * Math.sin(angle),
      }).id,
    );
  }
  for (let i = 0; i < spokes; i++) {
    mesh.addFace([center, ring[i]!, ring[(i + 1) % spokes]!]);
  }
  return mesh;
}

interface MaskedQuadGridSpec {
  readonly cols: number;
  readonly vert0?: readonly EdgeState[];
  readonly vert1?: readonly EdgeState[];
  readonly horiz?: readonly EdgeState[];
}

const MASKED_QUAD_SPECS: Partial<Record<PrimeKnotId, MaskedQuadGridSpec>> = {
  "2^2_1": { cols: 2, horiz: ["straight", "straight"] },
  "4_1": { cols: 3, vert0: ["straight", "straight"], vert1: ["cross", "straight"] },
  "5_2": {
    cols: 4,
    vert0: ["straight", "straight", "straight"],
    vert1: ["cross", "straight", "straight"],
  },
  "6_1": {
    cols: 5,
    vert0: ["straight", "straight", "straight", "straight"],
    vert1: ["cross", "straight", "straight", "straight"],
  },
  "6_2": {
    cols: 5,
    vert0: ["straight", "straight", "straight", "straight"],
    vert1: ["straight", "straight", "cross", "straight"],
  },
  "6_3": {
    cols: 4,
    vert0: ["straight", "straight", "cross"],
    vert1: ["straight", "cross", "straight"],
  },
  "7_2": {
    cols: 6,
    vert0: ["straight", "straight", "straight", "straight", "straight"],
    vert1: ["cross", "straight", "straight", "straight", "straight"],
  },
  "7_3": {
    cols: 5,
    vert0: ["straight", "straight", "cross", "cross"],
    vert1: ["straight", "straight", "cross", "cross"],
    horiz: ["cross", "cross", "cross", "wall", "straight"],
  },
  "7_4": {
    cols: 6,
    vert0: ["straight", "straight", "straight", "straight", "straight"],
    vert1: ["straight", "straight", "cross", "straight", "straight"],
  },
  "7_5": {
    cols: 4,
    vert0: ["cross", "straight", "straight"],
    vert1: ["cross", "straight", "cross"],
  },
  "7_6": {
    cols: 4,
    vert0: ["straight", "cross", "straight"],
    vert1: ["straight", "cross", "cross"],
  },
  "7_7": { cols: 4, vert0: ["straight", "straight", "straight"] },
};

function applyEdgeStates(
  mesh: HalfEdgeMesh,
  states: readonly EdgeState[] | undefined,
  getEndpoints: (index: number) => readonly [string, string],
): void {
  if (!states) {
    return;
  }
  for (let i = 0; i < states.length; i++) {
    const state = states[i]!;
    if (state === "cross") {
      continue;
    }
    const [v0, v1] = getEndpoints(i);
    const edge = mesh.findEdgeBetween(v0, v1);
    if (!edge) {
      throw new Error(`Missing interior grid edge between ${v0} and ${v1}`);
    }
    mesh.setEdgeState(edge.id, state);
  }
}

function buildMaskedQuadGridMesh(
  spec: MaskedQuadGridSpec,
  size: number,
  origin: Vec2,
): HalfEdgeMesh {
  const { cols } = spec;
  const cellSize = size / Math.max(cols, 2);
  const startX = origin.x - (cols * cellSize) / 2;
  const startY = origin.y - cellSize;

  const mesh = new HalfEdgeMesh();
  const grid: string[][] = [];
  for (let r = 0; r <= 2; r++) {
    const rowIds: string[] = [];
    const y = startY + r * cellSize;
    for (let c = 0; c <= cols; c++) {
      const x = startX + c * cellSize;
      rowIds.push(mesh.addVertex({ x, y }).id);
    }
    grid.push(rowIds);
  }

  addQuadGridFaces(mesh, grid);

  applyEdgeStates(mesh, spec.horiz, (c) => [grid[1]![c]!, grid[1]![c + 1]!]);
  applyEdgeStates(mesh, spec.vert0, (c) => [grid[0]![c + 1]!, grid[1]![c + 1]!]);
  applyEdgeStates(mesh, spec.vert1, (c) => [grid[1]![c + 1]!, grid[2]![c + 1]!]);

  return mesh;
}

/**
 * Generates a planar convex mesh whose alternating crossing diagram realizes the requested
 * prime knot or Hopf link preset.
 */
export function generatePrimeKnotMesh(opts: PrimeKnotMeshOptions): HalfEdgeMesh {
  if (!isPrimeKnotId(opts.knot)) {
    throw new Error(`Unknown prime knot preset "${String(opts.knot)}"`);
  }
  const size = assertPositiveFinite(opts.size ?? DEFAULT_SIZE, "size");
  const origin = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const spokes = STAR_SPOKES[opts.knot];
  if (spokes !== undefined) {
    return buildStarTorusMesh(spokes, size, origin);
  }

  const quadSpec = MASKED_QUAD_SPECS[opts.knot];
  if (quadSpec !== undefined) {
    return buildMaskedQuadGridMesh(quadSpec, size, origin);
  }

  throw new Error(`Unsupported prime knot preset "${opts.knot}"`);
}
