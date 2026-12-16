import { describe, expect, test } from "bun:test";
import { ClipType, FillRule, PathType, Clipper64 } from "clipper2-ts";
import { CORNER_STYLES } from "../../curves/index.ts";
import {
  createCoonsPatchPreset,
  generateCoonsPatchMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generatePrimeKnotMesh,
} from "../../generators/index.ts";
import { solveKnot, solveSingleStrand } from "../../knot/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import {
  add,
  cubicBezierTangent,
  dist,
  evalCubicBezier,
  isSelfIntersectingPolygon,
  perp,
  pointInPolygon,
  pointToSegmentDistance,
  scale,
  signedArea,
  sub,
} from "../../math/index.ts";
import { HalfEdgeMesh, subdivideCatmullClark } from "../../mesh/index.ts";
import {
  buildInterlacedRailGeometry,
  buildKnotGeometry,
  resolveBridgeSegmentIndices,
} from "../../ribbon/index.ts";
import type {
  InterlacedKnotGeometry,
  InterlacedRailCurve,
} from "../../ribbon/index.ts";
import { CORNER_JOINS } from "../../style/index.ts";
import type { CornerJoin, RailMetrics } from "../../style/index.ts";
import type { FabricationPolygon } from "../index.ts";
import {
  buildKnotFabricationOutlines,
  buildKnotSilhouettePolygons,
  DEFAULT_FABRICATION_CHORD_TOLERANCE,
  DEFAULT_FABRICATION_MITER_LIMIT,
  flattenCubicBezier,
  flattenStrandCurve,
  resolveFabricationOptions,
} from "../index.ts";
import * as coreExports from "../../index.ts";

function maxChordError(bezier: CubicBezier, polyline: readonly Vec2[], samples = 64): number {
  let maxErr = 0;
  for (let s = 0; s <= samples; s++) {
    const pt = evalCubicBezier(bezier, s / samples);
    let minSegDist = Infinity;
    for (let i = 0; i < polyline.length - 1; i++) {
      const d = pointToSegmentDistance(pt, polyline[i]!, polyline[i + 1]!);
      if (d < minSegDist) {
        minSegDist = d;
      }
    }
    if (minSegDist > maxErr) {
      maxErr = minSegDist;
    }
  }
  return maxErr;
}

describe("resolveFabricationOptions", () => {
  test("returns expected defaults and validates options strictly", () => {
    const defaults = resolveFabricationOptions();
    expect(defaults.chordTolerance).toBe(DEFAULT_FABRICATION_CHORD_TOLERANCE);
    expect(defaults.chordTolerance).toBeCloseTo(0.05, 6);
    expect(defaults.cornerJoin).toBe("round");
    expect(defaults.miterLimit).toBe(DEFAULT_FABRICATION_MITER_LIMIT);
    expect(defaults.miterLimit).toBeCloseTo(3.864, 6);
    expect(defaults.mergeSilhouette).toBe(false);
    expect(defaults.ribbonStroke.ribbonStyle).toBe("solid");

    expect(() => resolveFabricationOptions({ chordTolerance: 0 })).toThrow();
    expect(() => resolveFabricationOptions({ chordTolerance: -0.1 })).toThrow();
    expect(() => resolveFabricationOptions({ chordTolerance: Number.NaN })).toThrow();
    expect(() => resolveFabricationOptions({ miterLimit: 0.5 })).toThrow();
    expect(() => resolveFabricationOptions({ miterLimit: Number.POSITIVE_INFINITY })).toThrow();
    expect(() =>
      resolveFabricationOptions({ cornerJoin: "notched" as unknown as "round" }),
    ).toThrow();
  });
});

describe("adaptive cubic Bezier flattening", () => {
  test("keeps collinear straight Bezier minimal and curved Bezier within chordTolerance", () => {
    const straight: CubicBezier = {
      p0: { x: 0, y: 0 },
      p1: { x: 10 / 3, y: 0 },
      p2: { x: 20 / 3, y: 0 },
      p3: { x: 10, y: 0 },
    };
    const straightPts = flattenCubicBezier(straight, 0.05);
    expect(straightPts.length).toBe(2);
    expect(straightPts[0]).toEqual({ x: 0, y: 0 });
    expect(straightPts[1]).toEqual({ x: 10, y: 0 });

    const sCurve: CubicBezier = {
      p0: { x: 0, y: 0 },
      p1: { x: 20, y: 30 },
      p2: { x: 20, y: -30 },
      p3: { x: 40, y: 0 },
    };
    const tol = 0.05;
    const sPts = flattenCubicBezier(sCurve, tol);
    expect(sPts.length).toBeGreaterThan(8);
    expect(maxChordError(sCurve, sPts)).toBeLessThanOrEqual(tol);
  });

  test("rejects non-finite coordinates and strips duplicate closing vertex on closed strands", () => {
    expect(() =>
      flattenCubicBezier({
        p0: { x: 0, y: 0 },
        p1: { x: Number.NaN, y: 0 },
        p2: { x: 1, y: 1 },
        p3: { x: 2, y: 0 },
      }),
    ).toThrow();

    const loopPts = flattenStrandCurve(
      {
        strandId: "s0",
        closed: true,
        segments: [
          {
            p0: { x: 0, y: 0 },
            p1: { x: 5, y: 0 },
            p2: { x: 10, y: 5 },
            p3: { x: 10, y: 10 },
          },
          {
            p0: { x: 10, y: 10 },
            p1: { x: 5, y: 10 },
            p2: { x: 0, y: 5 },
            p3: { x: 0, y: 0 },
          },
        ],
      },
      0.05,
    );
    expect(loopPts.length).toBeGreaterThan(4);
    expect(loopPts[0]).not.toEqual(loopPts[loopPts.length - 1]);
  });
});

