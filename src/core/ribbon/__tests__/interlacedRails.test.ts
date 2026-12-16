import { describe, expect, test } from "bun:test";
import { buildInterlacedRailGeometry as buildFromCore } from "../../index.ts";
import { CORNER_STYLES, STRAND_STYLES } from "../../curves/index.ts";
import type { CornerStyle, RibbonParams, StrandStyle } from "../../curves/index.ts";
import {
  generateBraidFriezeMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generatePrimeKnotMesh,
  generateTriangularMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import type { CrossingParity } from "../../knot/index.ts";
import type { HalfEdgeMesh } from "../../mesh/index.ts";
import { cross, dist, dot, evalCubicBezier, pointToSegmentDistance, sub } from "../../math/index.ts";
import type { Vec2 } from "../../math/index.ts";
import {
  buildKnotGeometry,
  buildInterlacedRailGeometry,
  fitRibbonWidth,
  type InterlacedKnotGeometry,
  type KnotGeometry,
  type RailSide,
} from "../index.ts";
import { computeRailMetrics } from "../../style/index.ts";

describe("computeRailMetrics", () => {
  test("computes rail width, offset, inner gap, and effective gap", () => {
    const m = computeRailMetrics(10, 0.4, 2);
    expect(m.railWidth).toBeCloseTo(3, 9);
    expect(m.railHalfWidth).toBeCloseTo(1.5, 9);
    expect(m.railOffset).toBeCloseTo(3.5, 9);
    expect(m.innerGap).toBeCloseTo(4, 9);
    expect(m.effectiveGap).toBeCloseTo(1.8, 9);
    expect(m.railOffset + m.railHalfWidth).toBeCloseTo(5, 9);
    expect(m.railOffset - m.railHalfWidth).toBeCloseTo(2, 9);
  });

  test("returns zero effectiveGap when crossingGap is zero and caps large gaps at 0.45 * innerGap", () => {
    const zeroGap = computeRailMetrics(12, 0.5, 0);
    expect(zeroGap.effectiveGap).toBe(0);
    expect(zeroGap.innerGap).toBeCloseTo(6, 9);

    const smallGap = computeRailMetrics(12, 0.5, 1.5);
    expect(smallGap.effectiveGap).toBeCloseTo(1.5, 9);

    const largeGap = computeRailMetrics(12, 0.5, 10);
    expect(largeGap.effectiveGap).toBeCloseTo(0.45 * 6, 9);
  });

  test("validates inputs", () => {
    expect(() => computeRailMetrics(0, 0.4, 1)).toThrow();
    expect(() => computeRailMetrics(10, 0, 1)).toThrow();
    expect(() => computeRailMetrics(10, 1, 1)).toThrow();
    expect(() => computeRailMetrics(10, 0.4, -1)).toThrow();
  });
});

describe("buildInterlacedRailGeometry — zero crossings", () => {
  test("1x1 cell produces 2 closed rails, 0 sub-crossings, and 0 bridges", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 2 });

    const interlaced = buildInterlacedRailGeometry(geometry, { doubleGapRatio: 0.4, topology });
    expect(interlaced.metrics).toEqual(computeRailMetrics(10, 0.4, 2));
    expect(interlaced.rails).toHaveLength(2);
    expect(interlaced.bridges).toEqual([]);

    const pair = interlaced.railsByStrand.get(geometry.strands[0]!.strandId);
    expect(pair).toBeDefined();
    expect(pair!.map((r) => r.side)).toEqual([1, -1]);

    for (const rail of interlaced.rails) {
      expect(rail.strandIndex).toBe(0);
      expect(rail.subCrossings).toEqual([]);
      expect(rail.points.length).toBeGreaterThan(8);
      expect(rail.arcLengths).toHaveLength(rail.points.length);
      expect(rail.arcLengths[0]).toBe(0);
      for (let i = 1; i < rail.points.length; i++) {
        expect(rail.arcLengths[i]!).toBeCloseTo(
          rail.arcLengths[i - 1]! + dist(rail.points[i - 1]!, rail.points[i]!),
          6,
        );
      }
    }

    // Outer vs inner rail perimeter on a CCW/CW 1x1 loop differ by 2 * pi * 2 * railOffset
    const loopLen = (rail: (typeof interlaced.rails)[number]) =>
      rail.arcLengths[rail.arcLengths.length - 1]! +
      dist(rail.points[rail.points.length - 1]!, rail.points[0]!);
    const lenDiff = Math.abs(loopLen(pair![0]) - loopLen(pair![1]));
    expect(lenDiff).toBeCloseTo(4 * Math.PI * interlaced.metrics.railOffset, 0);
  });

  test("sharp 1x1 corners emit rounded arcs for round join and sharp miter vertices for miter join", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 120, height: 120 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      crossingGap: 2,
      cornerStyle: "sharp",
    });

    const roundResult = buildInterlacedRailGeometry(geometry, { cornerJoin: "round", topology });
    const miterResult = buildInterlacedRailGeometry(geometry, { cornerJoin: "miter", topology });

    expect(roundResult.rails).toHaveLength(2);
    expect(miterResult.rails).toHaveLength(2);

    // Round outer rail has more points (circular corner arcs) than miter outer rail
    const roundOuter = roundResult.rails.reduce((a, b) => (a.points.length > b.points.length ? a : b));
    const miterOuter = miterResult.rails.reduce((a, b) => (a.points.length > b.points.length ? a : b));
    expect(roundOuter.points.length).toBeGreaterThan(miterOuter.points.length);

    // Miter outer rail extends further from the cell center (60, 60) at corners than round outer rail
    const center = { x: 60, y: 60 };
    const maxRadius = (pts: readonly { x: number; y: number }[]) =>
      Math.max(...pts.map((p) => dist(p, center)));
    expect(maxRadius(miterOuter.points)).toBeGreaterThan(maxRadius(roundOuter.points) + 0.5);
  });
});

