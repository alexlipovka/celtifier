import { buildStrandCurves, resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import type { HalfEdgeMesh } from "../mesh/index.ts";
import { buildCrossingBridges } from "./buildCrossingBridges.ts";
import type { KnotGeometry } from "./types.ts";

/** Build complete strand centerlines and over-pass crossing bridges for `mesh` and `topology`. */
export function buildKnotGeometry(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  params?: Partial<RibbonParams>,
): KnotGeometry {
  const resolved = resolveRibbonParams(params);
  const strands = buildStrandCurves(mesh, topology, resolved);
  const bridges = buildCrossingBridges(topology, strands, resolved);
  return {
    params: resolved,
    strands,
    bridges,
  };
}
