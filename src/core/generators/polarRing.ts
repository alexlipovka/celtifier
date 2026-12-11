import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { addQuadGridFaces } from "./quadGrid.ts";
import { assertFiniteVec2, assertPositiveFinite, assertPositiveInt } from "./validation.ts";

export interface PolarRingMeshOptions {
  readonly rings: number;
  readonly sectors: number;
  readonly innerRadius?: number;
  readonly outerRadius?: number;
  readonly center?: Vec2;
}

const DEFAULT_INNER_RADIUS = 50;
const DEFAULT_OUTER_RADIUS = 200;

/**
 * Generates an annular polar-ring quad mesh with `rings` radial bands and `sectors` angular divisions.
 * Vertices wrap modulo `sectors` with zero rounding or seam duplication.
 */
export function generatePolarRingMesh(opts: PolarRingMeshOptions): HalfEdgeMesh {
  const rings = assertPositiveInt(opts.rings, "rings", 1);
  const sectors = assertPositiveInt(opts.sectors, "sectors", 3);

  const explicitOuter =
    opts.outerRadius !== undefined
      ? assertPositiveFinite(opts.outerRadius, "outerRadius")
      : undefined;
  const defaultInner =
    explicitOuter !== undefined
      ? Math.min(DEFAULT_INNER_RADIUS, explicitOuter * 0.25)
      : DEFAULT_INNER_RADIUS;
  const innerRadius = assertPositiveFinite(opts.innerRadius ?? defaultInner, "innerRadius");
  const outerRadius = explicitOuter ?? Math.max(DEFAULT_OUTER_RADIUS, innerRadius * 2);

  if (outerRadius <= innerRadius) {
    throw new Error(
      `outerRadius (${outerRadius}) must be greater than innerRadius (${innerRadius})`,
    );
  }

  const center = assertFiniteVec2(opts.center ?? { x: 0, y: 0 }, "center");

  const mesh = new HalfEdgeMesh();
  const ringVerts: string[][] = [];
  const angleStep = (2 * Math.PI) / sectors;

  for (let r = 0; r <= rings; r++) {
    const radius = innerRadius + (r / rings) * (outerRadius - innerRadius);
    const ids: string[] = [];
    for (let s = 0; s < sectors; s++) {
      const angle = s * angleStep;
      ids.push(
        mesh.addVertex({
          x: center.x + Math.cos(angle) * radius,
          y: center.y + Math.sin(angle) * radius,
        }).id,
      );
    }
    ringVerts.push(ids);
  }

  addQuadGridFaces(mesh, ringVerts, true);

  return mesh;
}