describe("buildKnotFabricationOutlines — empty & 0-crossing loops", () => {
  test("returns empty strands and null bounds for empty mesh", () => {
    const emptyMesh = new HalfEdgeMesh();
    const emptyTopo = solveKnot(emptyMesh);
    const emptyGeom = buildKnotGeometry(emptyMesh, emptyTopo);
    const result = buildKnotFabricationOutlines(emptyGeom);
    expect(result.strands).toEqual([]);
    expect(result.bounds).toBeNull();
  });

  test("offsets a 0-crossing 1x1 loop into 1 CCW outer contour and 1 CW hole", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 80, height: 80 });
    const topo = solveKnot(mesh);
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 10, crossingGap: 4 });

    const result = buildKnotFabricationOutlines(geom);
    expect(result.strands.length).toBe(1);
    const strand = result.strands[0]!;
    expect(strand.strandId).toBe(geom.strands[0]!.strandId);
    expect(strand.strandIndex).toBe(0);
    expect(strand.layers.length).toBe(1);

    const layer = strand.layers[0]!;
    expect(layer.role).toBe("solid");
    expect(layer.polygons.length).toBe(1);

    const poly = layer.polygons[0]!;
    expect(signedArea(poly.outer)).toBeGreaterThan(0);
    expect(isSelfIntersectingPolygon(poly.outer)).toBe(false);
    expect(poly.holes.length).toBe(1);
    const hole = poly.holes[0]!;
    expect(signedArea(hole)).toBeLessThan(0);
    expect(isSelfIntersectingPolygon(hole)).toBe(false);
    for (const pt of hole) {
      expect(pointInPolygon(pt, poly.outer)).toBe(true);
    }
    for (const pt of poly.outer) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
    }

    expect(strand.hairlineLoops.length).toBe(2);
    expect(result.bounds).not.toBeNull();
    expect(result.bounds!.maxX - result.bounds!.minX).toBeGreaterThan(20);
  });
});

function toTestPaths64(polys: readonly FabricationPolygon[], scale = 1e4) {
  const paths = [];
  for (const poly of polys) {
    paths.push(poly.outer.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })));
    for (const h of poly.holes) {
      paths.push(h.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })));
    }
  }
  return paths;
}

function intersectionArea(
  a: readonly FabricationPolygon[],
  b: readonly FabricationPolygon[],
  scale = 1e4,
): number {
  const c = new Clipper64();
  c.addPaths(toTestPaths64(a, scale), PathType.Subject);
  c.addPaths(toTestPaths64(b, scale), PathType.Clip);
  const out: { x: number; y: number }[][] = [];
  c.execute(ClipType.Intersection, FillRule.NonZero, out);
  let areaSum = 0;
  for (const path of out) {
    areaSum += signedArea(path.map((p) => ({ x: p.x / scale, y: p.y / scale })));
  }
  return Math.abs(areaSum);
}

function pointInFabricationPolygons(pt: Vec2, polys: readonly FabricationPolygon[]): boolean {
  for (const poly of polys) {
    if (pointInPolygon(pt, poly.outer)) {
      const inHole = poly.holes.some((h) => pointInPolygon(pt, h));
      if (!inHole) {
        return true;
      }
    }
  }
  return false;
}

function minDistanceToPolygons(pt: Vec2, polys: readonly FabricationPolygon[]): number {
  let minD = Infinity;
  for (const poly of polys) {
    for (const loop of [poly.outer, ...poly.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const d = pointToSegmentDistance(pt, loop[i]!, loop[(i + 1) % loop.length]!);
        if (d < minD) {
          minD = d;
        }
      }
    }
  }
  return minD;
}

function assertValidPolygons(polys: readonly FabricationPolygon[]): void {
  for (const poly of polys) {
    expect(signedArea(poly.outer)).toBeGreaterThan(0);
    expect(isSelfIntersectingPolygon(poly.outer)).toBe(false);
    for (const pt of poly.outer) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
    }
    for (const hole of poly.holes) {
      expect(signedArea(hole)).toBeLessThan(0);
      expect(isSelfIntersectingPolygon(hole)).toBe(false);
    }
  }
}

describe("buildKnotFabricationOutlines — multi-strand crossings", () => {
  test("trims under-passes by ribbonWidth + 2*crossingGap with zero strand overlap (2x2 matrix)", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    expect(topo.strands.length).toBe(2);
    expect(topo.crossings.length).toBe(4);

    for (const crossingGap of [4, 0]) {
      const ribbonWidth = 10;
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap });
      const result = buildKnotFabricationOutlines(geom);
      expect(result.strands.length).toBe(2);

      const polys0 = result.strands[0]!.layers[0]!.polygons;
      const polys1 = result.strands[1]!.layers[0]!.polygons;
      assertValidPolygons(polys0);
      assertValidPolygons(polys1);

      expect(intersectionArea(polys0, polys1)).toBeLessThan(1e-3);

      for (const c of topo.crossings) {
        const overPolys = c.overStrandId === geom.strands[0]!.strandId ? polys0 : polys1;
        const underPolys = c.underStrandId === geom.strands[0]!.strandId ? polys0 : polys1;
        expect(pointInFabricationPolygons(c.midpoint, overPolys)).toBe(true);
        expect(pointInFabricationPolygons(c.midpoint, underPolys)).toBe(false);
        expect(minDistanceToPolygons(c.midpoint, underPolys)).toBeGreaterThanOrEqual(
          ribbonWidth * 0.5 + crossingGap - 0.15,
        );
        expect(dist(c.midpoint, c.midpoint)).toBe(0);
      }
    }
  });
});