function minDistToClosedPolyline(pt: { x: number; y: number }, poly: readonly { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToSegmentDistance(pt, poly[i]!, poly[(i + 1) % poly.length]!);
    if (d < best) best = d;
  }
  return best;
}

/**
 * A test for lying within `tolerance` of the closed `poly`. It starts looking where the last point was found, so
 * points that follow the polyline are quick.
 */
function nearClosedPolyline(poly: readonly Vec2[], tolerance: number): (pt: Vec2) => boolean {
  const n = poly.length;
  let last = 0;
  return (pt) => {
    for (let k = 0; k < n; k++) {
      // Alternates ahead of and behind the last find: 0, 1, -1, 2, -2, ...
      const offset = k % 2 === 1 ? (k + 1) / 2 : -k / 2;
      const i = (last + offset + n) % n;
      if (pointToSegmentDistance(pt, poly[i]!, poly[(i + 1) % n]!) <= tolerance) {
        last = i;
        return true;
      }
    }
    return false;
  };
}

function assertValidInterlacedWeave(
  result: InterlacedKnotGeometry,
  baseCrossingCount: number,
  strandCount: number,
): void {
  expect(result.rails).toHaveLength(strandCount * 2);
  expect(result.bridges).toHaveLength(baseCrossingCount * 4);

  const byCrossing = new Map<number, typeof result.bridges[number][]>();
  for (const b of result.bridges) {
    const list = byCrossing.get(b.crossingIndex) ?? [];
    list.push(b);
    byCrossing.set(b.crossingIndex, list);
    expect(b.points.length).toBeGreaterThanOrEqual(2);
  }
  expect(byCrossing.size).toBe(baseCrossingCount);
  for (let c = 0; c < baseCrossingCount; c++) {
    expect(byCrossing.get(c)).toHaveLength(4);
  }

  let totalOver = 0;
  let totalUnder = 0;

  for (const rail of result.rails) {
    const subs = rail.subCrossings;
    expect(subs.length % 2).toBe(0);

    // Strictly sorted by arcLen and strictly cyclically alternating parity
    for (let i = 0; i < subs.length; i++) {
      const cur = subs[i]!;
      const next = subs[(i + 1) % subs.length]!;
      if (i + 1 < subs.length) {
        expect(cur.arcLen).toBeLessThan(next.arcLen);
      }
      expect(cur.parity).not.toBe(next.parity);
      expect(minDistToClosedPolyline(cur.point, rail.points)).toBeLessThan(1e-4);

      if (cur.parity === "over") {
        totalOver++;
        const bridge = result.bridges[cur.bridgeIndex]!;
        expect(bridge.overStrandId).toBe(rail.strandId);
        expect(bridge.overSide).toBe(rail.side);
        expect(bridge.edgeId).toBe(cur.edgeId);
        expect(bridge.crossingIndex).toBe(cur.crossingIndex);
        expect(dist(bridge.crossingPoint, cur.point)).toBeLessThan(1e-6);
        expect(minDistToClosedPolyline(cur.point, bridge.points)).toBeLessThan(1e-4);
      } else {
        totalUnder++;
        const bridge = result.bridges[cur.bridgeIndex]!;
        expect(bridge.underStrandId).toBe(rail.strandId);
        expect(bridge.underSide).toBe(rail.side);
        expect(bridge.edgeId).toBe(cur.edgeId);
        expect(bridge.crossingIndex).toBe(cur.crossingIndex);
        expect(dist(bridge.crossingPoint, cur.point)).toBeLessThan(1e-6);
      }
    }
  }

  expect(totalOver).toBe(baseCrossingCount * 4);
  expect(totalUnder).toBe(baseCrossingCount * 4);
}

