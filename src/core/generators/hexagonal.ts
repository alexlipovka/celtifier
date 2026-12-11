import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { assertFiniteVec2, assertPositiveFinite, assertPositiveInt } from "./validation.ts";

export interface HexagonalMeshOptions {
  readonly rows: number;
  readonly cols: number;
  readonly radius?: number;
  readonly origin?: Vec2;
}

const DEFAULT_RADIUS = 30;
const SQRT3_OVER_2 = Math.sqrt(3) / 2;

const HEX_CORNER_OFFSETS: readonly (readonly [number, number])[] = [
  [1, -1],
  [1, 1],
  [0, 2],
  [-1, 1],
  [-1, -1],
  [0, -2],
];

/**
 * Generates a planar `rows x cols` odd-r regular hexagonal mesh with exact shared vertices.
 */
export function generateHexagonalMesh(opts: HexagonalMeshOptions): HalfEdgeMesh {
  const rows = assertPositiveInt(opts.rows, "rows", 1);
  const cols = assertPositiveInt(opts.cols, "cols", 1);
  const radius = assertPositiveFinite(opts.radius ?? DEFAULT_RADIUS, "radius");
  const origin = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const halfWidth = SQRT3_OVER_2 * radius;
  const halfRadius = radius / 2;

  const mesh = new HalfEdgeMesh();
  const vertexByLattice = new Map<string, string>();

  const getOrCreateVertex = (ku: number, kv: number): string => {
    const key = `${ku},${kv}`;
    const existing = vertexByLattice.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const id = mesh.addVertex({
      x: origin.x + (ku + 1) * halfWidth,
      y: origin.y + (kv + 2) * halfRadius,
    }).id;
    vertexByLattice.set(key, id);
    return id;
  };

  for (let r = 0; r < rows; r++) {
    const uOffset = r % 2;
    const vCenter = 3 * r;
    for (let c = 0; c < cols; c++) {
      const uCenter = 2 * c + uOffset;
      const faceVertexIds = HEX_CORNER_OFFSETS.map(([du, dv]) =>
        getOrCreateVertex(uCenter + du, vCenter + dv),
      );
      mesh.addFace(faceVertexIds);
    }
  }

  return mesh;
}