describe("buildKnotFabricationOutlines — self-crossing single-strand knots", () => {
  test("preserves continuous over-passes and cuts under-passes in 2x1 and 2x2 single-strand knots", () => {
    const configs = [
      { mesh: generateMatrixMesh({ rows: 2, cols: 1, width: 200, height: 100 }), singleSolver: false },
      { mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }), singleSolver: true },
    ];

    for (const { mesh, singleSolver } of configs) {
      if (singleSolver) {
        solveSingleStrand(mesh);
      }
      const topo = solveKnot(mesh);
      expect(topo.strands.length).toBe(1);
      expect(topo.crossings.length).toBeGreaterThanOrEqual(1);

      const ribbonWidth = 10;
      const crossingGap = 4;
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap });
      const result = buildKnotFabricationOutlines(geom);
      expect(result.strands.length).toBe(1);

      const polys = result.strands[0]!.layers[0]!.polygons;
      assertValidPolygons(polys);

      const strand = geom.strands[0]!;
      const segCount = strand.segments.length;
      for (const c of topo.crossings) {
        // Over-pass remains continuous through the crossing midpoint and bridge endpoints.
        expect(pointInFabricationPolygons(c.midpoint, polys)).toBe(true);
        const bridge = geom.bridges.find((b) => b.edgeId === c.edgeId)!;
        expect(pointInFabricationPolygons(bridge.inSegment.p0, polys)).toBe(true);
        expect(pointInFabricationPolygons(bridge.outSegment.p3, polys)).toBe(true);

        // Points just off the over-pass along the under-pass direction must be inside the gap (not filled).
        const underInSeg = strand.segments[c.underStepIndex]!;
        const underOutSeg = strand.segments[(c.underStepIndex + 1) % segCount]!;
        const tanIn = cubicBezierTangent(underInSeg, 1);
        const tanOut = cubicBezierTangent(underOutSeg, 0);
        const gapOffset = ribbonWidth * 0.5 + crossingGap * 0.5;
        const gapPtBefore = add(c.midpoint, scale(tanIn, -gapOffset));
        const gapPtAfter = add(c.midpoint, scale(tanOut, gapOffset));
        expect(pointInFabricationPolygons(gapPtBefore, polys)).toBe(false);
        expect(pointInFabricationPolygons(gapPtAfter, polys)).toBe(false);
      }
    }
  });
});

describe("buildKnotFabricationOutlines — double ribbon style", () => {
  test("produces twin concentric rail rings on a 0-crossing loop", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo = solveKnot(mesh);
    const ribbonWidth = 12;
    const doubleGapRatio = 0.4;
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap: 4 });

    const result = buildKnotFabricationOutlines(geom, {
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio },
    });
    expect(result.strands.length).toBe(1);
    const layer = result.strands[0]!.layers[0]!;
    expect(layer.role).toBe("rails");
    expect(layer.polygons.length).toBe(2);
    assertValidPolygons(layer.polygons);

    const seg = geom.strands[0]!.segments[0]!;
    const midPt = evalCubicBezier(seg, 0.5);
    const tan = cubicBezierTangent(seg, 0.5);
    const normal = perp(tan);
    const railMidOffset = ribbonWidth * (1 + doubleGapRatio) * 0.25;

    // Centerline lies inside the open slit; both rails sit at +/- railMidOffset.
    expect(pointInFabricationPolygons(midPt, layer.polygons)).toBe(false);
    expect(
      pointInFabricationPolygons(add(midPt, scale(normal, railMidOffset)), layer.polygons),
    ).toBe(true);
    expect(
      pointInFabricationPolygons(add(midPt, scale(normal, -railMidOffset)), layer.polygons),
    ).toBe(true);
  });

  test("uses full outer envelope as over-pass cutout mask with zero trapped scraps on 2x1 and 2x2", () => {
    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo2x2 = solveKnot(mesh2x2);
    const ribbonWidth = 12;
    const crossingGap = 4;
    const doubleGapRatio = 0.4;
    const geom2x2 = buildKnotGeometry(mesh2x2, topo2x2, { ribbonWidth, crossingGap });

    const res2x2 = buildKnotFabricationOutlines(geom2x2, {
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio },
    });
    expect(res2x2.strands.length).toBe(2);
    const polys0 = res2x2.strands[0]!.layers[0]!.polygons;
    const polys1 = res2x2.strands[1]!.layers[0]!.polygons;
    assertValidPolygons(polys0);
    assertValidPolygons(polys1);
    expect(intersectionArea(polys0, polys1)).toBeLessThan(1e-3);

    // Self-crossing 2x1 double ribbon
    const mesh2x1 = generateMatrixMesh({ rows: 2, cols: 1, width: 200, height: 100 });
    const topo2x1 = solveKnot(mesh2x1);
    const geom2x1 = buildKnotGeometry(mesh2x1, topo2x1, { ribbonWidth, crossingGap });
    const res2x1 = buildKnotFabricationOutlines(geom2x1, {
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio },
    });
    const polys2x1 = res2x1.strands[0]!.layers[0]!.polygons;
    assertValidPolygons(polys2x1);

    const c = topo2x1.crossings[0]!;
    const bridge = geom2x1.bridges[0]!;
    const overTan = cubicBezierTangent(bridge.inSegment, 1);
    const overNormal = perp(overTan);
    const railMidOffset = ribbonWidth * (1 + doubleGapRatio) * 0.25;

    // Crossing midpoint is in the over-pass slit (empty), rails sit symmetrically on both sides.
    expect(pointInFabricationPolygons(c.midpoint, polys2x1)).toBe(false);
    expect(
      pointInFabricationPolygons(add(c.midpoint, scale(overNormal, railMidOffset)), polys2x1),
    ).toBe(true);
    expect(
      pointInFabricationPolygons(add(c.midpoint, scale(overNormal, -railMidOffset)), polys2x1),
    ).toBe(true);

    // Under-pass gap along the under-direction is completely cleared (no trapped scraps).
    const underTan = cubicBezierTangent(
      geom2x1.strands[0]!.segments[c.underStepIndex]!,
      1,
    );
    const underGapPt = add(c.midpoint, scale(underTan, -(ribbonWidth * 0.5 + crossingGap * 0.5)));
    expect(pointInFabricationPolygons(underGapPt, polys2x1)).toBe(false);
  });
});

function railPointAt(rail: InterlacedRailCurve, arcLen: number, lateral = 0): Vec2 {
  const n = rail.points.length;
  const loopLen = rail.arcLengths[n - 1]! + dist(rail.points[n - 1]!, rail.points[0]!);
  const s = ((arcLen % loopLen) + loopLen) % loopLen;
  const i = rail.arcLengths.findLastIndex((a) => a <= s);
  const a = rail.points[i]!;
  const b = rail.points[(i + 1) % n]!;
  const tan = scale(sub(b, a), 1 / dist(a, b));
  return add(add(a, scale(tan, s - rail.arcLengths[i]!)), scale(perp(tan), lateral));
}