describe("buildInterlacedRailGeometry — knots & links", () => {
  test("Hopf link (2^2_1) and 2x2 matrix multi-strand link have 4 alternating sub-crossings per crossing", () => {
    const hopfMesh = generatePrimeKnotMesh({ knot: "2^2_1", size: 200 });
    const hopfTopo = solveKnot(hopfMesh);
    expect(hopfTopo.strands).toHaveLength(2);
    expect(hopfTopo.crossings).toHaveLength(2);
    const hopfGeom = buildKnotGeometry(hopfMesh, hopfTopo, { ribbonWidth: 10, crossingGap: 2 });
    const hopfInterlaced = buildInterlacedRailGeometry(hopfGeom, { topology: hopfTopo });
    assertValidInterlacedWeave(hopfInterlaced, 2, 2);

    const gridMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const gridTopo = solveKnot(gridMesh);
    expect(gridTopo.strands).toHaveLength(2);
    expect(gridTopo.crossings).toHaveLength(4);
    const gridGeom = buildKnotGeometry(gridMesh, gridTopo, { ribbonWidth: 12, crossingGap: 3 });
    const gridInterlaced = buildInterlacedRailGeometry(gridGeom, { topology: gridTopo });
    assertValidInterlacedWeave(gridInterlaced, 4, 2);
  });

  test("trefoil (3_1) and 3x4 matrix self-crossing single-strand knots alternate cyclically", () => {
    const trefoilMesh = generatePrimeKnotMesh({ knot: "3_1", size: 240 });
    const trefoilTopo = solveKnot(trefoilMesh);
    expect(trefoilTopo.strands).toHaveLength(1);
    expect(trefoilTopo.crossings).toHaveLength(3);
    const trefoilGeom = buildKnotGeometry(trefoilMesh, trefoilTopo, {
      ribbonWidth: 10,
      crossingGap: 2,
    });
    const trefoilInterlaced = buildInterlacedRailGeometry(trefoilGeom, { topology: trefoilTopo });
    assertValidInterlacedWeave(trefoilInterlaced, 3, 1);

    const matMesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 });
    const matTopo = solveKnot(matMesh);
    expect(matTopo.strands).toHaveLength(1);
    const matGeom = buildKnotGeometry(matMesh, matTopo, { ribbonWidth: 10, crossingGap: 2 });
    const matInterlaced = buildInterlacedRailGeometry(matGeom, { topology: matTopo });
    assertValidInterlacedWeave(matInterlaced, matTopo.crossings.length, 1);
  });

  test("skewed weave angles (30 deg and 60 deg) preserve exact 4-per-crossing alternation", () => {
    for (const weaveAngleDeg of [30, 60]) {
      const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
      const topo = solveKnot(mesh);
      const geom = buildKnotGeometry(mesh, topo, {
        ribbonWidth: 10,
        crossingGap: 2,
        weaveAngleDeg,
      });
      const interlaced = buildInterlacedRailGeometry(geom, { topology: topo });
      assertValidInterlacedWeave(interlaced, topo.crossings.length, topo.strands.length);
    }
  });

  test("sharp, pike, pinched, arc, and bevel corners with round and miter joins stay finite and valid", () => {
    for (const cornerStyle of ["sharp", "pike", "pinched", "arc"] as const) {
      for (const cornerJoin of ["round", "miter", "miter-clip", "bevel", "arcs"] as const) {
        const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 220, height: 220 });
        const topo = solveKnot(mesh);
        const geom = buildKnotGeometry(mesh, topo, {
          ribbonWidth: 10,
          crossingGap: 2,
          cornerStyle,
          vertexCornerStyle: cornerStyle === "arc" ? "bevel" : "inherit",
        });
        const interlaced = buildInterlacedRailGeometry(geom, {
          cornerJoin,
          topology: topo,
        });
        assertValidInterlacedWeave(interlaced, topo.crossings.length, topo.strands.length);

        for (const rail of interlaced.rails) {
          for (const pt of rail.points) {
            expect(Number.isFinite(pt.x)).toBe(true);
            expect(Number.isFinite(pt.y)).toBe(true);
          }
        }
      }
    }
  });

  test.each([
    { name: "knot 6_2", mesh: generatePrimeKnotMesh({ knot: "6_2", size: 300 }) },
    { name: "polar", mesh: generatePolarRingMesh({ rings: 2, sectors: 7, outerRadius: 120 }) },
  ])("rails turn uneven corners without doubling back: $name", ({ mesh }) => {
    const topology = solveKnot(mesh);
    const jogs: string[] = [];
    for (const strandStyle of STRAND_STYLES) {
      for (const cornerStyle of ["sharp", "pinched", "pike"] as const) {
        for (const cornerJoin of ["round", "miter", "miter-clip", "bevel", "arcs"] as const) {
          const geometry = buildKnotGeometry(mesh, topology, {
            ribbonWidth: 10,
            crossingGap: 4,
            cornerStyle,
            strandStyle,
          });
          const { rails } = buildInterlacedRailGeometry(geometry, { cornerJoin, topology });
          for (const { points } of rails) {
            const at = (i: number) => points[i % points.length]!;
            const turnAt = (i: number) => {
              const a = sub(at(i + 1), at(i));
              const b = sub(at(i + 2), at(i + 1));
              return (Math.atan2(cross(a, b), dot(a, b)) * 180) / Math.PI;
            };
            points.forEach((_, i) => {
              const [turn, next] = [turnAt(i), turnAt(i + 1)];
              if (turn * next < 0 && Math.min(Math.abs(turn), Math.abs(next)) > 15) {
                const { x, y } = at(i + 1);
                jogs.push(`${strandStyle}/${cornerStyle}/${cornerJoin} at ${x.toFixed(1)},${y.toFixed(1)}`);
              }
            });
          }
        }
      }
    }
    expect(jogs).toEqual([]);
  });

  test("one pair of rails passes over at the left and right of a crossing, the other pair at its y extremes", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 2 });
    expect(geometry.bridges.map((b) => b.crossingPoint)).toEqual([{ x: 100, y: 50 }]);

    const overByPosition = buildInterlacedRailGeometry(geometry, { topology }).bridges.map((b) => {
      const dx = b.crossingPoint.x - 100;
      const dy = b.crossingPoint.y - 50;
      const position = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "low y" : "high y";
      const run = sub(b.points[b.points.length - 1]!, b.points[0]!);
      return [position, run.x * run.y > 0 ? "x and y grow together" : "x grows as y shrinks"];
    });
    expect(Object.fromEntries(overByPosition)).toEqual({
      left: "x and y grow together",
      right: "x and y grow together",
      "low y": "x grows as y shrinks",
      "high y": "x grows as y shrinks",
    });
  });

  test("over-bridges stay strictly shorter than distance to adjacent under-crossings' halos and handle zero crossingGap", () => {
    expect(buildFromCore).toBe(buildInterlacedRailGeometry);

    const configs = [
      { mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 180, height: 180 }), ribbonWidth: 12, crossingGap: 0, smoothing: 0 },
      { mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 90, height: 90 }), ribbonWidth: 12, crossingGap: 3, smoothing: 0 },
      { mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }), ribbonWidth: 10, crossingGap: 2, smoothing: 0 },
      { mesh: generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 }), ribbonWidth: 10, crossingGap: 2, smoothing: 1 },
    ];

    for (const { mesh, ribbonWidth, crossingGap, smoothing } of configs) {
      const topo = solveKnot(mesh);
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap, smoothing });
      const interlaced = buildInterlacedRailGeometry(geom, { topology: topo });
      const { railHalfWidth, effectiveGap } = interlaced.metrics;

      if (crossingGap === 0) {
        expect(effectiveGap).toBe(0);
      }

      for (const rail of interlaced.rails) {
        const loopLen =
          rail.arcLengths[rail.arcLengths.length - 1]! +
          dist(rail.points[rail.points.length - 1]!, rail.points[0]!);
        const subs = rail.subCrossings;
        const m = subs.length;

        for (let k = 0; k < m; k++) {
          const sub = subs[k]!;
          if (sub.parity !== "over") continue;

          const prevUnder = subs[(k - 1 + m) % m]!;
          const nextUnder = subs[(k + 1) % m]!;
          expect(prevUnder.parity).toBe("under");
          expect(nextUnder.parity).toBe("under");

          const distPrev = (sub.arcLen - prevUnder.arcLen + loopLen) % loopLen;
          const distNext = (nextUnder.arcLen - sub.arcLen + loopLen) % loopLen;
          const prevHalo = (railHalfWidth + effectiveGap) / Math.max(0.25, prevUnder.sinCross);
          const nextHalo = (railHalfWidth + effectiveGap) / Math.max(0.25, nextUnder.sinCross);

          const bridge = interlaced.bridges[sub.bridgeIndex]!;
          let bridgeLen = 0;
          let reachPrev = 0;
          let reachNext = 0;
          let bestCrossDist = Infinity;
          let acc = 0;
          for (let i = 1; i < bridge.points.length; i++) {
            const a = bridge.points[i - 1]!;
            const b = bridge.points[i]!;
            const segLen = dist(a, b);
            const dToCenter = pointToSegmentDistance(sub.point, a, b);
            if (dToCenter < bestCrossDist) {
              bestCrossDist = dToCenter;
              reachPrev = acc + dist(a, sub.point);
            }
            acc += segLen;
          }
          bridgeLen = acc;
          reachNext = bridgeLen - reachPrev;

          const maxAllowablePrev =
            distPrev > prevHalo + railHalfWidth / Math.max(0.25, sub.sinCross)
              ? distPrev - prevHalo
              : distPrev;
          const maxAllowableNext =
            distNext > nextHalo + railHalfWidth / Math.max(0.25, sub.sinCross)
              ? distNext - nextHalo
              : distNext;

          expect(bridgeLen).toBeGreaterThan(0);
          expect(reachPrev).toBeLessThan(maxAllowablePrev + 1e-6);
          expect(reachNext).toBeLessThan(maxAllowableNext + 1e-6);
        }
      }
    }
  });
});

