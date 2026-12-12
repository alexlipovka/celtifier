import type { Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh } from "../mesh/index.ts";
import { generateHexagonalMesh } from "./hexagonal.ts";
import { assertFiniteVec2, assertPositiveFinite, assertPositiveInt } from "./validation.ts";

export type BraidFriezePreset = "full" | "mercat1of3" | "alternatingWave" | "periodic";

export const BRAID_FRIEZE_PRESETS: readonly {
  readonly id: BraidFriezePreset;
  readonly label: string;
}[] = [
  { id: "mercat1of3", label: "Mercat 1-of-3" },
  { id: "full", label: "Full Braid" },
  { id: "alternatingWave", label: "Alternating Wave" },
  { id: "periodic", label: "Periodic" },
];

export const MIN_BRAID_ROWS = 2;
export const MAX_BRAID_ROWS = 8;
export const MIN_BRAID_BAYS = 2;
export const MIN_BRAID_PERIOD = 2;

const DEFAULT_CELL_RADIUS = 36;
const DEFAULT_PERIOD = 3;

export interface BraidFriezeMeshOptions {
  readonly rows: number;
  readonly bays: number;
  readonly preset?: BraidFriezePreset;
  readonly period?: number;
  readonly offset?: number;
  readonly cellRadius?: number;
  readonly origin?: Vec2;
}

const PRESET_IDS: ReadonlySet<string> = new Set(BRAID_FRIEZE_PRESETS.map((p) => p.id));

/** Type guard for supported braid frieze preset names. */
export function isBraidFriezePreset(value: unknown): value is BraidFriezePreset {
  return typeof value === "string" && PRESET_IDS.has(value);
}

/**
 * Generates an open triangular-ladder braid frieze mesh using a hexagonal Voronoi dual
 * with optional diagonal-rung wall masks.
 */
export function generateBraidFriezeMesh(opts: BraidFriezeMeshOptions): HalfEdgeMesh {
  const rows = assertPositiveInt(opts.rows, "rows", MIN_BRAID_ROWS);
  if (rows > MAX_BRAID_ROWS) {
    throw new Error(`rows must be an integer <= ${MAX_BRAID_ROWS}, received ${String(rows)}`);
  }
  const bays = assertPositiveInt(opts.bays, "bays", MIN_BRAID_BAYS);
  const preset = opts.preset ?? "mercat1of3";
  if (!isBraidFriezePreset(preset)) {
    throw new Error(`preset must be a valid BraidFriezePreset, received ${String(preset)}`);
  }
  const period = assertPositiveInt(opts.period ?? DEFAULT_PERIOD, "period", MIN_BRAID_PERIOD);
  const offset = assertPositiveInt(opts.offset ?? 0, "offset", 0);
  const cellRadius = assertPositiveFinite(opts.cellRadius ?? DEFAULT_CELL_RADIUS, "cellRadius");
  const origin = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const mesh = generateHexagonalMesh({ rows, cols: bays, radius: cellRadius, origin });
  if (preset === "full") {
    return mesh;
  }

  const rungEdges: { edgeId: string; midX: number; midY: number }[] = [];
  const xThreshold = 1e-6 * cellRadius;
  let minMidY = Number.POSITIVE_INFINITY;

  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    const [a, b] = mesh.getEdgeEndpoints(edge.id);
    if (Math.abs(a.x - b.x) <= xThreshold) {
      continue;
    }
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    if (midY < minMidY) {
      minMidY = midY;
    }
    rungEdges.push({ edgeId: edge.id, midX, midY });
  }

  const bandStep = 1.5 * cellRadius;
  const bands: { edgeId: string; midX: number }[][] = Array.from(
    { length: rows - 1 },
    () => [],
  );
  for (const rung of rungEdges) {
    const band = Math.round((rung.midY - minMidY) / bandStep);
    if (band < 0 || band >= bands.length) {
      throw new Error(`Computed braid rung band ${band} out of range [0, ${bands.length - 1}]`);
    }
    bands[band]!.push({ edgeId: rung.edgeId, midX: rung.midX });
  }

  const modulus = preset === "mercat1of3" ? 3 : preset === "alternatingWave" ? 2 : period;
  for (let band = 0; band < bands.length; band++) {
    const bandRungs = bands[band]!;
    bandRungs.sort((a, b) => a.midX - b.midX);
    for (let i = 0; i < bandRungs.length; i++) {
      const rem = (((i + band - offset) % modulus) + modulus) % modulus;
      if (rem === 0) {
        mesh.setEdgeState(bandRungs[i]!.edgeId, "wall");
      }
    }
  }

  return mesh;
}
