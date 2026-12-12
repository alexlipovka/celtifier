import { describe, expect, test } from "bun:test";
import { countFaceComponents, solveKnot } from "../../knot/index.ts";
import { isConvexPolygon } from "../../math/index.ts";
import { subdivideCatmullClark } from "../../mesh/index.ts";
import {
  BRAID_FRIEZE_PRESETS,
  type BraidFriezePreset,
  MAX_BRAID_ROWS,
  MIN_BRAID_BAYS,
  MIN_BRAID_PERIOD,
  MIN_BRAID_ROWS,
  generateBraidFriezeMesh,
  isBraidFriezePreset,
} from "../braidFrieze.ts";

describe("braidFrieze presets and constants", () => {
  test("exports expected bounds and preset metadata", () => {
    expect(MIN_BRAID_ROWS).toBe(2);
    expect(MAX_BRAID_ROWS).toBe(8);
    expect(MIN_BRAID_BAYS).toBe(2);
    expect(MIN_BRAID_PERIOD).toBe(2);

    expect(BRAID_FRIEZE_PRESETS).toEqual([
      { id: "mercat1of3", label: "Mercat 1-of-3" },
      { id: "full", label: "Full Braid" },
      { id: "alternatingWave", label: "Alternating Wave" },
      { id: "periodic", label: "Periodic" },
    ]);

    expect(isBraidFriezePreset("mercat1of3")).toBe(true);
    expect(isBraidFriezePreset("full")).toBe(true);
    expect(isBraidFriezePreset("alternatingWave")).toBe(true);
    expect(isBraidFriezePreset("periodic")).toBe(true);
    expect(isBraidFriezePreset("unknown")).toBe(false);
    expect(isBraidFriezePreset(123)).toBe(false);
    expect(isBraidFriezePreset(null)).toBe(false);
  });
});

