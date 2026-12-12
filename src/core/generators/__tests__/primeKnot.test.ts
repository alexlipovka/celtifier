import { describe, expect, test } from "bun:test";
import { DEFAULT_RIBBON_PARAMS } from "../../curves/index.ts";
import { buildKnotFabricationOutlines } from "../../fabrication/index.ts";
import { analyzeKnotInvariants, solveKnot, type LaurentPoly } from "../../knot/index.ts";
import { dist, isConvexPolygon, isSelfIntersectingPolygon } from "../../math/index.ts";
import { subdivideCatmullClark } from "../../mesh/index.ts";
import { buildKnotMesh3d } from "../../mesh3d/index.ts";
import { buildKnotGeometry } from "../../ribbon/index.ts";
import {
  PRIME_KNOT_PRESETS,
  generatePrimeKnotMesh,
  isPrimeKnotId,
  type PrimeKnotId,
} from "../primeKnot.ts";

describe("primeKnot presets & guard", () => {
  test("exposes all 15 prime knot and Hopf link presets in Rolfsen order", () => {
    expect(PRIME_KNOT_PRESETS).toEqual([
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
    ]);

    for (const preset of PRIME_KNOT_PRESETS) {
      expect(isPrimeKnotId(preset.id)).toBe(true);
    }
    expect(isPrimeKnotId("0_1")).toBe(false);
    expect(isPrimeKnotId("8_1")).toBe(false);
    expect(isPrimeKnotId("")).toBe(false);
    expect(isPrimeKnotId(null)).toBe(false);
    expect(isPrimeKnotId(3)).toBe(false);
  });
});

const EXPECTED_JONES_POLYNOMIALS: Record<PrimeKnotId, LaurentPoly> = {
  "2^2_1": new Map([
    [1, -1],
    [5, -1],
  ]),
  "3_1": new Map([
    [-8, -1],
    [-6, 1],
    [-2, 1],
  ]),
  "4_1": new Map([
    [-4, 1],
    [-2, -1],
    [0, 1],
    [2, -1],
    [4, 1],
  ]),
  "5_1": new Map([
    [-14, -1],
    [-12, 1],
    [-10, -1],
    [-8, 1],
    [-4, 1],
  ]),
  "5_2": new Map([
    [-12, -1],
    [-10, 1],
    [-8, -1],
    [-6, 2],
    [-4, -1],
    [-2, 1],
  ]),
  "6_1": new Map([
    [-8, 1],
    [-6, -1],
    [-4, 1],
    [-2, -2],
    [0, 2],
    [2, -1],
    [4, 1],
  ]),
  "6_2": new Map([
    [-2, 1],
    [0, -1],
    [2, 2],
    [4, -2],
    [6, 2],
    [8, -2],
    [10, 1],
  ]),
  "6_3": new Map([
    [-6, -1],
    [-4, 2],
    [-2, -2],
    [0, 3],
    [2, -2],
    [4, 2],
    [6, -1],
  ]),
  "7_1": new Map([
    [-20, -1],
    [-18, 1],
    [-16, -1],
    [-14, 1],
    [-12, -1],
    [-10, 1],
    [-6, 1],
  ]),
  "7_2": new Map([
    [-16, -1],
    [-14, 1],
    [-12, -1],
    [-10, 2],
    [-8, -2],
    [-6, 2],
    [-4, -1],
    [-2, 1],
  ]),
  "7_3": new Map([
    [-18, -1],
    [-16, 1],
    [-14, -2],
    [-12, 3],
    [-10, -2],
    [-8, 2],
    [-6, -1],
    [-4, 1],
  ]),
  "7_4": new Map([
    [-16, -1],
    [-14, 1],
    [-12, -2],
    [-10, 3],
    [-8, -2],
    [-6, 3],
    [-4, -2],
    [-2, 1],
  ]),
  "7_5": new Map([
    [-18, -1],
    [-16, 2],
    [-14, -3],
    [-12, 3],
    [-10, -3],
    [-8, 3],
    [-6, -1],
    [-4, 1],
  ]),
  "7_6": new Map([
    [-12, -1],
    [-10, 2],
    [-8, -3],
    [-6, 4],
    [-4, -3],
    [-2, 3],
    [0, -2],
    [2, 1],
  ]),
  "7_7": new Map([
    [-6, -1],
    [-4, 3],
    [-2, -3],
    [0, 4],
    [2, -4],
    [4, 3],
    [6, -2],
    [8, 1],
  ]),
};