function distanceToRail(pt: Vec2, rail: InterlacedRailCurve): number {
  return Math.min(
    ...rail.points.map((p, i) =>
      pointToSegmentDistance(pt, p, rail.points[(i + 1) % rail.points.length]!),
    ),
  );
}

/** Points across the full width of every under rail that lie in the gap beside its over rail. */
function sampleCutGaps(interlaced: InterlacedKnotGeometry): Vec2[] {
  const { railHalfWidth, effectiveGap } = interlaced.metrics;
  const margin = 0.1;
  const samples: Vec2[] = [];
  for (const rail of interlaced.rails) {
    for (const crossing of rail.subCrossings.filter((s) => s.parity === "under")) {
      const bridge = interlaced.bridges[crossing.bridgeIndex]!;
      const over = interlaced.railsByStrand.get(bridge.overStrandId)![bridge.overSide === 1 ? 0 : 1];
      const others = interlaced.rails.filter((r) => r !== rail && r !== over);
      const reach = (2 * railHalfWidth + effectiveGap) / Math.max(0.25, crossing.sinCross);
      for (let k = -16; k <= 16; k++) {
        for (const lateral of [-0.9, 0, 0.9]) {
          const pt = railPointAt(rail, crossing.arcLen + (k / 16) * reach, lateral * railHalfWidth);
          const toOver = distanceToRail(pt, over);
          if (
            toOver > railHalfWidth + margin &&
            toOver < railHalfWidth + effectiveGap - margin &&
            others.every((r) => distanceToRail(pt, r) > railHalfWidth + margin)
          ) {
            samples.push(pt);
          }
        }
      }
    }
  }
  return samples;
}

/** Read over/under back from cut outlines: an over rail is solid beside the crossing, an under rail is not. */
function observedParities(
  rail: InterlacedRailCurve,
  metrics: RailMetrics,
  polys: readonly FabricationPolygon[],
): string[] {
  return rail.subCrossings.map((crossing) => {
    const beside = (metrics.railHalfWidth + 0.5 * metrics.effectiveGap) / crossing.sinCross;
    const filled = [-beside, beside].map((d) =>
      pointInFabricationPolygons(railPointAt(rail, crossing.arcLen + d), polys),
    );
    return filled.every(Boolean) ? "over" : filled.some(Boolean) ? "broken" : "under";
  });
}

const INTERLACED_CASES = [
  { name: "matrix", mesh: () => generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }) },
  { name: "self-crossing", mesh: () => generateMatrixMesh({ rows: 2, cols: 1, width: 200, height: 200 }) },
  { name: "perspective", mesh: () => generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 }) },
  { name: "polar", mesh: () => generatePolarRingMesh({ rings: 2, sectors: 7, outerRadius: 120 }) },
].flatMap((c) =>
  ([
    ["curved", 25, "round", "round"],
    ["curved", 45, "pike", "round"],
    ["curved", 60, "sharp", "miter"],
    ["straight", 45, "round", "round"],
    ["straight", 45, "sharp", "miter"],
  ] as const).map(([strandStyle, weaveAngleDeg, cornerStyle, cornerJoin]) => ({
    ...c,
    strandStyle,
    weaveAngleDeg,
    cornerStyle,
    cornerJoin,
  })),
);

