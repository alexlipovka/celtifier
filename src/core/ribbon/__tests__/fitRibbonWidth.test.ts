import { describe, expect, test } from "bun:test";
import {
  HalfEdgeMesh,
  MAX_RIBBON_WIDTH,
  buildStrandCurves,
  dist,
  evalCubicBezier,
  fitRibbonWidth,
  generateImageMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generateTriangularMesh,
  solveKnot,
} from "../../index.ts";
import type { EdgeState, FitRibbonWidthOptions, RibbonParams } from "../../index.ts";

function fit(mesh: HalfEdgeMesh, params: Partial<RibbonParams> = {}, options?: FitRibbonWidthOptions) {
  return fitRibbonWidth(mesh, solveKnot(mesh), params, options);
}

function setInnerEdges(mesh: HalfEdgeMesh, state: (index: number) => EdgeState): HalfEdgeMesh {
  mesh.getEdges().forEach((edge, i) => {
    if (!mesh.isBoundaryEdge(edge.id)) {
      mesh.setEdgeState(edge.id, state(i));
    }
  });
  return mesh;
}

/** Distance from each mesh vertex to the nearest centreline of the curves built at `ribbonWidth`. */
function vertexClearances(mesh: HalfEdgeMesh, params: Partial<RibbonParams>): number[] {
  const points = buildStrandCurves(mesh, solveKnot(mesh), params).flatMap((strand) =>
    strand.segments.flatMap((segment) => Array.from({ length: 200 }, (_, k) => evalCubicBezier(segment, k / 200))),
  );
  return mesh.getVertices().map((v) => Math.min(...points.map((p) => dist(p, v))));
}

describe("fitRibbonWidth", () => {
  test("a triangular lattice widens until the hole in a face closes", () => {
    // At 60 degrees the strands run straight between midpoints, leaving triangles of side 50 in the faces.
    const mesh = generateTriangularMesh({ rows: 5, cols: 6, sideLength: 100 });
    const result = fit(mesh, { weaveAngleDeg: 60 });

    expect(result.ribbonWidth).toBeCloseTo(50 / Math.sqrt(3), 0);
    expect(result.pinch?.kind).toBe("strands");
  });

  test("a roomy mesh stops at the width limit, with nothing pinching", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 1600, height: 1200 });
    expect(fit(mesh)).toEqual({ ribbonWidth: 36, pinch: null });
  });

  for (const cornerStyle of ["sharp", "pike", "pinched", "arc"] as const) {
    test(`${cornerStyle} corners that reach for a vertex still get a usable width`, () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 });
      const round = fit(mesh).ribbonWidth!;
      expect(fit(mesh, { cornerStyle }).ribbonWidth).toBeGreaterThan(round / 2);
    });
  }

  test("strands on two sides of a wall stop where their inset from it is capped", () => {
    // Faces are 40 wide and insets stop at 0.4 of the way to the centre, so 8 on each side of a wall.
    // At the default width those strands are only 14 apart: the room shows up on rebuilt curves alone.
    const mesh = setInnerEdges(generateMatrixMesh({ rows: 3, cols: 3, width: 120, height: 120 }), () => "wall");
    const result = fit(mesh);

    expect(result.ribbonWidth).toBe(16);
    expect(result.pinch?.kind).toBe("strands");
    const [a, b] = result.pinch!.between;
    expect(dist(a, b)).toBeCloseTo(16, 1);
  });

  test("a strand passing close to itself is a pinch", () => {
    // Opposite borders are 30 apart, with insets capped at 6, so the two passes are 18 apart.
    const mesh = generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 30 });
    expect(solveKnot(mesh).loopCount).toBe(1);
    const result = fit(mesh);

    expect(result.ribbonWidth).toBe(18);
    expect(result.pinch?.point.y).toBeCloseTo(15, 5);
  });

  test("strands clear every vertex, and the pinch names the one that stops them", () => {
    const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
    const { ribbonWidth, pinch } = fit(mesh);

    const clearance = Math.min(...vertexClearances(mesh, { ribbonWidth: ribbonWidth! }));
    expect(clearance).toBeGreaterThanOrEqual(ribbonWidth! / 2 - 0.02);
    expect(clearance).toBeLessThan(ribbonWidth! / 2 + 0.1);
    expect(pinch?.kind).toBe("vertex");
    expect(mesh.getVertices().some((v) => dist(v, pinch!.point) < 1e-9)).toBe(true);
  });

  const irregularMeshes: Record<string, () => HalfEdgeMesh> = {
    "perspective grid": () => generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 300 }),
    "grid mixing walls, straights and crossings": () =>
      setInnerEdges(generateMatrixMesh({ rows: 4, cols: 5, width: 200, height: 160 }), (i) =>
        i % 3 === 0 ? "wall" : i % 7 === 0 ? "straight" : "cross",
      ),
    "narrow strip": () => generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 30 }),
  };
  for (const [name, build] of Object.entries(irregularMeshes)) {
    for (const cornerStyle of ["round", "pinched"] as const) {
      test(`${name}, ${cornerStyle}: no wider ribbon fits`, () => {
        const mesh = build();
        const topology = solveKnot(mesh);
        const fits = (width: number): boolean =>
          fitRibbonWidth(mesh, topology, { cornerStyle }, { minWidth: width, maxWidth: width }).ribbonWidth !== null;
        const { ribbonWidth } = fitRibbonWidth(mesh, topology, { cornerStyle });

        expect(fits(ribbonWidth!)).toBe(true);
        for (let tenths = Math.round(ribbonWidth! * 10) + 1; tenths <= 10 * MAX_RIBBON_WIDTH; tenths++) {
          expect(fits(tenths / 10)).toBe(false);
        }
      });
    }
  }

  test("reports the pinch when not even the narrowest width fits", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 80, height: 60 });
    const result = fit(mesh, {}, { minWidth: 20 });
    expect(result.ribbonWidth).toBeNull();
    expect(result.pinch).not.toBeNull();
  });

  test("an empty mesh has no width to fit", () => {
    expect(fit(new HalfEdgeMesh())).toEqual({ ribbonWidth: null, pinch: null });
  });

  test("rejects a width range that is not one", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 40, height: 40 });
    expect(() => fit(mesh, {}, { minWidth: 10, maxWidth: 5 })).toThrow("Width range");
    expect(() => fit(mesh, {}, { minWidth: 0 })).toThrow("Width range");
  });

  test("an image mesh gets one width for its tightest spot", () => {
    const size = 64;
    const ink = Float32Array.from({ length: size * size }, (_, i) =>
      Math.max(0.2, 1 - Math.hypot((i % size) - 32, Math.floor(i / size) - 32) / 40),
    );
    const mesh = generateImageMesh(
      { width: size, height: size, darkness: ink, alpha: new Float32Array(size * size).fill(1) },
      { style: "dots", detail: 10, width: 400, height: 400 },
    );
    const { ribbonWidth, pinch } = fit(mesh);
    expect(pinch).not.toBeNull();
    expect(Math.min(...vertexClearances(mesh, { ribbonWidth: ribbonWidth! }))).toBeGreaterThanOrEqual(ribbonWidth! / 2 - 0.02);
  });
});
