import { describe, expect, test } from "bun:test";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { cubicBezierTangent, dot, len, normalize, perp, sub } from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { buildStrandCurves, DEFAULT_RIBBON_PARAMS } from "../index.ts";

function assertFiniteVec2(v: Vec2): void {
  expect(Number.isFinite(v.x)).toBe(true);
  expect(Number.isFinite(v.y)).toBe(true);
}

function assertFiniteBezier(b: CubicBezier): void {
  assertFiniteVec2(b.p0);
  assertFiniteVec2(b.p1);
  assertFiniteVec2(b.p2);
  assertFiniteVec2(b.p3);
}

describe("buildStrandCurves — empty & validation", () => {
  test("returns empty array for empty mesh and topology", () => {
    const mesh = new HalfEdgeMesh();
    const topology = solveKnot(mesh);

    const curves = buildStrandCurves(mesh, topology);
    expect(curves).toEqual([]);
    expect(DEFAULT_RIBBON_PARAMS).toEqual({
      ribbonWidth: 10,
      crossingGap: 4,
      weaveAngleDeg: 45,
      tension: 0.55,
      cornerStyle: "round",
    });
  });

  test("rejects invalid ribbon parameters", () => {
    const mesh = new HalfEdgeMesh();
    const topology = solveKnot(mesh);

    expect(() => buildStrandCurves(mesh, topology, { ribbonWidth: 0 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { ribbonWidth: -2 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { ribbonWidth: Number.NaN })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { crossingGap: -1 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { crossingGap: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { weaveAngleDeg: 0 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { weaveAngleDeg: 90 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { weaveAngleDeg: -15 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { tension: 0 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { tension: -0.2 })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { tension: Number.NaN })).toThrow();
    expect(() => buildStrandCurves(mesh, topology, { tension: 2 })).toThrow();
    expect(() =>
      buildStrandCurves(mesh, topology, { cornerStyle: "bevel" as "round" }),
    ).toThrow();
  });
});

describe("buildStrandCurves — wall reflections and closed loops", () => {
  test("1x1 square produces 1 closed G1-continuous loop tangent to edge midpoints", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topology = solveKnot(mesh);

    const curves = buildStrandCurves(mesh, topology);
    expect(curves).toHaveLength(1);

    const strand = topology.strands[0]!;
    const curve = curves[0]!;
    expect(curve.strandId).toBe(strand.id);
    expect(curve.segments).toHaveLength(4);

    for (let i = 0; i < curve.segments.length; i++) {
      const seg = curve.segments[i]!;
      const next = curve.segments[(i + 1) % curve.segments.length]!;
      const step = strand.steps[i]!;
      assertFiniteBezier(seg);

      const expectedStart = mesh.getEdgeMidpoint(mesh.getHalfEdge(step.halfEdgeId)!.edge);
      const expectedEnd = mesh.getEdgeMidpoint(step.targetEdgeId);
      expect(seg.p0.x).toBeCloseTo(expectedStart.x, 10);
      expect(seg.p0.y).toBeCloseTo(expectedStart.y, 10);
      expect(seg.p3.x).toBeCloseTo(expectedEnd.x, 10);
      expect(seg.p3.y).toBeCloseTo(expectedEnd.y, 10);
      expect(seg.p3).toEqual(next.p0);

      // G1 continuity across round wall reflection
      const tOut = cubicBezierTangent(seg, 1);
      const tIn = cubicBezierTangent(next, 0);
      expect(len(tOut)).toBeCloseTo(1, 9);
      expect(dot(tOut, tIn)).toBeCloseTo(1, 9);

      // Parallel to wall edge
      const [va, vb] = mesh.getEdgeEndpoints(step.targetEdgeId);
      const edgeDir = normalize(sub(vb, va));
      expect(Math.abs(dot(tOut, edgeDir))).toBeCloseTo(1, 9);
    }
  });
});

describe("buildStrandCurves — crossing tangents and G1 continuity", () => {
  test("maintains G1 continuity and weaveAngleDeg crossing geometry across all crossings", () => {
    for (const [rows, cols, weaveAngleDeg] of [
      [1, 2, 45],
      [3, 4, 45],
      [2, 3, 30],
      [2, 2, 60],
    ] as const) {
      const mesh = generateMatrixMesh({ rows, cols, width: 200, height: 150 });
      const topology = solveKnot(mesh);
      const curves = buildStrandCurves(mesh, topology, { weaveAngleDeg });
      const curveById = new Map(curves.map((c) => [c.strandId, c]));

      expect(curves).toHaveLength(topology.strands.length);
      expect(topology.crossings.length).toBeGreaterThan(0);

      const thetaRad = (weaveAngleDeg * Math.PI) / 180;
      const expectedEdgeCos = Math.cos(thetaRad);
      const expectedCrossCos = Math.cos(2 * thetaRad);

      for (const crossing of topology.crossings) {
        const overCurve = curveById.get(crossing.overStrandId)!;
        const underCurve = curveById.get(crossing.underStrandId)!;
        const overIn = overCurve.segments[crossing.overStepIndex]!;
        const overOut =
          overCurve.segments[(crossing.overStepIndex + 1) % overCurve.segments.length]!;
        const underIn = underCurve.segments[crossing.underStepIndex]!;
        const underOut =
          underCurve.segments[(crossing.underStepIndex + 1) % underCurve.segments.length]!;

        assertFiniteBezier(overIn);
        assertFiniteBezier(overOut);
        assertFiniteBezier(underIn);
        assertFiniteBezier(underOut);

        expect(overIn.p3).toEqual(crossing.midpoint);
        expect(overOut.p0).toEqual(crossing.midpoint);
        expect(underIn.p3).toEqual(crossing.midpoint);
        expect(underOut.p0).toEqual(crossing.midpoint);

        const tOverIn = cubicBezierTangent(overIn, 1);
        const tOverOut = cubicBezierTangent(overOut, 0);
        const tUnderIn = cubicBezierTangent(underIn, 1);
        const tUnderOut = cubicBezierTangent(underOut, 0);

        expect(dot(tOverIn, tOverOut)).toBeCloseTo(1, 9);
        expect(dot(tUnderIn, tUnderOut)).toBeCloseTo(1, 9);

        const [va, vb] = mesh.getEdgeEndpoints(crossing.edgeId);
        const edgeDir = normalize(sub(vb, va));
        expect(Math.abs(dot(tOverOut, edgeDir))).toBeCloseTo(expectedEdgeCos, 9);
        expect(Math.abs(dot(tUnderOut, edgeDir))).toBeCloseTo(expectedEdgeCos, 9);
        expect(dot(tOverOut, tUnderOut)).toBeCloseTo(expectedCrossCos, 9);
      }
    }
  });
});

describe("buildStrandCurves — straight and interior wall transitions", () => {
  test("straight interior edge passes smoothly with G1 continuity perpendicular to shared edge on uniform grid", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const interiorEdge = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeState(interiorEdge.id, "straight");

    const topology = solveKnot(mesh);
    expect(topology.crossings).toHaveLength(0);
    expect(topology.strands).toHaveLength(1);

    const curves = buildStrandCurves(mesh, topology);
    expect(curves).toHaveLength(1);

    const [va, vb] = mesh.getEdgeEndpoints(interiorEdge.id);
    const sharedEdgeDir = normalize(sub(vb, va));

    for (let s = 0; s < topology.strands.length; s++) {
      const strand = topology.strands[s]!;
      const curve = curves[s]!;
      expect(curve.segments).toHaveLength(strand.steps.length);

      for (let i = 0; i < strand.steps.length; i++) {
        const step = strand.steps[i]!;
        const seg = curve.segments[i]!;
        const next = curve.segments[(i + 1) % curve.segments.length]!;
        assertFiniteBezier(seg);
        expect(seg.p3).toEqual(next.p0);

        if (step.transition === "straight") {
          const tIn = cubicBezierTangent(seg, 1);
          const tOut = cubicBezierTangent(next, 0);
          expect(dot(tIn, tOut)).toBeCloseTo(1, 9);
          // On a symmetric 1x2 grid, straight transition tangent is orthogonal to the vertical shared edge
          expect(Math.abs(dot(tIn, sharedEdgeDir))).toBeCloseTo(0, 9);
        }
      }
    }
  });

  test("mixed cross, interior wall, and straight transitions on a 2x2 grid stay finite and G1-continuous", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBe(4);
    mesh.setEdgeState(interiorEdges[0]!.id, "wall");
    mesh.setEdgeState(interiorEdges[1]!.id, "straight");

    const topology = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topology);
    expect(curves).toHaveLength(topology.strands.length);

    for (let s = 0; s < topology.strands.length; s++) {
      const strand = topology.strands[s]!;
      const curve = curves[s]!;
      for (let i = 0; i < curve.segments.length; i++) {
        const seg = curve.segments[i]!;
        const next = curve.segments[(i + 1) % curve.segments.length]!;
        assertFiniteBezier(seg);
        expect(seg.p3).toEqual(next.p0);
        const tIn = cubicBezierTangent(seg, 1);
        const tOut = cubicBezierTangent(next, 0);
        expect(dot(tIn, tOut)).toBeCloseTo(1, 9);
      }
    }
  });
});

describe("buildStrandCurves — corner styles", () => {
  test("supports distinct round, sharp, and pike corner styles while keeping crossings G1", () => {
    const sqMesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const sqTopo = solveKnot(sqMesh);

    const roundCurves = buildStrandCurves(sqMesh, sqTopo, { cornerStyle: "round" });
    const sharpCurves = buildStrandCurves(sqMesh, sqTopo, { cornerStyle: "sharp" });
    const pikeCurves = buildStrandCurves(sqMesh, sqTopo, { cornerStyle: "pike" });

    expect(roundCurves[0]!.segments).not.toEqual(sharpCurves[0]!.segments);
    expect(sharpCurves[0]!.segments).not.toEqual(pikeCurves[0]!.segments);
    expect(roundCurves[0]!.segments).not.toEqual(pikeCurves[0]!.segments);

    // Check sharp corner tangents follow chords
    const sharpSegs = sharpCurves[0]!.segments;
    for (let i = 0; i < sharpSegs.length; i++) {
      const seg = sharpSegs[i]!;
      const next = sharpSegs[(i + 1) % sharpSegs.length]!;
      assertFiniteBezier(seg);
      const tIn = cubicBezierTangent(seg, 1);
      const tOut = cubicBezierTangent(next, 0);
      expect(dot(tIn, tOut)).toBeLessThan(0.9);
      expect(dot(tIn, normalize(sub(seg.p3, seg.p0)))).toBeCloseTo(1, 6);
      expect(dot(tOut, normalize(sub(next.p3, next.p0)))).toBeCloseTo(1, 6);
    }

    // Check pike corner cusps point outward on arrival and inward on departure
    const pikeSegs = pikeCurves[0]!.segments;
    const steps = sqTopo.strands[0]!.steps;
    for (let i = 0; i < pikeSegs.length; i++) {
      const seg = pikeSegs[i]!;
      const next = pikeSegs[(i + 1) % pikeSegs.length]!;
      const step = steps[i]!;
      assertFiniteBezier(seg);
      const he = sqMesh.getHalfEdge(step.targetHalfEdgeId)!;
      const a = sqMesh.getVertex(he.origin)!;
      const b = sqMesh.getHalfEdgeDest(he.id);
      const inNormal = perp(normalize(sub(b, a)));
      const tIn = cubicBezierTangent(seg, 1);
      const tOut = cubicBezierTangent(next, 0);
      expect(dot(tIn, inNormal)).toBeLessThan(-0.5);
      expect(dot(tOut, inNormal)).toBeGreaterThan(0.5);
    }

    // Crossings remain G1 continuous even with sharp or pike wall corners
    const gridMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const gridTopo = solveKnot(gridMesh);
    for (const cornerStyle of ["sharp", "pike"] as const) {
      const curves = buildStrandCurves(gridMesh, gridTopo, { cornerStyle });
      const curveById = new Map(curves.map((c) => [c.strandId, c]));
      for (const crossing of gridTopo.crossings) {
        const overCurve = curveById.get(crossing.overStrandId)!;
        const inSeg = overCurve.segments[crossing.overStepIndex]!;
        const outSeg = overCurve.segments[(crossing.overStepIndex + 1) % overCurve.segments.length]!;
        expect(dot(cubicBezierTangent(inSeg, 1), cubicBezierTangent(outSeg, 0))).toBeCloseTo(1, 9);
      }
    }
  });
});

describe("buildStrandCurves — scale invariance and irregular meshes", () => {
  test("control points scale linearly across 0.01x, 1x, and 1000x meshes with zero hardcoded constants", () => {
    const baseMesh = generateMatrixMesh({ rows: 3, cols: 4, width: 100, height: 100 });
    const baseTopo = solveKnot(baseMesh);

    for (const cornerStyle of ["round", "sharp", "pike"] as const) {
      const baseCurves = buildStrandCurves(baseMesh, baseTopo, { cornerStyle });

      for (const factor of [0.01, 1000]) {
        const scaledMesh = generateMatrixMesh({
          rows: 3,
          cols: 4,
          width: 100 * factor,
          height: 100 * factor,
        });
        const scaledTopo = solveKnot(scaledMesh);
        const scaledCurves = buildStrandCurves(scaledMesh, scaledTopo, { cornerStyle });

        expect(scaledCurves).toHaveLength(baseCurves.length);
        for (let s = 0; s < baseCurves.length; s++) {
          const bSegs = baseCurves[s]!.segments;
          const sSegs = scaledCurves[s]!.segments;
          expect(sSegs).toHaveLength(bSegs.length);
          for (let i = 0; i < bSegs.length; i++) {
            const b = bSegs[i]!;
            const sc = sSegs[i]!;
            assertFiniteBezier(sc);
            expect(sc.p0.x).toBeCloseTo(b.p0.x * factor, 5);
            expect(sc.p0.y).toBeCloseTo(b.p0.y * factor, 5);
            expect(sc.p1.x).toBeCloseTo(b.p1.x * factor, 5);
            expect(sc.p1.y).toBeCloseTo(b.p1.y * factor, 5);
            expect(sc.p2.x).toBeCloseTo(b.p2.x * factor, 5);
            expect(sc.p2.y).toBeCloseTo(b.p2.y * factor, 5);
            expect(sc.p3.x).toBeCloseTo(b.p3.x * factor, 5);
            expect(sc.p3.y).toBeCloseTo(b.p3.y * factor, 5);
          }
        }
      }
    }
  });

  test("produces finite closed curves with G1 crossings on polar ring, perspective, hexagonal, and skewed triangle meshes", () => {
    const skewedTri = new HalfEdgeMesh();
    const v0 = skewedTri.addVertex({ x: 0, y: 0 }).id;
    const v1 = skewedTri.addVertex({ x: 200, y: 10 }).id;
    const v2 = skewedTri.addVertex({ x: 180, y: 60 }).id;
    const v3 = skewedTri.addVertex({ x: 20, y: 120 }).id;
    skewedTri.addFace([v0, v1, v2]);
    skewedTri.addFace([v0, v2, v3]);

    const meshes = [
      generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 30, outerRadius: 150 }),
      generatePerspectiveMesh({ rows: 3, cols: 4, width: 300, height: 240, topScale: 0.35 }),
      generateHexagonalMesh({ rows: 2, cols: 3, radius: 40 }),
      skewedTri,
    ];

    for (const mesh of meshes) {
      const topology = solveKnot(mesh);
      const curves = buildStrandCurves(mesh, topology);
      expect(curves).toHaveLength(topology.strands.length);

      const curveById = new Map(curves.map((c) => [c.strandId, c]));
      for (const curve of curves) {
        for (let i = 0; i < curve.segments.length; i++) {
          const seg = curve.segments[i]!;
          const next = curve.segments[(i + 1) % curve.segments.length]!;
          assertFiniteBezier(seg);
          expect(seg.p3).toEqual(next.p0);
        }
      }

      for (const crossing of topology.crossings) {
        const overCurve = curveById.get(crossing.overStrandId)!;
        const inSeg = overCurve.segments[crossing.overStepIndex]!;
        const outSeg = overCurve.segments[(crossing.overStepIndex + 1) % overCurve.segments.length]!;
        expect(dot(cubicBezierTangent(inSeg, 1), cubicBezierTangent(outSeg, 0))).toBeCloseTo(1, 9);
      }
    }
  });
});