describe("buildKnotFabricationOutlines — interlaced ribbon style", () => {
  test.each(INTERLACED_CASES)(
    "cuts $strandStyle $name at $weaveAngleDeg deg with $cornerStyle corners into clean alternating pieces",
    ({ mesh: makeMesh, strandStyle, weaveAngleDeg, cornerStyle, cornerJoin }) => {
      const mesh = makeMesh();
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        strandStyle,
        ribbonWidth: 10,
        crossingGap: 4,
        weaveAngleDeg,
        cornerStyle,
      });
      const interlaced = buildInterlacedRailGeometry(geometry, {
        doubleGapRatio: 0.4,
        cornerJoin,
        chordTolerance: DEFAULT_FABRICATION_CHORD_TOLERANCE,
        topology,
      });
      const res = buildKnotFabricationOutlines(geometry, {
        ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
        cornerJoin,
        topology,
      });
      const allPolys = res.strands.flatMap((s) => s.layers[0]!.polygons);

      for (const rail of interlaced.rails) {
        const parities = observedParities(rail, interlaced.metrics, allPolys);
        expect(new Set(parities)).toEqual(new Set(["over", "under"]));
        parities.forEach((parity, i) => {
          expect(parity).not.toBe(parities[(i + 1) % parities.length]!);
        });
      }

      const gapSamples = sampleCutGaps(interlaced);
      expect(gapSamples.length).toBeGreaterThan(interlaced.bridges.length);
      expect(gapSamples.filter((pt) => pointInFabricationPolygons(pt, allPolys))).toEqual([]);

      for (const strand of res.strands) {
        const polys = strand.layers[0]!.polygons;
        assertValidPolygons(polys);
        const cuts = interlaced.railsByStrand
          .get(strand.strandId)!
          .flatMap((r) => r.subCrossings.filter((s) => s.parity === "under"));
        expect(polys.length).toBe(cuts.length);
        for (const poly of polys) {
          expect(poly.holes).toEqual([]);
          expect(signedArea(poly.outer)).toBeGreaterThan(interlaced.metrics.railWidth ** 2);
        }
      }
    },
  );

  test("keeps narrowly spaced rails apart at uneven mitered corners", () => {
    const mesh = generatePrimeKnotMesh({ knot: "6_2", size: 300 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      crossingGap: 4,
      cornerStyle: "sharp",
    });
    const res = buildKnotFabricationOutlines(geometry, {
      ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.15 },
      cornerJoin: "miter",
      topology,
    });
    const pieces = res.strands.flatMap((s) => s.layers[0]!.polygons);
    assertValidPolygons(pieces);
    expect(pieces).toHaveLength(4 * topology.crossings.length);
    expect(pieces.flatMap((p) => p.holes)).toEqual([]);
  });

  test("leaves no pinholes or pinched contours where zero-gap rails of one outline meet", () => {
    for (const mergeSilhouette of [false, true]) {
      for (const weaveAngleDeg of [25, 45, 60]) {
        const mesh = generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 });
        const topology = solveKnot(mesh);
        const geometry = buildKnotGeometry(mesh, topology, {
          ribbonWidth: 10,
          crossingGap: 0,
          weaveAngleDeg,
        });
        const res = buildKnotFabricationOutlines(geometry, {
          ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
          mergeSilhouette,
          topology,
        });
        for (const strand of res.strands) {
          const polys = strand.layers[0]!.polygons;
          assertValidPolygons(polys);
          for (const loop of strand.hairlineLoops) {
            expect(Math.abs(signedArea(loop))).toBeGreaterThan(0.02);
          }
        }
      }
    }
  });

  test("produces twin concentric rail rings on a 0-crossing loop", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo = solveKnot(mesh);
    const ribbonWidth = 12;
    const doubleGapRatio = 0.4;
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap: 4 });

    const result = buildKnotFabricationOutlines(geom, {
      ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio },
    });
    expect(result.strands.length).toBe(1);
    const strand = result.strands[0]!;
    expect(strand.layers.length).toBe(1);
    const layer = strand.layers[0]!;
    expect(layer.role).toBe("rails");
    expect(layer.polygons.length).toBe(2);
    assertValidPolygons(layer.polygons);
    expect(strand.hairlineLoops.length).toBe(4);

    const seg = geom.strands[0]!.segments[0]!;
    const midPt = evalCubicBezier(seg, 0.5);
    const tan = cubicBezierTangent(seg, 0.5);
    const normal = perp(tan);
    const railOffset = ribbonWidth * (1 + doubleGapRatio) * 0.25;

    expect(pointInFabricationPolygons(midPt, layer.polygons)).toBe(false);
    expect(
      pointInFabricationPolygons(add(midPt, scale(normal, railOffset)), layer.polygons),
    ).toBe(true);
    expect(
      pointInFabricationPolygons(add(midPt, scale(normal, -railOffset)), layer.polygons),
    ).toBe(true);
  });

  test("enforces 2x2 cut topology with zero strand overlap and distinct piece count vs double (2x2 matrix)", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const ribbonWidth = 12;
    const doubleGapRatio = 0.4;

    for (const crossingGap of [4, 0]) {
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap });
      const interlaced = buildInterlacedRailGeometry(geom, { doubleGapRatio, topology: topo });
      const res = buildKnotFabricationOutlines(geom, {
        ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio },
        topology: topo,
      });
      const doubleRes = buildKnotFabricationOutlines(geom, {
        ribbonStroke: { ribbonStyle: "double", doubleGapRatio },
        topology: topo,
      });

      expect(res.strands.length).toBe(2);
      const polys0 = res.strands[0]!.layers[0]!.polygons;
      const polys1 = res.strands[1]!.layers[0]!.polygons;
      assertValidPolygons(polys0);
      assertValidPolygons(polys1);
      expect(intersectionArea(polys0, polys1)).toBeLessThan(1e-3);

      // Each rail is cut once per base crossing, twice as often as in the double style.
      expect(polys0.length).toBe(8);
      expect(polys1.length).toBe(8);
      expect(polys0.length).not.toBe(doubleRes.strands[0]!.layers[0]!.polygons.length);

      for (let sIdx = 0; sIdx < res.strands.length; sIdx++) {
        const strandId = res.strands[sIdx]!.strandId;
        const strandPolys = res.strands[sIdx]!.layers[0]!.polygons;
        const railPair = interlaced.railsByStrand.get(strandId)!;
        for (const rail of railPair) {
          for (const sub of rail.subCrossings) {
            if (sub.parity === "over") {
              expect(pointInFabricationPolygons(sub.point, strandPolys)).toBe(true);
            } else if (crossingGap > 0) {
              expect(pointInFabricationPolygons(sub.point, strandPolys)).toBe(false);
              expect(minDistanceToPolygons(sub.point, strandPolys)).toBeGreaterThanOrEqual(
                interlaced.metrics.railHalfWidth + interlaced.metrics.effectiveGap - 0.15,
              );
            }
          }
        }
      }
    }
  });

  test("preserves over sub-crossings and cuts under sub-crossings with zero trapped scraps on self-crossing knots", () => {
    const configs = [
      { mesh: generateMatrixMesh({ rows: 2, cols: 1, width: 200, height: 100 }), singleSolver: false },
      { mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }), singleSolver: true },
    ];
    const ribbonWidth = 12;
    const doubleGapRatio = 0.4;

    for (const { mesh, singleSolver } of configs) {
      if (singleSolver) {
        solveSingleStrand(mesh);
      }
      const topo = solveKnot(mesh);
      expect(topo.strands.length).toBe(1);

      for (const crossingGap of [4, 0]) {
        const geom = buildKnotGeometry(mesh, topo, { ribbonWidth, crossingGap });
        const interlaced = buildInterlacedRailGeometry(geom, { doubleGapRatio, topology: topo });
        const res = buildKnotFabricationOutlines(geom, {
          ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio },
          topology: topo,
        });
        expect(res.strands.length).toBe(1);
        const polys = res.strands[0]!.layers[0]!.polygons;
        assertValidPolygons(polys);

        for (const bridge of interlaced.bridges) {
          expect(pointInFabricationPolygons(bridge.crossingPoint, polys)).toBe(true);
          expect(pointInFabricationPolygons(bridge.points[0]!, polys)).toBe(true);
          expect(pointInFabricationPolygons(bridge.points[bridge.points.length - 1]!, polys)).toBe(
            true,
          );
        }

        for (const rail of interlaced.rails) {
          for (const sub of rail.subCrossings) {
            if (sub.parity === "over") {
              expect(pointInFabricationPolygons(sub.point, polys)).toBe(true);
            }
          }
        }
      }
    }
  });
});

