import { describe, expect, test } from "bun:test";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import type { Strand, StrandStep } from "../../knot/index.ts";
import { add, cubicBezierTangent, dist, dot, len, normalize, perp, scale, sub } from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import type { EdgeState } from "../../mesh/index.ts";
import {
  buildStrandCurves,
  CORNER_STYLES,
  DEFAULT_RIBBON_PARAMS,
  isCornerStyle,
  isVertexCornerSetting,
  isVertexCornerStyle,
  trimStrandCurveEnds,
  resolveRibbonParams,
  VERTEX_CORNER_STYLES,
} from "../index.ts";
import type { StrandCurve } from "../index.ts";
import { singleWallBounces } from "../../__tests__/referenceKnots.ts";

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

function create1x2Grid(interiorState: EdgeState, height = 100) {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height });
  const interiorEdge = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
  mesh.setEdgeState(interiorEdge.id, interiorState);
  const topology = solveKnot(mesh);
  return { mesh, interiorEdge, topology };
}

function collectStraightTransitions(
  strand: Strand,
  curve: StrandCurve,
): Array<{ step: StrandStep; seg: CubicBezier; next: CubicBezier }> {
  const result: Array<{ step: StrandStep; seg: CubicBezier; next: CubicBezier }> = [];
  for (let i = 0; i < strand.steps.length; i++) {
    const step = strand.steps[i]!;
    if (step.transition !== "straight") {
      continue;
    }
    result.push({
      step,
      seg: curve.segments[i]!,
      next: curve.segments[(i + 1) % curve.segments.length]!,
    });
  }
  return result;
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
      vertexCornerStyle: "inherit",
      earReach: 0.8,
      smoothing: 0,
      strandStyle: "curved",
      crossingAngleMode: "auto",
    });
    expect(CORNER_STYLES).toEqual(["round", "sharp", "pike", "pinched", "arc"]);
    expect(VERTEX_CORNER_STYLES).toEqual(["round", "sharp", "pike", "pinched", "bevel", "catsEar"]);
    expect(isCornerStyle("arc")).toBe(true);
    expect(isCornerStyle("bevel")).toBe(false);
    expect(isVertexCornerStyle("bevel")).toBe(true);
    expect(isVertexCornerStyle("inherit")).toBe(false);
    expect(isVertexCornerStyle("arc")).toBe(false);
    expect(isVertexCornerSetting("inherit")).toBe(true);
    expect(isVertexCornerSetting("bevel")).toBe(true);
    expect(isVertexCornerSetting("arc")).toBe(false);
  });

  test("resolves and validates vertexCornerStyle and arc cornerStyle", () => {
    expect(resolveRibbonParams()).toEqual(DEFAULT_RIBBON_PARAMS);
    expect(resolveRibbonParams({ cornerStyle: "arc", vertexCornerStyle: "bevel" })).toEqual({
      ...DEFAULT_RIBBON_PARAMS,
      cornerStyle: "arc",
      vertexCornerStyle: "bevel",
    });
    expect(() => resolveRibbonParams({ vertexCornerStyle: "arc" as "inherit" })).toThrow(/vertexCornerStyle/);
    expect(() => resolveRibbonParams({ vertexCornerStyle: null as unknown as "inherit" })).toThrow(/vertexCornerStyle/);
    expect(() => resolveRibbonParams({ cornerStyle: null as unknown as "round" })).toThrow(/cornerStyle/);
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
    for (const smoothing of [-0.1, 1.1, Number.NaN, null as unknown as number, "1" as unknown as number]) {
      expect(() => buildStrandCurves(mesh, topology, { smoothing })).toThrow(/smoothing/);
    }
    for (const strandStyle of ["arabic", null, 1]) {
      expect(() => buildStrandCurves(mesh, topology, { strandStyle: strandStyle as "straight" })).toThrow(/strandStyle/);
    }
    for (const mode of ["fixed", null, 1]) {
      expect(() => buildStrandCurves(mesh, topology, { crossingAngleMode: mode as "auto" })).toThrow(/crossingAngleMode/);
    }
    expect(() =>
      buildStrandCurves(mesh, topology, { cornerStyle: "bevel" as "round" }),
    ).toThrow();
    expect(() =>
      buildStrandCurves(mesh, topology, { vertexCornerStyle: "bogus" as "inherit" }),
    ).toThrow();
  });
});