describe("buildInterlacedRailGeometry — tight corners", () => {
  /** Rail segments that do not run alongside their strand. */
  function findStraySegments(geometry: KnotGeometry, { rails, metrics }: InterlacedKnotGeometry): string[] {
    const stray: string[] = [];
    for (const { strandId, side, points, closed } of rails) {
      const centerline = geometry.strands
        .find((s) => s.strandId === strandId)!
        .segments.flatMap((seg) => Array.from({ length: 32 }, (_, k) => evalCubicBezier(seg, k / 32)));
      const runsAlongside = nearClosedPolyline(centerline, 0.15 * metrics.railOffset);
      points.forEach((a, i) => {
        if (!closed && i + 1 === points.length) return;
        const b = points[(i + 1) % points.length]!;
        const length = dist(a, b);
        // The direction of a segment shorter than the flattening tolerance is noise.
        if (length < 0.05) return;
        const step = (side * metrics.railOffset) / length;
        const foot = { x: (a.x + b.x) / 2 + step * (b.y - a.y), y: (a.y + b.y) / 2 - step * (b.x - a.x) };
        if (!runsAlongside(foot)) {
          stray.push(`${strandId}:${side} at ${a.x.toFixed(1)},${a.y.toFixed(1)}`);
        }
      });
    }
    return stray;
  }

  const meshes = {
    "polar, 7 sectors": generatePolarRingMesh({ rings: 2, sectors: 7, outerRadius: 120 }),
    "polar, 8 sectors": generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 }),
    "flat matrix": generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 120 }),
    perspective: generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 }),
    triangular: generateTriangularMesh({ rows: 3, cols: 4, sideLength: 80 }),
    hexagonal: generateHexagonalMesh({ rows: 2, cols: 3, radius: 60 }),
    braid: generateBraidFriezeMesh({ rows: 4, bays: 3 }),
    "knot 3_1": generatePrimeKnotMesh({ knot: "3_1", size: 300 }),
    "knot 7_5": generatePrimeKnotMesh({ knot: "7_5", size: 300 }),
  };

  for (const strandStyle of STRAND_STYLES) {
    test.each(Object.entries(meshes))(`${strandStyle} rails follow their strand around every corner: %s`, (_, mesh) => {
      const topology = solveKnot(mesh);
      for (const cornerStyle of CORNER_STYLES) {
        const widest = fitRibbonWidth(mesh, topology, { strandStyle, cornerStyle }).ribbonWidth!;
        for (const ribbonWidth of [widest / 2, widest]) {
          const geometry = buildKnotGeometry(mesh, topology, { strandStyle, cornerStyle, ribbonWidth });
          const interlaced = buildInterlacedRailGeometry(geometry, { cornerJoin: "round", topology });
          expect({ cornerStyle, ribbonWidth, stray: findStraySegments(geometry, interlaced) }).toEqual({
            cornerStyle,
            ribbonWidth,
            stray: [],
          });
        }
      }
    });
  }

  function buildCutRails(mesh: HalfEdgeMesh, style: { strandStyle: StrandStyle; cornerStyle: CornerStyle }) {
    mesh.setEdgeCut(mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id, true);
    const topology = solveKnot(mesh);
    const ribbonWidth = fitRibbonWidth(mesh, topology, style).ribbonWidth!;
    const geometry = buildKnotGeometry(mesh, topology, { ...style, ribbonWidth });
    const interlaced = buildInterlacedRailGeometry(geometry, { cornerJoin: "round", topology });
    const openRails = interlaced.rails.filter((rail) => !rail.closed);
    expect(openRails).toHaveLength(2);
    return { geometry, interlaced, openRails };
  }

  for (const strandStyle of STRAND_STYLES) {
    test.each(["sharp", "pinched"] as const)(`cut ${strandStyle} rails follow their strand to its ends: %s corners`, (cornerStyle) => {
      const mesh = generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 });
      const { geometry, interlaced } = buildCutRails(mesh, { strandStyle, cornerStyle });
      expect(findStraySegments(geometry, interlaced)).toEqual([]);
    });
  }

  /** Both rails of the strand cut open at `edgeId` of a flat matrix, the inner one first, from the cut towards the corner. */
  function railsFromCutCorner(edgeId: string, atEnd: boolean, style: Partial<RibbonParams>) {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 120 });
    mesh.setEdgeCut(edgeId, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, style);
    const interlaced = buildInterlacedRailGeometry(geometry, { cornerJoin: "round", topology });
    const [inner, outer] = interlaced.rails
      .filter((rail) => !rail.closed)
      .map(({ points }) => (atEnd ? [...points].reverse() : points));
    return { geometry, interlaced, inner: inner!, outer: outer! };
  }

  // The strand ends 0.4 from its corner, and its inner rail runs 6.72 inside it: at x = 18.32, then at y = 14.72.
  test.each([
    ["e3", false, { x: 18.32, y: 14.72 }],
    ["e11", true, { x: 381.68, y: 14.72 }],
    ["e24", true, { x: 18.32, y: 105.28 }],
    ["e29", false, { x: 381.68, y: 105.28 }],
  ] as const)("an inner rail with no room before the corner starts at the corner: %s", (edgeId, atEnd, corner) => {
    const style = { strandStyle: "straight", cornerStyle: "round", ribbonWidth: 19.2 } as const;
    const { geometry, interlaced, inner, outer } = railsFromCutCorner(edgeId, atEnd, style);
    expect(findStraySegments(geometry, interlaced)).toEqual([]);
    expect(dist(inner[0]!, corner)).toBeLessThan(0.01);
    expect(outer[0]!.y).toBeCloseTo(corner.y < 60 ? 8.4 : 111.6, 6);
  });

  test("an inner rail that turns back over itself before the corner starts at the corner", () => {
    const { inner, outer } = railsFromCutCorner("e10", false, { cornerStyle: "sharp", ribbonWidth: 23.2 });
    expect(dist(inner[0]!, { x: 370.38, y: 19 })).toBeLessThan(0.05);
    expect(dist(outer[0]!, { x: 364.88, y: 1.27 })).toBeLessThan(0.05);
  });

  test("an inner rail with room before the corner keeps its leg from the free end", () => {
    const style = { strandStyle: "straight", cornerStyle: "round", ribbonWidth: 8 } as const;
    const { inner } = railsFromCutCorner("e3", false, style);
    expect(dist(inner[0]!, { x: 8.8, y: 14 })).toBeLessThan(0.01);
    expect(dist(inner[1]!, { x: 8.8, y: 8.8 })).toBeLessThan(0.01);
  });

  test("a rail cut right after a corner does not double back to its end", () => {
    const mesh = generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 });
    const { openRails } = buildCutRails(mesh, { strandStyle: "straight", cornerStyle: "round" });
    for (const { points } of openRails) {
      for (const [end, near, far] of [points.slice(0, 3), points.slice(-3).reverse()] as [Vec2, Vec2, Vec2][]) {
        expect(dot(sub(end, near), sub(near, far))).toBeGreaterThan(0);
      }
    }
  });
});