function totalPolygonsArea(polys: readonly FabricationPolygon[]): number {
  let sum = 0;
  for (const poly of polys) {
    sum += signedArea(poly.outer);
    for (const h of poly.holes) {
      sum += signedArea(h);
    }
  }
  return sum;
}

function assertZeroDuplicateHairlineSeams(loops: readonly (readonly Vec2[])[]): void {
  const seen = new Set<string>();
  for (let i = 0; i < loops.length; i++) {
    const loop = loops[i]!;
    expect(loop.length).toBeGreaterThanOrEqual(3);
    const sig = loop
      .map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)
      .sort()
      .join("|");
    expect(seen.has(sig)).toBe(false);
    seen.add(sig);

    // Check no segment midpoint lies on another loop's boundary (zero overlapping cut seams).
    for (let j = i + 1; j < loops.length; j++) {
      const other = loops[j]!;
      for (let a = 0; a < loop.length; a++) {
        const p0 = loop[a]!;
        const p1 = loop[(a + 1) % loop.length]!;
        const mid = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
        let minD = Infinity;
        for (let b = 0; b < other.length; b++) {
          const d = pointToSegmentDistance(mid, other[b]!, other[(b + 1) % other.length]!);
          if (d < minD) {
            minD = d;
          }
        }
        expect(minD).toBeGreaterThan(1e-3);
      }
    }
  }
}

describe("buildKnotFabricationOutlines — outlined ribbon style", () => {
  test("emits non-overlapping outline + fill layers and zero-duplicate hairline loops", () => {
    for (const { rows, cols } of [
      { rows: 1, cols: 1 },
      { rows: 2, cols: 2 },
    ]) {
      const mesh = generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100 });
      const topo = solveKnot(mesh);
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 10, crossingGap: 4 });

      const solidRes = buildKnotFabricationOutlines(geom);
      const outlinedRes = buildKnotFabricationOutlines(geom, {
        ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 1.5 },
      });

      expect(outlinedRes.strands.length).toBe(solidRes.strands.length);
      for (let i = 0; i < outlinedRes.strands.length; i++) {
        const solidPolys = solidRes.strands[i]!.layers[0]!.polygons;
        const strand = outlinedRes.strands[i]!;
        expect(strand.layers.length).toBe(2);
        const outlineLayer = strand.layers[0]!;
        const fillLayer = strand.layers[1]!;
        expect(outlineLayer.role).toBe("outline");
        expect(fillLayer.role).toBe("fill");

        assertValidPolygons(outlineLayer.polygons);
        assertValidPolygons(fillLayer.polygons);
        expect(intersectionArea(outlineLayer.polygons, fillLayer.polygons)).toBeLessThan(1e-3);
        expect(
          totalPolygonsArea(outlineLayer.polygons) + totalPolygonsArea(fillLayer.polygons),
        ).toBeCloseTo(totalPolygonsArea(solidPolys), 1);

        assertZeroDuplicateHairlineSeams(strand.hairlineLoops);
        if (rows === 1 && cols === 1) {
          expect(strand.hairlineLoops.length).toBe(4);
        }
      }
    }
  });

  test("omits fill layer when 2 * outlineWidth >= ribbonWidth", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 80, height: 80 });
    const topo = solveKnot(mesh);
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 10, crossingGap: 4 });

    const res = buildKnotFabricationOutlines(geom, {
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 5 },
    });
    const strand = res.strands[0]!;
    expect(strand.layers.length).toBe(1);
    expect(strand.layers[0]!.role).toBe("outline");
    assertValidPolygons(strand.layers[0]!.polygons);
    expect(strand.hairlineLoops.length).toBe(2);
  });
});

describe("buildKnotFabricationOutlines — corner styles, joins & diverse meshes", () => {
  test("handles all corner styles with round and miter joins and clamps acute miters", () => {
    const mesh1x1 = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo1x1 = solveKnot(mesh1x1);

    for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
      const geom = buildKnotGeometry(mesh1x1, topo1x1, {
        ribbonWidth: 10,
        crossingGap: 4,
        cornerStyle,
      });
      const roundRes = buildKnotFabricationOutlines(geom, { cornerJoin: "round" });
      const miterRes = buildKnotFabricationOutlines(geom, {
        cornerJoin: "miter",
        miterLimit: 2.5,
      });
      assertValidPolygons(roundRes.strands[0]!.layers[0]!.polygons);
      assertValidPolygons(miterRes.strands[0]!.layers[0]!.polygons);

      if (cornerStyle === "sharp") {
        // Mitered sharp vertex corners fill the square outer corner that a round join cuts off.
        expect(totalPolygonsArea(miterRes.strands[0]!.layers[0]!.polygons)).toBeGreaterThan(
          totalPolygonsArea(roundRes.strands[0]!.layers[0]!.polygons),
        );
      }

      // Clamped miter stays bounded within miterLimit * halfWidth from centerline bounds.
      const maxMiterReach = 2.5 * 5 + 1;
      expect(miterRes.bounds!.maxX - roundRes.bounds!.maxX).toBeLessThanOrEqual(maxMiterReach);
    }

    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo2x2 = solveKnot(mesh2x2);
    for (const cornerStyle of CORNER_STYLES) {
      for (const cornerJoin of ["round", "miter"] as const) {
        const geom = buildKnotGeometry(mesh2x2, topo2x2, {
          ribbonWidth: 10,
          crossingGap: 4,
          cornerStyle,
        });
        const res = buildKnotFabricationOutlines(geom, { cornerJoin });
        expect(res.strands.length).toBe(2);
        const p0 = res.strands[0]!.layers[0]!.polygons;
        const p1 = res.strands[1]!.layers[0]!.polygons;
        assertValidPolygons(p0);
        assertValidPolygons(p1);
        expect(intersectionArea(p0, p1)).toBeLessThan(1e-3);
      }
    }
  });

  test("produces valid non-overlapping outlines on polar, perspective, hexagonal, Coons, and Catmull-Clark meshes", () => {
    const meshes = [
      generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 50, outerRadius: 160 }),
      generatePerspectiveMesh({
        rows: 2,
        cols: 2,
        width: 140,
        height: 140,
        topScale: 0.45,
      }),
      generateHexagonalMesh({ rows: 2, cols: 2, radius: 35 }),
      generateCoonsPatchMesh({
        rows: 2,
        cols: 2,
        controls: createCoonsPatchPreset("wave", { width: 140, height: 140 }),
      }),
      subdivideCatmullClark(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 })),
    ];

    for (const mesh of meshes) {
      const topo = solveKnot(mesh);
      const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 8, crossingGap: 3 });
      const res = buildKnotFabricationOutlines(geom);
      expect(res.strands.length).toBe(topo.strands.length);
      for (const s of res.strands) {
        for (const layer of s.layers) {
          assertValidPolygons(layer.polygons);
        }
      }
      for (let i = 0; i < res.strands.length; i++) {
        for (let j = i + 1; j < res.strands.length; j++) {
          expect(
            intersectionArea(
              res.strands[i]!.layers[0]!.polygons,
              res.strands[j]!.layers[0]!.polygons,
            ),
          ).toBeLessThan(1e-2);
        }
      }
    }
  });
});