describe("buildStrandCurves — wall reflections and closed loops", () => {
  test("1x1 square produces 1 closed G1-continuous loop shifted inward from boundary walls", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topology = solveKnot(mesh);

    const curves = buildStrandCurves(mesh, topology);
    expect(curves).toHaveLength(1);

    const strand = topology.strands[0]!;
    const curve = curves[0]!;
    expect(curve.strandId).toBe(strand.id);
    expect(curve.segments).toHaveLength(4);

    const expectedOffset =
      (DEFAULT_RIBBON_PARAMS.ribbonWidth + DEFAULT_RIBBON_PARAMS.crossingGap) / 2;
    const inwardAnchor = (halfEdgeId: string, edgeId: string): Vec2 => {
      const he = mesh.requireHalfEdge(halfEdgeId);
      const origin = mesh.requireVertex(he.origin);
      const dest = mesh.getHalfEdgeDest(he.id);
      const inNormal = perp(normalize(sub(dest, origin)));
      return add(mesh.getEdgeMidpoint(edgeId), scale(inNormal, expectedOffset));
    };

    for (let i = 0; i < curve.segments.length; i++) {
      const seg = curve.segments[i]!;
      const next = curve.segments[(i + 1) % curve.segments.length]!;
      const step = strand.steps[i]!;
      assertFiniteBezier(seg);

      const expectedStart = inwardAnchor(step.halfEdgeId, mesh.getHalfEdge(step.halfEdgeId)!.edge);
      const expectedEnd = inwardAnchor(step.targetHalfEdgeId, step.targetEdgeId);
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
    const { mesh, interiorEdge, topology } = create1x2Grid("straight");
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
        const seg = curve.segments[i]!;
        const next = curve.segments[(i + 1) % curve.segments.length]!;
        assertFiniteBezier(seg);
        expect(seg.p3).toEqual(next.p0);
      }

      for (const { seg, next } of collectStraightTransitions(strand, curve)) {
        const tIn = cubicBezierTangent(seg, 1);
        const tOut = cubicBezierTangent(next, 0);
        expect(dot(tIn, tOut)).toBeCloseTo(1, 9);
        // On a symmetric 1x2 grid, straight transition tangent is orthogonal to the vertical shared edge
        expect(Math.abs(dot(tIn, sharedEdgeDir))).toBeCloseTo(0, 9);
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
    // Love Knot: a 2x3 grid whose top and bottom middle boundary edges are single-wall bounces.
    const loveMesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    const loveTopo = solveKnot(loveMesh);

    const roundCurves = buildStrandCurves(loveMesh, loveTopo, { cornerStyle: "round" });
    const sharpCurves = buildStrandCurves(loveMesh, loveTopo, { cornerStyle: "sharp" });
    const pikeCurves = buildStrandCurves(loveMesh, loveTopo, { cornerStyle: "pike" });

    expect(roundCurves[0]!.segments).not.toEqual(sharpCurves[0]!.segments);
    expect(sharpCurves[0]!.segments).not.toEqual(pikeCurves[0]!.segments);
    expect(roundCurves[0]!.segments).not.toEqual(pikeCurves[0]!.segments);

    const bounces = singleWallBounces(loveTopo.strands[0]!.steps);
    expect(bounces).toHaveLength(2);

    // Sharp bounce tangents follow the chords on both sides
    const sharp = sharpCurves[0]!;
    for (const i of bounces) {
      const end = sharp.stepEndSegmentIndices![i]!;
      const seg = sharp.segments[end]!;
      const next = sharp.segments[(end + 1) % sharp.segments.length]!;
      assertFiniteBezier(seg);
      const tIn = cubicBezierTangent(seg, 1);
      const tOut = cubicBezierTangent(next, 0);
      expect(dot(tIn, tOut)).toBeLessThan(0.9);
      expect(dot(tIn, normalize(sub(seg.p3, seg.p0)))).toBeCloseTo(1, 6);
      expect(dot(tOut, normalize(sub(next.p3, next.p0)))).toBeCloseTo(1, 6);
    }

    // Pike bounces point outward on arrival and inward on departure
    const pike = pikeCurves[0]!;
    const steps = loveTopo.strands[0]!.steps;
    for (const i of bounces) {
      const end = pike.stepEndSegmentIndices![i]!;
      const seg = pike.segments[end]!;
      const next = pike.segments[(end + 1) % pike.segments.length]!;
      const he = loveMesh.getHalfEdge(steps[i]!.targetHalfEdgeId)!;
      const a = loveMesh.getVertex(he.origin)!;
      const b = loveMesh.getHalfEdgeDest(he.id);
      const inNormal = perp(normalize(sub(b, a)));
      expect(dot(cubicBezierTangent(seg, 1), inNormal)).toBeLessThan(-0.5);
      expect(dot(cubicBezierTangent(next, 0), inNormal)).toBeGreaterThan(0.5);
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
        const scaledCurves = buildStrandCurves(scaledMesh, scaledTopo, {
          cornerStyle,
          ribbonWidth: DEFAULT_RIBBON_PARAMS.ribbonWidth * factor,
          crossingGap: DEFAULT_RIBBON_PARAMS.crossingGap * factor,
        });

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

describe("buildStrandCurves — wall and straight separation", () => {
  test("wall edges (interior and outer boundary) shift strands into each face by (ribbonWidth + crossingGap) / 2", () => {
    const { mesh, interiorEdge, topology } = create1x2Grid("wall");
    expect(topology.strands).toHaveLength(2);

    for (const [ribbonWidth, crossingGap] of [
      [10, 4],
      [10, 0],
    ] as const) {
      const expectedOffset = (ribbonWidth + crossingGap) / 2;
      const curves = buildStrandCurves(mesh, topology, { ribbonWidth, crossingGap });
      const interiorAnchors: Vec2[] = [];
      let boundaryHits = 0;

      for (let s = 0; s < topology.strands.length; s++) {
        const strand = topology.strands[s]!;
        const curve = curves[s]!;

        for (let i = 0; i < strand.steps.length; i++) {
          const step = strand.steps[i]!;
          const seg = curve.segments[i]!;
          const next = curve.segments[(i + 1) % curve.segments.length]!;
          const midpoint = mesh.getEdgeMidpoint(step.targetEdgeId);
          const he = mesh.requireHalfEdge(step.targetHalfEdgeId);
          const origin = mesh.requireVertex(he.origin);
          const dest = mesh.getHalfEdgeDest(he.id);
          const inNormal = perp(normalize(sub(dest, origin)));
          const expectedAnchor = add(midpoint, scale(inNormal, expectedOffset));

          expect(seg.p3.x).toBeCloseTo(expectedAnchor.x, 10);
          expect(seg.p3.y).toBeCloseTo(expectedAnchor.y, 10);
          expect(next.p0).toEqual(seg.p3);

          if (mesh.isBoundaryEdge(step.targetEdgeId)) {
            boundaryHits++;
          } else {
            expect(step.targetEdgeId).toBe(interiorEdge.id);
            interiorAnchors.push(seg.p3);
          }
        }
      }

      expect(boundaryHits).toBe(6);
      expect(interiorAnchors).toHaveLength(2);
      expect(dist(interiorAnchors[0]!, interiorAnchors[1]!)).toBeCloseTo(ribbonWidth + crossingGap, 10);
    }
  });

  test("interior wall offset is uniform across round, sharp, pike, and pinched corner styles", () => {
    const { mesh, topology } = create1x2Grid("wall");
    const roundCurves = buildStrandCurves(mesh, topology, { cornerStyle: "round" });

    for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
      const styledCurves = buildStrandCurves(mesh, topology, { cornerStyle });
      for (let s = 0; s < topology.strands.length; s++) {
        const strand = topology.strands[s]!;
        for (let i = 0; i < strand.steps.length; i++) {
          if (mesh.isBoundaryEdge(strand.steps[i]!.targetEdgeId)) {
            continue;
          }
          const roundSeg = roundCurves[s]!.segments[roundCurves[s]!.stepEndSegmentIndices![i]!]!;
          const styledSeg = styledCurves[s]!.segments[styledCurves[s]!.stepEndSegmentIndices![i]!]!;
          expect(styledSeg.p3.x).toBeCloseTo(roundSeg.p3.x, 10);
          expect(styledSeg.p3.y).toBeCloseTo(roundSeg.p3.y, 10);
        }
      }
      expect(styledCurves).not.toEqual(roundCurves);
    }
  });

  test("interior wall shift clamps independently per face to min(d, 0.4 * h) on tight and asymmetric cells", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 }).id;
    const v1 = mesh.addVertex({ x: 100, y: 0 }).id;
    const v2 = mesh.addVertex({ x: 100, y: 100 }).id;
    const v3 = mesh.addVertex({ x: 0, y: 100 }).id;
    const v4 = mesh.addVertex({ x: 115, y: 50 }).id;
    const wideFace = mesh.addFace([v0, v1, v2, v3]); // centroid (50, 50), h = 50, 0.4*h = 20
    const tightFace = mesh.addFace([v1, v4, v2]); // centroid (105, 50), h = 5, 0.4*h = 2
    const shared = mesh.findEdgeBetween(v1, v2)!;
    mesh.setEdgeState(shared.id, "wall");

    const topology = solveKnot(mesh);

    const anchorForFace = (
      curves: ReturnType<typeof buildStrandCurves>,
      faceId: string,
    ): Vec2 => {
      for (let s = 0; s < topology.strands.length; s++) {
        const strand = topology.strands[s]!;
        for (let i = 0; i < strand.steps.length; i++) {
          const step = strand.steps[i]!;
          if (step.targetEdgeId === shared.id && step.faceId === faceId) {
            return curves[s]!.segments[i]!.p3;
          }
        }
      }
      throw new Error(`Missing anchor for face ${faceId}`);
    };

    // d = 7: wide face takes full d = 7 (x = 93), tight face clamps to 0.4 * 5 = 2 (x = 102)
    const curvesSmall = buildStrandCurves(mesh, topology, { ribbonWidth: 10, crossingGap: 4 });
    const wideSmall = anchorForFace(curvesSmall, wideFace.id);
    const tightSmall = anchorForFace(curvesSmall, tightFace.id);
    expect(wideSmall.x).toBeCloseTo(93, 10);
    expect(wideSmall.y).toBeCloseTo(50, 10);
    expect(tightSmall.x).toBeCloseTo(102, 10);
    expect(tightSmall.y).toBeCloseTo(50, 10);

    // d = 30: wide face clamps to 0.4 * 50 = 20 (x = 80), tight face clamps to 2 (x = 102)
    const curvesLarge = buildStrandCurves(mesh, topology, { ribbonWidth: 50, crossingGap: 10 });
    const wideLarge = anchorForFace(curvesLarge, wideFace.id);
    const tightLarge = anchorForFace(curvesLarge, tightFace.id);
    expect(wideLarge.x).toBeCloseTo(80, 10);
    expect(wideLarge.y).toBeCloseTo(50, 10);
    expect(tightLarge.x).toBeCloseTo(102, 10);
    expect(tightLarge.y).toBeCloseTo(50, 10);

    // Outer boundary edges on tightFace also clamp to 0.4 * centroidInwardDist
    const outerBoundaryEdge = mesh.findEdgeBetween(v1, v4)!;
    const outerStepIdx = topology.strands
      .flatMap((strand, s) =>
        strand.steps.map((step, i) => ({ s, i, step })),
      )
      .find((e) => e.step.targetEdgeId === outerBoundaryEdge.id)!;
    const outerAnchor = curvesLarge[outerStepIdx.s]!.segments[outerStepIdx.i]!.p3;
    const outerHe = mesh.requireHalfEdge(outerStepIdx.step.targetHalfEdgeId);
    const outerInNormal = perp(
      normalize(sub(mesh.getHalfEdgeDest(outerHe.id), mesh.requireVertex(outerHe.origin))),
    );
    const outerMid = mesh.getEdgeMidpoint(outerBoundaryEdge.id);
    const outerDepth = dot(sub(mesh.getFaceCentroid(tightFace.id), outerMid), outerInNormal);
    expect(dist(outerAnchor, outerMid)).toBeCloseTo(0.4 * outerDepth, 10);
  });

  test("straight edges shift strands toward the vertex they curve around with G1 chord-bisector tangents", () => {
    const { mesh, topology } = create1x2Grid("straight");
    expect(topology.strands).toHaveLength(1);
    const strand = topology.strands[0]!;

    for (const [ribbonWidth, crossingGap] of [
      [10, 4],
      [10, 0],
    ] as const) {
      const d = (ribbonWidth + crossingGap) / 2;
      const curves = buildStrandCurves(mesh, topology, { ribbonWidth, crossingGap });
      const straightAnchors: Vec2[] = [];

      for (const { step, seg, next } of collectStraightTransitions(strand, curves[0]!)) {
        const midpoint = mesh.getEdgeMidpoint(step.targetEdgeId);
        expect(midpoint.x).toBeCloseTo(100, 10);
        expect(midpoint.y).toBeCloseTo(50, 10);

        // Anchor shifts along y toward whichever side (y=0 or y=100) the adjacent chords lie on
        const towardTop = seg.p0.y > 50 && next.p3.y > 50;
        const expectedY = towardTop ? 50 + d : 50 - d;
        expect(seg.p3.x).toBeCloseTo(100, 10);
        expect(seg.p3.y).toBeCloseTo(expectedY, 10);
        expect(next.p0).toEqual(seg.p3);
        straightAnchors.push(seg.p3);
      }

      expect(straightAnchors).toHaveLength(2);
      expect(dist(straightAnchors[0]!, straightAnchors[1]!)).toBeCloseTo(ribbonWidth + crossingGap, 10);
    }

    // Verify shifted chord-bisector G1 tangents on an asymmetric mesh
    const asym = new HalfEdgeMesh();
    const v0 = asym.addVertex({ x: 0, y: 0 }).id;
    const v1 = asym.addVertex({ x: 100, y: 0 }).id;
    const v2 = asym.addVertex({ x: 100, y: 100 }).id;
    const v3 = asym.addVertex({ x: 0, y: 100 }).id;
    const v4 = asym.addVertex({ x: 200, y: 20 }).id;
    const v5 = asym.addVertex({ x: 200, y: 120 }).id;
    asym.addFace([v0, v1, v2, v3]);
    asym.addFace([v1, v4, v5, v2]);
    const shared = asym.findEdgeBetween(v1, v2)!;
    asym.setEdgeState(shared.id, "straight");

    const asymTopo = solveKnot(asym);
    const asymCurves = buildStrandCurves(asym, asymTopo, { ribbonWidth: 10, crossingGap: 4 });
    const asymStrand = asymTopo.strands[0]!;

    for (const { seg, next } of collectStraightTransitions(asymStrand, asymCurves[0]!)) {
      const tIn = cubicBezierTangent(seg, 1);
      const tOut = cubicBezierTangent(next, 0);
      expect(dot(tIn, tOut)).toBeCloseTo(1, 10);

      const expectedBisector = normalize(
        add(normalize(sub(seg.p3, seg.p0)), normalize(sub(next.p3, next.p0))),
      );
      expect(dot(tIn, expectedBisector)).toBeCloseTo(1, 10);
    }
  });

  test("straight edge shift clamps to min(d, 0.35 * edgeLen) on short edges", () => {
    const { mesh, topology } = create1x2Grid("straight", 20);
    const strand = topology.strands[0]!;

    // edgeLen = 20, 0.35 * edgeLen = 7; d = 12 clamps to 7 -> anchors at y = 3 and y = 17
    const curves = buildStrandCurves(mesh, topology, { ribbonWidth: 20, crossingGap: 4 });
    const ys: number[] = [];

    for (const { seg } of collectStraightTransitions(strand, curves[0]!)) {
      const anchor = seg.p3;
      expect(anchor.x).toBeCloseTo(100, 10);
      ys.push(anchor.y);
    }

    ys.sort((a, b) => a - b);
    expect(ys).toHaveLength(2);
    expect(ys[0]!).toBeCloseTo(3, 10);
    expect(ys[1]!).toBeCloseTo(17, 10);
  });

  test("open strands pull free ends back across a scissors-cut gap in curved and straight styles and trim cleanly", () => {
    for (const strandStyle of ["curved", "straight"] as const) {
      for (const crossingAngleMode of ["auto", "manual"] as const) {
        const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
        const cutEdge = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
        mesh.setEdgeCut(cutEdge.id, true);
        const topo = solveKnot(mesh);
        const ribbonWidth = 10;
        const crossingGap = 4;
        const curves = buildStrandCurves(mesh, topo, {
          ribbonWidth,
          crossingGap,
          strandStyle,
          crossingAngleMode,
        });
        expect(curves).toHaveLength(1);
        const curve = curves[0]!;
        expect(curve.closed).toBe(false);
        const startPt = curve.segments[0]!.p0;
        const endPt = curve.segments[curve.segments.length - 1]!.p3;
        expect(dist(startPt, endPt)).toBeGreaterThanOrEqual(ribbonWidth + crossingGap - 0.5);

        // Trimming ends for outlined flat cap shortens endpoints and returns null if too short
        const trimmed = trimStrandCurveEnds(curve, 1.5);
        expect(trimmed).not.toBeNull();
        expect(dist(trimmed!.segments[0]!.p0, startPt)).toBeCloseTo(1.5, 1);
        expect(trimStrandCurveEnds(curve, 1000)).toBeNull();
      }
    }

    // 1-step open strand (all 4 edges cut on a 1x1 quad) stays valid and non-empty
    const quad = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    for (const e of quad.getEdges()) {
      quad.setEdgeCut(e.id, true);
    }
    const quadCurves = buildStrandCurves(quad, solveKnot(quad), { ribbonWidth: 10, crossingGap: 4 });
    expect(quadCurves).toHaveLength(4);
    for (const c of quadCurves) {
      expect(c.closed).toBe(false);
      expect(c.segments.length).toBeGreaterThanOrEqual(1);
      expect(dist(c.segments[0]!.p0, c.segments[c.segments.length - 1]!.p3)).toBeGreaterThan(10);
    }
  });
});
