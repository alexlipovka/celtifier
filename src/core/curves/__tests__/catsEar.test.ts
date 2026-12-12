import { describe, expect, test } from "bun:test";
import { trefoilFanMesh } from "../../__tests__/referenceKnots.ts";
import { solveKnot } from "../../knot/index.ts";
import type { CubicBezier } from "../../math/index.ts";
import { buildStrandCurves, resolveRibbonParams } from "../index.ts";
import type { RibbonParams, StrandCurve } from "../index.ts";

function withoutEars(curves: readonly StrandCurve[]): StrandCurve[] {
  return curves.map((curve) => ({ ...curve, segments: curve.segments.map(({ ear: _, ...segment }) => segment) }));
}

function ears(curves: readonly StrandCurve[]): NonNullable<CubicBezier["ear"]>[] {
  return curves.flatMap(({ segments }) => segments.flatMap(({ ear }) => (ear ? [ear] : [])));
}

describe("buildStrandCurves — cat's ears", () => {
  const { mesh, lobeVertices } = trefoilFanMesh();
  const topology = solveKnot(mesh);
  const build = (params: Partial<RibbonParams>): StrandCurve[] => buildStrandCurves(mesh, topology, params);

  test("keep the centreline of Round and point at the vertex of every wall-to-wall corner", () => {
    const eared = build({ vertexCornerStyle: "catsEar", earReach: 0.6 });

    expect(withoutEars(eared)).toEqual(build({ vertexCornerStyle: "round" }));
    const found = ears(eared);
    expect(found).toHaveLength(3);
    for (const id of lobeVertices) {
      const { x, y } = mesh.getVertex(id)!;
      expect(found.some(({ vertex }) => vertex.x === x && vertex.y === y)).toBe(true);
    }
    expect(found.every(({ reach }) => reach === 0.6)).toBe(true);
  });

  test("apply to a single vertex through its override", () => {
    const { mesh: own, lobeVertices: lobes } = trefoilFanMesh();
    own.setVertexCornerStyle(lobes[1]!, "catsEar");
    expect(ears(buildStrandCurves(own, solveKnot(own)))).toHaveLength(1);
  });

  test("are Round when the reach is 0", () => {
    expect(build({ vertexCornerStyle: "catsEar", earReach: 0 })).toEqual(build({ vertexCornerStyle: "round" }));
  });
});

describe("resolveRibbonParams — earReach", () => {
  test("defaults to 0.8 and must lie in [0, 1]", () => {
    expect(resolveRibbonParams().earReach).toBe(0.8);
    for (const earReach of [-0.1, 1.1, Number.NaN]) {
      expect(() => resolveRibbonParams({ earReach })).toThrow("earReach must be a finite number in [0, 1]");
    }
  });
});
