import { describe, expect, test } from "bun:test";
import {
  buildStrandCurves,
  DEFAULT_RIBBON_PARAMS,
} from "../../curves/index.ts";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import {
  approxCubicBezierLength,
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  pointToSegmentDistance,
} from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import {
  buildCrossingBridges,
  buildKnotGeometry,
  findBestJunctionSegmentIndex,
  resolveBridgeSegmentIndices,
} from "../index.ts";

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

describe("bridges over smoothed crossings", () => {
  for (const [name, mesh, ribbonWidth, crossingGap] of [
    ["perspective", generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 400 }), 8, 3],
    ["polar ring", generatePolarRingMesh({ rings: 3, sectors: 12 }), 8, 3],
    ["large polar ring", generatePolarRingMesh({ rings: 4, sectors: 12, innerRadius: 400, outerRadius: 800 }), 10, 2],
    ["stretched grid", generateMatrixMesh({ rows: 5, cols: 4, width: 1800, height: 900 }), 10, 2],
  ] as const) {
    test(`${name}: no bridge ends on top of the under-strand, however shallow the crossing or its bend`, () => {
      const topo = solveKnot(mesh);
      let shallowest = 90;
      for (const smoothing of [0.5, 1]) {
        const { strands, bridges } = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap, smoothing });
        const segmentsById = new Map(strands.map((s) => [s.strandId, s.segments]));
        const overlapping = bridges.flatMap((bridge, i) => {
          const { underStrandId, underStepIndex } = topo.crossings[i]!;
          const segments = segmentsById.get(underStrandId)!;
          const under = [segments[underStepIndex]!, segments[(underStepIndex + 1) % segments.length]!] as const;
          const alignment = Math.abs(dot(cubicBezierTangent(bridge.inSegment, 1), cubicBezierTangent(under[0], 1)));
          shallowest = Math.min(shallowest, (Math.acos(Math.min(1, alignment)) * 180) / Math.PI);

          const underPoints = under.flatMap((segment) =>
            Array.from({ length: 201 }, (_, k) => evalCubicBezier(segment, k / 200)),
          );
          const ends = [
            [bridge.inSegment.p0, cubicBezierTangent(bridge.inSegment, 0)],
            [bridge.outSegment.p3, cubicBezierTangent(bridge.outSegment, 1)],
          ] as const;
          return ends.flatMap(([end, tangent]) => {
            const reach = ribbonWidth / 2 + crossingGap;
            const haloCornerA = { x: end.x - tangent.y * reach, y: end.y + tangent.x * reach };
            const haloCornerB = { x: end.x + tangent.y * reach, y: end.y - tangent.x * reach };
            const clearance = Math.min(...underPoints.map((p) => pointToSegmentDistance(p, haloCornerA, haloCornerB)));
            return clearance < ribbonWidth / 2 - 0.01 ? [{ smoothing, crossing: i, clearance }] : [];
          });
        });
        expect(overlapping).toEqual([]);
      }
      expect(shallowest).toBeLessThan(60);
    });
  }
});