describe("generatePrimeKnotMesh", () => {
  test("validates knot, size, and origin", () => {
    expect(() => generatePrimeKnotMesh({ knot: "0_1" as PrimeKnotId })).toThrow();
    expect(() => generatePrimeKnotMesh({ knot: "bogus" as PrimeKnotId })).toThrow();
    expect(() => generatePrimeKnotMesh({ knot: "3_1", size: 0 })).toThrow();
    expect(() => generatePrimeKnotMesh({ knot: "3_1", size: -100 })).toThrow();
    expect(() => generatePrimeKnotMesh({ knot: "3_1", size: Number.NaN })).toThrow();
    expect(() => generatePrimeKnotMesh({ knot: "3_1", size: Number.POSITIVE_INFINITY })).toThrow();
    expect(() =>
      generatePrimeKnotMesh({ knot: "3_1", origin: { x: Number.NaN, y: 0 } }),
    ).toThrow();
    expect(() =>
      generatePrimeKnotMesh({ knot: "3_1", origin: { x: 0, y: Number.POSITIVE_INFINITY } }),
    ).toThrow();
  });

  test("generates star torus knots (3_1, 5_1, 7_1) centered at origin with radius size/2 and exact invariants", () => {
    const cases: { id: PrimeKnotId; spokes: number }[] = [
      { id: "3_1", spokes: 3 },
      { id: "5_1", spokes: 5 },
      { id: "7_1", spokes: 7 },
    ];
    const origin = { x: 40, y: -25 };
    const size = 200;

    for (const { id, spokes } of cases) {
      const preset = PRIME_KNOT_PRESETS.find((p) => p.id === id)!;
      const mesh = generatePrimeKnotMesh({ knot: id, size, origin });

      expect(mesh.getFaces()).toHaveLength(spokes);
      expect(mesh.getVertices()).toHaveLength(spokes + 1);

      for (const face of mesh.getFaces()) {
        const verts = mesh.getFaceVertices(face.id);
        expect(verts).toHaveLength(3);
        expect(isConvexPolygon(verts)).toBe(true);
        expect(isSelfIntersectingPolygon(verts)).toBe(false);
      }

      const ringVerts = mesh.getVertices().filter((v) => dist(v, origin) > 1);
      expect(ringVerts).toHaveLength(spokes);
      for (const v of ringVerts) {
        expect(dist(v, origin)).toBeCloseTo(size / 2, 6);
      }
      // First ring vertex sits at angle -PI/2 -> (origin.x, origin.y - size/2)
      expect(
        ringVerts.some(
          (v) => Math.abs(v.x - origin.x) < 1e-6 && Math.abs(v.y - (origin.y - size / 2)) < 1e-6,
        ),
      ).toBe(true);

      const inv = analyzeKnotInvariants(mesh);
      expect(inv.strandCount).toBe(preset.strands);
      expect(inv.crossingCount).toBe(preset.crossings);
      expect(inv.reducedCrossingCount).toBe(preset.crossings);
      expect(inv.redundantCrossings).toHaveLength(0);
      expect(inv.isAlternating).toBe(true);
      expect(inv.classification?.rolfsen).toBe(preset.id);
      expect(inv.classification?.name).toBe(preset.name);
    }
  });

  test("all 15 presets produce strictly convex non-self-intersecting faces, exact Rolfsen invariants, and respect origin/size", () => {
    const origin = { x: -30, y: 55 };
    const size = 240;

    for (const preset of PRIME_KNOT_PRESETS) {
      const mesh = generatePrimeKnotMesh({ knot: preset.id, size, origin });
      const faces = mesh.getFaces();
      expect(faces.length).toBeGreaterThan(0);

      for (const face of faces) {
        const verts = mesh.getFaceVertices(face.id);
        expect(isConvexPolygon(verts)).toBe(true);
        expect(isSelfIntersectingPolygon(verts)).toBe(false);
      }

      const verts = mesh.getVertices();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const v of verts) {
        if (v.x < minX) minX = v.x;
        if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.y > maxY) maxY = v.y;
      }

      if (preset.id === "3_1" || preset.id === "5_1" || preset.id === "7_1") {
        // Star mesh centered at origin with outer radius size/2
        expect(minY).toBeCloseTo(origin.y - size / 2, 6);
      } else {
        // 2-row quad grid centered at origin: x in [origin.x - cols*cellSize/2, origin.x + cols*cellSize/2], y in [origin.y - cellSize, origin.y + cellSize]
        expect((minX + maxX) / 2).toBeCloseTo(origin.x, 6);
        expect((minY + maxY) / 2).toBeCloseTo(origin.y, 6);
        expect(maxX - minX).toBeCloseTo(size, 6);
      }

      const inv = analyzeKnotInvariants(mesh);
      expect(inv.strandCount).toBe(preset.strands);
      expect(inv.crossingCount).toBe(preset.crossings);
      expect(inv.reducedCrossingCount).toBe(preset.crossings);
      expect(inv.redundantCrossings).toHaveLength(0);
      expect(inv.isAlternating).toBe(true);
      expect(inv.jonesPolynomial).not.toBeNull();
      expect(inv.jonesPolynomial!.size).toBeGreaterThan(0);
      expect(inv.jonesPolynomial).toEqual(EXPECTED_JONES_POLYNOMIALS[preset.id]);
      expect(inv.classification?.rolfsen).toBe(preset.id);
      expect(inv.classification?.name).toBe(preset.name);
    }
  });

  test("uses default size 300 and origin (0, 0) when omitted", () => {
    const mesh = generatePrimeKnotMesh({ knot: "4_1" });
    const verts = mesh.getVertices();
    const xs = verts.map((v) => v.x);
    const ys = verts.map((v) => v.y);
    expect(Math.min(...xs)).toBeCloseTo(-150, 6);
    expect(Math.max(...xs)).toBeCloseTo(150, 6);
    expect(Math.min(...ys)).toBeCloseTo(-100, 6);
    expect(Math.max(...ys)).toBeCloseTo(100, 6);
  });

  test("downstream subdivideCatmullClark, buildKnotGeometry, buildKnotFabricationOutlines (outlined), and buildKnotMesh3d succeed across all 15 presets", () => {
    const outlinedStroke = { ribbonStyle: "outlined" as const, outlineWidth: 1.5 };

    for (const preset of PRIME_KNOT_PRESETS) {
      const mesh = generatePrimeKnotMesh({ knot: preset.id });
      const subdivided = subdivideCatmullClark(mesh);
      expect(subdivided.getFaces().length).toBeGreaterThan(mesh.getFaces().length);

      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        ...DEFAULT_RIBBON_PARAMS,
        ribbonWidth: 10,
      });
      expect(geometry.strands).toHaveLength(preset.strands);
      expect(geometry.bridges).toHaveLength(preset.crossings);

      const fab = buildKnotFabricationOutlines(geometry, {
        topology,
        ribbonStroke: outlinedStroke,
      });
      expect(fab.strands).toHaveLength(geometry.strands.length);
      expect(fab.bounds).not.toBeNull();
      for (const strandFab of fab.strands) {
        expect(strandFab.layers.map((l) => l.role)).toEqual(["outline", "fill"]);
        expect(strandFab.hairlineLoops.length).toBeGreaterThan(0);
      }

      const mesh3d = buildKnotMesh3d(geometry, {
        topology,
        ribbonStroke: outlinedStroke,
      });
      expect(mesh3d.strands).toHaveLength(geometry.strands.length);
      expect(mesh3d.bounds).not.toBeNull();
      for (const strandMesh of mesh3d.strands) {
        expect(strandMesh.shells.length).toBeGreaterThan(0);
        for (const shell of strandMesh.shells) {
          expect(shell.indices.length).toBeGreaterThan(0);
        }
      }
    }
  });
});