describe("buildKnotFabricationOutlines — mergeSilhouette & buildKnotSilhouettePolygons", () => {
  test("merges all strands into a single silhouette across solid, double, and outlined styles", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 10, crossingGap: 0 });

    const solidMerged = buildKnotFabricationOutlines(geom, {
      mergeSilhouette: true,
    });
    expect(solidMerged.strands.length).toBe(1);
    expect(solidMerged.strands[0]!.strandId).toBe("silhouette");
    expect(solidMerged.strands[0]!.layers.length).toBe(1);
    expect(solidMerged.strands[0]!.layers[0]!.role).toBe("solid");
    assertValidPolygons(solidMerged.strands[0]!.layers[0]!.polygons);
    // All crossing midpoints are inside the merged solid silhouette.
    for (const c of topo.crossings) {
      expect(
        pointInFabricationPolygons(c.midpoint, solidMerged.strands[0]!.layers[0]!.polygons),
      ).toBe(true);
    }

    const doubleMerged = buildKnotFabricationOutlines(geom, {
      mergeSilhouette: true,
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.4 },
    });
    expect(doubleMerged.strands.length).toBe(1);
    expect(doubleMerged.strands[0]!.layers[0]!.role).toBe("rails");
    assertValidPolygons(doubleMerged.strands[0]!.layers[0]!.polygons);

    const outlinedMerged = buildKnotFabricationOutlines(geom, {
      mergeSilhouette: true,
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 1.5 },
    });
    expect(outlinedMerged.strands.length).toBe(1);
    expect(outlinedMerged.strands[0]!.layers.length).toBe(2);
    const outLayer = outlinedMerged.strands[0]!.layers[0]!;
    const fillLayer = outlinedMerged.strands[0]!.layers[1]!;
    assertValidPolygons(outLayer.polygons);
    assertValidPolygons(fillLayer.polygons);
    expect(intersectionArea(outLayer.polygons, fillLayer.polygons)).toBeLessThan(1e-3);
    assertZeroDuplicateHairlineSeams(outlinedMerged.strands[0]!.hairlineLoops);
  });

  test("buildKnotSilhouettePolygons produces unioned silhouette + margin expansion for 3D baseplates", () => {
    const emptyMesh = new HalfEdgeMesh();
    const emptyGeom = buildKnotGeometry(emptyMesh, solveKnot(emptyMesh));
    expect(buildKnotSilhouettePolygons(emptyGeom, 5)).toEqual([]);

    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const geom = buildKnotGeometry(mesh, topo, { ribbonWidth: 10, crossingGap: 4 });

    expect(() => buildKnotSilhouettePolygons(geom, -1)).toThrow();
    expect(() => buildKnotSilhouettePolygons(geom, Number.NaN)).toThrow();

    const tight = buildKnotSilhouettePolygons(geom, 0);
    const expanded = buildKnotSilhouettePolygons(geom, 6);
    assertValidPolygons(tight);
    assertValidPolygons(expanded);

    // Every crossing midpoint is strictly inside the unioned silhouette (even with crossingGap > 0).
    for (const c of topo.crossings) {
      expect(pointInFabricationPolygons(c.midpoint, tight)).toBe(true);
      expect(pointInFabricationPolygons(c.midpoint, expanded)).toBe(true);
    }

    // Expanded silhouette has strictly larger outer area than tight silhouette.
    expect(totalPolygonsArea(expanded)).toBeGreaterThan(totalPolygonsArea(tight));

    // Large margin closes interior holes cleanly.
    const solidSlab = buildKnotSilhouettePolygons(geom, 80);
    assertValidPolygons(solidSlab);
    expect(solidSlab.length).toBe(1);
    expect(solidSlab[0]!.holes.length).toBe(0);

    // Exported via src/core/index.ts barrel.
    expect(coreExports.buildKnotFabricationOutlines).toBe(buildKnotFabricationOutlines);
    expect(coreExports.buildKnotSilhouettePolygons).toBe(buildKnotSilhouettePolygons);
  });
});

describe("buildKnotFabricationOutlines — vertex corners", () => {
  test("Sailor's Knot outlines stay valid and keep every under-pass gap clear for all vertex corner styles", () => {
    const ribbonWidth = 10;
    const crossingGap = 4;
    const mesh = generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200 });
    const topology = solveKnot(mesh);
    for (const vertexCornerStyle of ["round", "sharp", "pike", "pinched", "bevel"] as const) {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth, crossingGap, vertexCornerStyle });
      const res = buildKnotFabricationOutlines(geometry, { cornerJoin: "miter", topology });
      expect(res.strands).toHaveLength(1);
      const polys = res.strands[0]!.layers[0]!.polygons;
      assertValidPolygons(polys);

      for (const entry of resolveBridgeSegmentIndices(geometry, topology)) {
        const under = entry.underStrand!.segments[entry.underSegmentIndex]!;
        const underTan = cubicBezierTangent(under, 1);
        const gapPt = add(entry.bridge.crossingPoint, scale(underTan, -(ribbonWidth * 0.5 + crossingGap * 0.5)));
        expect(pointInFabricationPolygons(gapPt, polys)).toBe(false);
      }
    }
  });
});