describe("smoothing 0", () => {
  test("irregular mesh: curves and bridges are exactly those of the fixed weave angle", () => {
    const mesh = generatePerspectiveMesh({ rows: 2, cols: 2, width: 100, height: 200 });
    const { strands, bridges } = buildKnotGeometry(mesh, solveKnot(mesh), {
      ribbonWidth: 8,
      crossingGap: 3,
      smoothing: 0,
    });
    const format = (...points: Vec2[]): string =>
      points.map((p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`).join(" ");

    expect(strands.map((s) => s.segments.map(({ p1, p2, p3 }) => format(p1, p2, p3)))).toEqual([
      [
        "49.366143,5.500000 41.609370,24.942703 50.000000,33.333333",
        "60.248645,43.581978 56.418022,56.418022 66.666667,66.666667",
        "85.951554,85.951554 82.826345,106.953180 86.209138,134.015524",
        "89.176480,157.754256 98.923472,194.500000 75.000000,194.500000",
        "49.301515,194.500000 68.171573,151.504906 50.000000,133.333333",
        "31.102433,114.435766 52.230901,85.564234 33.333333,66.666667",
        "24.147784,57.481117 24.679610,46.905540 26.290862,34.015524",
        "27.768856,22.191566 25.584025,5.500000 37.500000,5.500000",
      ],
      [
        "39.751355,43.581978 43.581978,56.418022 33.333333,66.666667",
        "14.048446,85.951554 17.173655,106.953180 13.790862,134.015524",
        "10.823520,157.754256 1.076528,194.500000 25.000000,194.500000",
        "50.698485,194.500000 31.828427,151.504906 50.000000,133.333333",
        "68.897567,114.435766 47.769099,85.564234 66.666667,66.666667",
        "75.852216,57.481117 75.320390,46.905540 73.709138,34.015524",
        "72.231144,22.191566 74.415975,5.500000 62.500000,5.500000",
        "50.633857,5.500000 58.390630,24.942703 50.000000,33.333333",
      ],
    ]);
    expect(bridges.map(({ inSegment, outSegment }) => format(inSegment.p0, outSegment.p3))).toEqual([
      "45.664695,22.370186 56.069023,42.822457",
      "39.402357,57.177543 25.954662,75.650189",
      "60.473212,76.080385 72.734123,57.518377",
      "56.047316,143.217662 43.806545,123.919615",
    ]);
  });
});

describe("buildCrossingBridges & buildKnotGeometry", () => {
  test("returns empty bridges when topology has no crossings", () => {
    const emptyMesh = new HalfEdgeMesh();
    const emptyTopo = solveKnot(emptyMesh);
    expect(buildCrossingBridges(emptyTopo, [])).toEqual([]);
    expect(buildKnotGeometry(emptyMesh, emptyTopo)).toEqual({
      params: DEFAULT_RIBBON_PARAMS,
      strands: [],
      bridges: [],
    });

    const singleMesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const singleTopo = solveKnot(singleMesh);
    const geom = buildKnotGeometry(singleMesh, singleTopo);
    expect(geom.strands).toHaveLength(1);
    expect(geom.bridges).toEqual([]);
  });

  test("validates RibbonParams and mismatched strand curve inputs", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo);

    expect(() => buildCrossingBridges(topo, curves, { ribbonWidth: 0 })).toThrow();
    expect(() => buildCrossingBridges(topo, curves, { ribbonWidth: -5 })).toThrow();
    expect(() => buildCrossingBridges(topo, curves, { crossingGap: -0.1 })).toThrow();
    expect(() => buildCrossingBridges(topo, curves, { weaveAngleDeg: 90 })).toThrow();
    expect(() => buildCrossingBridges(topo, curves, { tension: 0 })).toThrow();

    expect(() => buildKnotGeometry(mesh, topo, { ribbonWidth: 0 })).toThrow();
    expect(() => buildKnotGeometry(mesh, topo, { crossingGap: -1 })).toThrow();

    // Missing strand curve
    expect(() => buildCrossingBridges(topo, [])).toThrow();
  });

  test("emits one valid split bridge per crossing with exact endpoint and G1 continuity", () => {
    const meshes = [
      generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 }),
      generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 }),
      generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 40, outerRadius: 180 }),
      generatePerspectiveMesh({ rows: 2, cols: 3, width: 320, height: 240, topScale: 0.45 }),
      generateHexagonalMesh({ rows: 2, cols: 2, radius: 50 }),
    ];

    for (const mesh of meshes) {
      const topo = solveKnot(mesh);
      const geom = buildKnotGeometry(mesh, topo, {
        ribbonWidth: 10,
        crossingGap: 4,
      });

      expect(geom.params).toEqual(DEFAULT_RIBBON_PARAMS);
      expect(geom.strands).toHaveLength(topo.strands.length);
      expect(geom.bridges).toHaveLength(topo.crossings.length);

      const curveById = new Map(geom.strands.map((s) => [s.strandId, s]));

      for (let i = 0; i < topo.crossings.length; i++) {
        const crossing = topo.crossings[i]!;
        const bridge = geom.bridges[i]!;

        expect(bridge.edgeId).toBe(crossing.edgeId);
        expect(bridge.crossingPoint).toEqual(crossing.midpoint);
        expect(bridge.overStrandId).toBe(crossing.overStrandId);
        expect(bridge.underStrandId).toBe(crossing.underStrandId);

        assertFiniteBezier(bridge.inSegment);
        assertFiniteBezier(bridge.outSegment);

        // Exact endpoint continuity at the crossing midpoint
        expect(bridge.inSegment.p3).toEqual(bridge.crossingPoint);
        expect(bridge.outSegment.p0).toEqual(bridge.crossingPoint);

        // G1 tangent continuity across the bridge
        const tIn = cubicBezierTangent(bridge.inSegment, 1);
        const tOut = cubicBezierTangent(bridge.outSegment, 0);
        expect(dot(tIn, tOut)).toBeCloseTo(1, 9);

        // Sub-segments must be strictly shorter than the full step segments
        const overCurve = curveById.get(crossing.overStrandId)!;
        const origIn = overCurve.segments[crossing.overStepIndex]!;
        const origOut =
          overCurve.segments[(crossing.overStepIndex + 1) % overCurve.segments.length]!;

        const bridgeInLen = approxCubicBezierLength(bridge.inSegment);
        const bridgeOutLen = approxCubicBezierLength(bridge.outSegment);
        const origInLen = approxCubicBezierLength(origIn);
        const origOutLen = approxCubicBezierLength(origOut);

        expect(bridgeInLen).toBeGreaterThan(0);
        expect(bridgeOutLen).toBeGreaterThan(0);
        expect(bridgeInLen).toBeLessThan(origInLen * 0.55);
        expect(bridgeOutLen).toBeLessThan(origOutLen * 0.55);

        // Bridge midpoints lie on the original over-strand curve
        expect(dist(evalCubicBezier(origIn, 1), bridge.inSegment.p3)).toBeLessThan(1e-9);
        expect(dist(evalCubicBezier(origOut, 0), bridge.outSegment.p0)).toBeLessThan(1e-9);
      }
    }
  });

  test("bridge length scales with ribbonWidth and crossingGap and clamps cleanly on tiny meshes", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 400, height: 400 });
    const topo = solveKnot(mesh);

    const narrow = buildKnotGeometry(mesh, topo, { ribbonWidth: 6, crossingGap: 0 });
    const wide = buildKnotGeometry(mesh, topo, { ribbonWidth: 18, crossingGap: 8 });

    const narrowLen = approxCubicBezierLength(narrow.bridges[0]!.inSegment);
    const wideLen = approxCubicBezierLength(wide.bridges[0]!.inSegment);
    expect(narrowLen).toBeGreaterThan(0);
    expect(wideLen).toBeGreaterThan(narrowLen);

    // On a 0.01x tiny mesh with default ribbonWidth=10, bridges clamp safely below half-segment
    const tinyMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 1, height: 1 });
    const tinyTopo = solveKnot(tinyMesh);
    const tinyGeom = buildKnotGeometry(tinyMesh, tinyTopo, { ribbonWidth: 10, crossingGap: 4 });
    const curveById = new Map(tinyGeom.strands.map((s) => [s.strandId, s]));

    for (let i = 0; i < tinyTopo.crossings.length; i++) {
      const crossing = tinyTopo.crossings[i]!;
      const bridge = tinyGeom.bridges[i]!;
      const overCurve = curveById.get(crossing.overStrandId)!;
      const origInLen = approxCubicBezierLength(overCurve.segments[crossing.overStepIndex]!);
      const origOutLen = approxCubicBezierLength(
        overCurve.segments[(crossing.overStepIndex + 1) % overCurve.segments.length]!,
      );
      expect(approxCubicBezierLength(bridge.inSegment)).toBeLessThan(origInLen * 0.5);
      expect(approxCubicBezierLength(bridge.outSegment)).toBeLessThan(origOutLen * 0.5);
    }
  });

  test("resolveBridgeSegmentIndices and findBestJunctionSegmentIndex match topology indices on self-crossings", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const topo = solveKnot(mesh);
    const geom = buildKnotGeometry(mesh, topo);

    expect(topo.strands).toHaveLength(1);
    expect(topo.crossings).toHaveLength(1);

    const withTopo = resolveBridgeSegmentIndices(geom, topo);
    const withoutTopo = resolveBridgeSegmentIndices(geom);
    expect(withTopo).toHaveLength(1);
    expect(withoutTopo).toHaveLength(1);

    expect(withoutTopo[0]!.overSegmentIndex).toBe(topo.crossings[0]!.overStepIndex);
    expect(withoutTopo[0]!.underSegmentIndex).toBe(topo.crossings[0]!.underStepIndex);
    expect(withTopo[0]!.overSegmentIndex).toBe(withoutTopo[0]!.overSegmentIndex);
    expect(withTopo[0]!.underSegmentIndex).toBe(withoutTopo[0]!.underSegmentIndex);

    const strand = geom.strands[0]!;
    const bridge = geom.bridges[0]!;
    const inTan = cubicBezierTangent(bridge.inSegment, 1);
    const overIdx = findBestJunctionSegmentIndex(strand, bridge.crossingPoint, inTan, true);
    const underIdx = findBestJunctionSegmentIndex(strand, bridge.crossingPoint, inTan, false, overIdx);
    expect(overIdx).toBe(topo.crossings[0]!.overStepIndex);
    expect(underIdx).toBe(topo.crossings[0]!.underStepIndex);
  });
});

describe("crossing bridges with inserted vertex-corner segments", () => {
  for (const vertexCornerStyle of ["sharp", "pike", "pinched"] as const) {
    test(`${vertexCornerStyle} corners keep every bridge centred on its crossing (Sailor's Knot)`, () => {
      const mesh = generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200 });
      const topology = solveKnot(mesh);
      const params = { ...DEFAULT_RIBBON_PARAMS, vertexCornerStyle };
      const geometry = buildKnotGeometry(mesh, topology, params);
      const stepCount = topology.strands.reduce((acc, s) => acc + s.steps.length, 0);
      const segmentCount = geometry.strands.reduce((acc, s) => acc + s.segments.length, 0);
      expect(segmentCount).toBe(stepCount + 4);

      const strandById = new Map(geometry.strands.map((s) => [s.strandId, s]));
      geometry.bridges.forEach((bridge, i) => {
        const crossing = topology.crossings[i]!;
        expect(dist(bridge.inSegment.p3, crossing.midpoint)).toBeLessThan(1e-9);
        expect(dist(bridge.outSegment.p0, crossing.midpoint)).toBeLessThan(1e-9);
      });

      for (const entry of resolveBridgeSegmentIndices(geometry, topology)) {
        const over = strandById.get(entry.bridge.overStrandId)!;
        const under = strandById.get(entry.bridge.underStrandId)!;
        expect(dist(over.segments[entry.overSegmentIndex]!.p3, entry.bridge.crossingPoint)).toBeLessThan(1e-9);
        expect(dist(under.segments[entry.underSegmentIndex]!.p3, entry.bridge.crossingPoint)).toBeLessThan(1e-9);
      }
    });
  }
});