describe("buildInterlacedRailGeometry — bridge cuts", () => {
  /** True when a butt-capped stroke of `points` with half-width `halfWidth` covers `p`. */
  function strokeCovers(points: readonly Vec2[], halfWidth: number, p: Vec2): boolean {
    const toEnds = Math.min(dist(p, points[0]!), dist(p, points[points.length - 1]!));
    const toStroke = Math.min(...points.slice(1).map((b, i) => pointToSegmentDistance(p, points[i]!, b)));
    return toStroke <= halfWidth && toStroke < toEnds;
  }

  test("a bridge halo cuts the full width of the under-rail at skewed crossings", () => {
    const meshes = [
      { mesh: generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 }), weaveAngleDeg: 30 },
      { mesh: generatePolarRingMesh({ rings: 2, sectors: 7 }), weaveAngleDeg: 45 },
    ];
    for (const { mesh, weaveAngleDeg } of meshes) {
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 14, crossingGap: 3, weaveAngleDeg });
      const { metrics, bridges, railsByStrand } = buildInterlacedRailGeometry(geometry, { topology });
      const haloHalfWidth = metrics.railHalfWidth + metrics.effectiveGap;

      let uncut = 0;
      bridges.forEach((bridge, bridgeIndex) => {
        // Over and under can be the same rail, so select each passage by arc length, not by distance.
        const passage = (strandId: string, side: RailSide, parity: CrossingParity) => {
          const rail = railsByStrand.get(strandId)!.find((r) => r.side === side)!;
          const { arcLen } = rail.subCrossings.find((s) => s.parity === parity && s.bridgeIndex === bridgeIndex)!;
          return rail.points.filter((_, k) => Math.abs(rail.arcLengths[k]! - arcLen) < 4 * haloHalfWidth);
        };
        const over = passage(bridge.overStrandId, bridge.overSide, "over");
        const under = passage(bridge.underStrandId, bridge.underSide, "under");
        for (let i = 1; i < under.length; i++) {
          const a = under[i - 1]!;
          const b = under[i]!;
          const segLen = dist(a, b);
          for (const offset of [-0.95 * metrics.railHalfWidth, 0.95 * metrics.railHalfWidth]) {
            const edgePoint = {
              x: a.x - ((b.y - a.y) / segLen) * offset,
              y: a.y + ((b.x - a.x) / segLen) * offset,
            };
            const inHaloBand = over.some(
              (p, k) => k > 0 && pointToSegmentDistance(edgePoint, over[k - 1]!, p) < 0.95 * haloHalfWidth,
            );
            if (inHaloBand && !strokeCovers(bridge.points, haloHalfWidth, edgePoint)) uncut++;
          }
        }
      });
      expect(uncut).toBe(0);
    }
  });

  test("open strands produce open interlaced rails and valid bridges", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const cutEdge = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(cutEdge.id, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 12, crossingGap: 3 });
    const interlaced = buildInterlacedRailGeometry(geometry, { topology });

    const openRails = interlaced.rails.filter((r) => !r.closed);
    const closedRails = interlaced.rails.filter((r) => r.closed);
    expect(openRails).toHaveLength(2);
    expect(closedRails).toHaveLength(2);
    for (const rail of openRails) {
      expect(rail.points.length).toBeGreaterThan(2);
      expect(dist(rail.points[0]!, rail.points[rail.points.length - 1]!)).toBeGreaterThan(10);
    }
    expect(interlaced.bridges.length).toBe(4 * geometry.bridges.length);
  });
});