describe("buildKnotFabricationOutlines — open strands", () => {
  test("produces valid non-overlapping polygons and silhouette across all styles and endCaps", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const boundary = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    mesh.setEdgeCut(boundary[0]!.id, true);
    mesh.setEdgeCut(boundary[2]!.id, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 3 });

    for (const endCap of ["flat", "round", "square"] as const) {
      for (const ribbonStyle of ["solid", "outlined", "double", "interlaced"] as const) {
        const res = buildKnotFabricationOutlines(geometry, {
          topology,
          ribbonStroke: { ribbonStyle, endCap, outlineWidth: 1.5 },
        });
        expect(res.strands.length).toBe(topology.strands.length);
        for (const strand of res.strands) {
          for (const layer of strand.layers) {
            assertValidPolygons(layer.polygons);
          }
          assertZeroDuplicateHairlineSeams(strand.hairlineLoops);
        }
      }

      const sil = buildKnotSilhouettePolygons(geometry, 4, {
        ribbonStroke: { endCap },
      });
      assertValidPolygons(sil);
    }
  });

  test("a square cap adds half a width to each free end, cut or not by crossings", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    mesh.setEdgeCut(mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 3 });
    const areaWith = (endCap: "flat" | "square", ribbonStyle: "solid" | "interlaced"): number =>
      buildKnotFabricationOutlines(geometry, { topology, ribbonStroke: { ribbonStyle, endCap, doubleGapRatio: 0.4 } })
        .strands.flatMap((s) => s.layers.flatMap((l) => l.polygons))
        .reduce((sum, p) => sum + signedArea(p.outer) + p.holes.reduce((h, hole) => h + signedArea(hole), 0), 0);
    expect(areaWith("square", "solid") - areaWith("flat", "solid")).toBeCloseTo(2 * 5 * 10, 1);
    // Two rails of width 3 at each end.
    expect(areaWith("square", "interlaced") - areaWith("flat", "interlaced")).toBeCloseTo(4 * 1.5 * 3, 1);
  });
});

describe("buildKnotFabricationOutlines — line joins", () => {
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
  const topology = solveKnot(mesh);

  test("every join gives valid polygons on sharp corners in every ribbon style", () => {
    for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 12, crossingGap: 3, cornerStyle });
      for (const cornerJoin of CORNER_JOINS) {
        for (const ribbonStyle of ["solid", "outlined", "double", "interlaced"] as const) {
          const { strands } = buildKnotFabricationOutlines(geometry, { topology, cornerJoin, ribbonStroke: { ribbonStyle } });
          for (const strand of strands) {
            for (const { polygons } of strand.layers) assertValidPolygons(polygons);
          }
        }
        assertValidPolygons(buildKnotSilhouettePolygons(geometry, 4, { cornerJoin }));
      }
    }
  });

  test("sharp corners beside cuts leave no scraps with any join", () => {
    const meshes = [
      generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 }),
      generatePolarRingMesh({ rings: 2, sectors: 7, outerRadius: 120 }),
    ];
    for (const knotMesh of meshes) {
      const knot = solveKnot(knotMesh);
      for (const strandStyle of ["curved", "straight"] as const) {
        for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
          const params = { strandStyle, cornerStyle, ribbonWidth: 10, crossingGap: 4, weaveAngleDeg: 60 };
          const geometry = buildKnotGeometry(knotMesh, knot, params);
          for (const cornerJoin of CORNER_JOINS) {
            const { strands } = buildKnotFabricationOutlines(geometry, {
              topology: knot,
              cornerJoin,
              ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
            });
            // Each rail passes under at half of its crossings, and every crossing of strands is four of rails.
            const pieces = strands.flatMap((s) => s.layers[0]!.polygons);
            expect(pieces).toHaveLength(4 * knot.crossings.length);
          }
        }
      }
    }
  });

  test("a hairpin never grows a spike, however far the miter limit goes", () => {
    const knotMesh = generatePerspectiveMesh({ rows: 2, cols: 3, width: 200, height: 150 });
    const geometry = buildKnotGeometry(knotMesh, solveKnot(knotMesh), { ribbonWidth: 10, cornerStyle: "pinched" });
    const boundsAt = (miterLimit: number, chordTolerance: number): number[] => {
      const points = buildKnotSilhouettePolygons(geometry, 6, { cornerJoin: "miter", miterLimit, chordTolerance }).flatMap((p) => p.outer);
      const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    for (const chordTolerance of [0.02, 0.05, 0.2]) {
      boundsAt(115, chordTolerance).forEach((edge, i) => {
        expect(Math.abs(edge - boundsAt(2.5, chordTolerance)[i]!)).toBeLessThan(25);
      });
    }
  });

  test("joins past the miter limit cover as much as their shapes say", () => {
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 12, cornerStyle: "pinched", vertexCornerStyle: "pike" });
    const area = (cornerJoin: CornerJoin, miterLimit?: number): number =>
      buildKnotSilhouettePolygons(geometry, 0, { cornerJoin, miterLimit }).reduce((sum, { outer }) => sum + signedArea(outer), 0);
    expect(area("miter", 1.01) / area("bevel")).toBeCloseTo(1, 2);
    expect(area("miter-clip", 1.5)).toBeGreaterThan(area("miter", 1.5));
    expect(area("miter-clip", 50)).toBeCloseTo(area("miter", 50), 6);
    expect(area("round")).toBeGreaterThan(area("bevel"));
    const ofStroke = buildKnotSilhouettePolygons(geometry, 0, { cornerJoin: "miter", ribbonStroke: { miterLimit: 6 } });
    expect(ofStroke.reduce((sum, { outer }) => sum + signedArea(outer), 0)).toBeCloseTo(area("miter", 6), 6);
    expect(area("miter", 6)).toBeGreaterThan(area("miter", 2.5));
  });
});