describe("generateBraidFriezeMesh", () => {
  test("full preset creates rows * bays convex faces, valid manifold, zero interior walls, and solves", () => {
    const rows = 3;
    const bays = 4;
    const mesh = generateBraidFriezeMesh({ rows, bays, preset: "full" });

    expect(mesh.getFaces()).toHaveLength(rows * bays);
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(6);
      expect(isConvexPolygon(verts)).toBe(true);
    }

    for (const he of mesh.getHalfEdges()) {
      expect(mesh.getHalfEdge(he.twin)?.twin).toBe(he.id);
      expect(mesh.getHalfEdge(he.next)?.prev).toBe(he.id);
      expect(mesh.getHalfEdge(he.prev)?.next).toBe(he.id);
    }

    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBeGreaterThan(0);
    expect(interiorEdges.every((e) => e.state === "cross")).toBe(true);

    const knot = solveKnot(mesh);
    expect(knot.loopCount).toBeGreaterThan(0);
    expect(knot.crossings.length).toBe(interiorEdges.length);
  });

  test("mercat1of3 is the default preset, removes 1-of-3 rungs per band, and keeps horizontal rails as cross", () => {
    const rows = 3;
    const bays = 5;
    const defaultMesh = generateBraidFriezeMesh({ rows, bays });
    const explicitMesh = generateBraidFriezeMesh({ rows, bays, preset: "mercat1of3" });

    const defaultStates = defaultMesh.getEdges().map((e) => e.state);
    const explicitStates = explicitMesh.getEdges().map((e) => e.state);
    expect(defaultStates).toEqual(explicitStates);

    const interiorEdges = defaultMesh.getEdges().filter((e) => !defaultMesh.isBoundaryEdge(e.id));
    const verticalRails = interiorEdges.filter((e) => {
      const [a, b] = defaultMesh.getEdgeEndpoints(e.id);
      return Math.abs(a.x - b.x) <= 1e-6;
    });
    expect(verticalRails).toHaveLength(rows * (bays - 1));
    expect(verticalRails.every((e) => e.state === "cross")).toBe(true);

    const rungs = interiorEdges
      .filter((e) => {
        const [a, b] = defaultMesh.getEdgeEndpoints(e.id);
        return Math.abs(a.x - b.x) > 1e-6;
      })
      .map((e) => {
        const [a, b] = defaultMesh.getEdgeEndpoints(e.id);
        return { edge: e, midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
      });
    expect(rungs).toHaveLength((rows - 1) * (2 * bays - 1));

    const minMidY = Math.min(...rungs.map((r) => r.midY));
    const bands = Array.from({ length: rows - 1 }, () => [] as typeof rungs);
    for (const r of rungs) {
      const band = Math.round((r.midY - minMidY) / (1.5 * 36));
      bands[band]!.push(r);
    }

    // Band 0 (9 rungs): indices 0, 3, 6 are walls
    const band0 = bands[0]!.sort((a, b) => a.midX - b.midX);
    expect(band0.map((r) => r.edge.state)).toEqual([
      "wall",
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
    ]);

    // Band 1 (9 rungs): indices 2, 5, 8 are walls
    const band1 = bands[1]!.sort((a, b) => a.midX - b.midX);
    expect(band1.map((r) => r.edge.state)).toEqual([
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
      "wall",
    ]);

    const crossCount = interiorEdges.filter((e) => e.state === "cross").length;
    const knot = solveKnot(defaultMesh);
    expect(knot.loopCount).toBeGreaterThan(0);
    expect(knot.crossings).toHaveLength(crossCount);
  });

  test("alternatingWave removes alternating rungs per band and solves", () => {
    const rows = 3;
    const bays = 4;
    const mesh = generateBraidFriezeMesh({ rows, bays, preset: "alternatingWave" });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const rungs = interiorEdges
      .filter((e) => {
        const [a, b] = mesh.getEdgeEndpoints(e.id);
        return Math.abs(a.x - b.x) > 1e-6;
      })
      .map((e) => {
        const [a, b] = mesh.getEdgeEndpoints(e.id);
        return { edge: e, midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
      });
    const minMidY = Math.min(...rungs.map((r) => r.midY));
    const band0 = rungs
      .filter((r) => Math.round((r.midY - minMidY) / (1.5 * 36)) === 0)
      .sort((a, b) => a.midX - b.midX);
    const band1 = rungs
      .filter((r) => Math.round((r.midY - minMidY) / (1.5 * 36)) === 1)
      .sort((a, b) => a.midX - b.midX);

    // 7 rungs per band: band 0 removes 0,2,4,6; band 1 removes 1,3,5
    expect(band0.map((r) => r.edge.state)).toEqual([
      "wall",
      "cross",
      "wall",
      "cross",
      "wall",
      "cross",
      "wall",
    ]);
    expect(band1.map((r) => r.edge.state)).toEqual([
      "cross",
      "wall",
      "cross",
      "wall",
      "cross",
      "wall",
      "cross",
    ]);
    expect(solveKnot(mesh).loopCount).toBeGreaterThan(0);
  });

  test("periodic preset respects period and offset shifts", () => {
    const rows = 2;
    const bays = 5; // 9 rungs in band 0
    const base = generateBraidFriezeMesh({ rows, bays, preset: "periodic", period: 4, offset: 0 });
    const shifted = generateBraidFriezeMesh({ rows, bays, preset: "periodic", period: 4, offset: 2 });
    const wrapped = generateBraidFriezeMesh({ rows, bays, preset: "periodic", period: 4, offset: 4 });

    const getBand0States = (mesh: ReturnType<typeof generateBraidFriezeMesh>) =>
      mesh
        .getEdges()
        .filter((e) => !mesh.isBoundaryEdge(e.id))
        .filter((e) => {
          const [a, b] = mesh.getEdgeEndpoints(e.id);
          return Math.abs(a.x - b.x) > 1e-6;
        })
        .map((e) => {
          const [a, b] = mesh.getEdgeEndpoints(e.id);
          return { state: e.state, midX: (a.x + b.x) / 2 };
        })
        .sort((a, b) => a.midX - b.midX)
        .map((r) => r.state);

    // offset 0 -> walls at 0, 4, 8
    expect(getBand0States(base)).toEqual([
      "wall",
      "cross",
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
      "cross",
      "wall",
    ]);
    // offset 2 -> walls at 2, 6
    expect(getBand0States(shifted)).toEqual([
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
      "cross",
      "wall",
      "cross",
      "cross",
    ]);
    // offset 4 wraps back to offset 0 for period 4
    expect(getBand0States(wrapped)).toEqual(getBand0States(base));
  });

  test("stays single connected face component across rows 2..8 and presets, and subdivides cleanly", () => {
    const presets: BraidFriezePreset[] = ["full", "mercat1of3", "alternatingWave", "periodic"];
    for (let rows = MIN_BRAID_ROWS; rows <= MAX_BRAID_ROWS; rows++) {
      for (const preset of presets) {
        const mesh = generateBraidFriezeMesh({ rows, bays: 3, preset, period: 3, offset: 1 });
        expect(mesh.getFaces()).toHaveLength(rows * 3);
        expect(countFaceComponents(mesh)).toBe(1);
        expect(solveKnot(mesh).loopCount).toBeGreaterThan(0);
      }
    }

    const base = generateBraidFriezeMesh({
      rows: 3,
      bays: 3,
      preset: "mercat1of3",
      cellRadius: 24,
      origin: { x: 100, y: 50 },
    });
    const minX = Math.min(...base.getVertices().map((v) => v.x));
    const minY = Math.min(...base.getVertices().map((v) => v.y));
    expect(minX).toBeCloseTo(100, 9);
    expect(minY).toBeCloseTo(50, 9);

    const subdivided = subdivideCatmullClark(base);
    expect(subdivided.getFaces()).toHaveLength(base.getFaces().length * 6);
    expect(countFaceComponents(subdivided)).toBe(1);
    expect(solveKnot(subdivided).loopCount).toBeGreaterThan(0);
  });

  test("validates rows, bays, preset, period, offset, cellRadius, and origin", () => {
    expect(() => generateBraidFriezeMesh({ rows: 1, bays: 3 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 0, bays: 3 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 9, bays: 3 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 2.5, bays: 3 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: Number.NaN, bays: 3 })).toThrow();

    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 1 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 0 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 2.5 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: Number.NaN })).toThrow();

    expect(() =>
      generateBraidFriezeMesh({ rows: 3, bays: 3, preset: "unknown" as BraidFriezePreset }),
    ).toThrow();

    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, period: 1 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, period: 0 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, period: 2.5 })).toThrow();

    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, offset: -1 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, offset: 0.5 })).toThrow();

    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, cellRadius: 0 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, cellRadius: -5 })).toThrow();
    expect(() => generateBraidFriezeMesh({ rows: 3, bays: 3, cellRadius: Number.NaN })).toThrow();
    expect(() =>
      generateBraidFriezeMesh({ rows: 3, bays: 3, cellRadius: Number.POSITIVE_INFINITY }),
    ).toThrow();

    expect(() =>
      generateBraidFriezeMesh({ rows: 3, bays: 3, origin: { x: Number.NaN, y: 0 } }),
    ).toThrow();
    expect(() =>
      generateBraidFriezeMesh({ rows: 3, bays: 3, origin: { x: 0, y: Number.POSITIVE_INFINITY } }),
    ).toThrow();
  });
});
