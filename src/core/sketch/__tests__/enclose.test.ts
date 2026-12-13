import { describe, expect, test } from "bun:test";
import {
  analyzeKnotInvariants,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  deserializeProject,
  encloseSketch,
  exportToFabricationSvg,
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
  subdivideCatmullClark,
} from "../../index.ts";
import { assertStrictClosedManifold, assertValidFabricationPolygons } from "../../__tests__/e2eAssertions.ts";
import type { HalfEdgeMesh, SketchStroke, Vec2 } from "../../index.ts";

const line = (...points: [number, number][]): SketchStroke => ({ points: points.map(([x, y]) => ({ x, y })) });

/** Fig. 1a: apex up on screen, where y grows downwards. */
const TRIANGLE: SketchStroke[] = [
  line([0, -100], [87, 50]),
  line([87, 50], [-87, 50]),
  line([-87, 50], [0, -100]),
];

/** Grid of `cols` x `rows` squares, one stroke per side. */
function grid(cols: number, rows: number, jitter: (p: Vec2) => Vec2 = (p) => p): SketchStroke[] {
  const at = (c: number, r: number): Vec2 => jitter({ x: c * 100, y: r * 100 });
  const strokes: SketchStroke[] = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      if (c < cols) strokes.push({ points: [at(c, r), at(c + 1, r)] });
      if (r < rows) strokes.push({ points: [at(c, r), at(c, r + 1)] });
    }
  }
  return strokes;
}

function boundaryPoints(mesh: HalfEdgeMesh): Vec2[] {
  return mesh
    .getVertices()
    .filter((v) => mesh.getVertexEdges(v.id).some((e) => mesh.isBoundaryEdge(e.id)))
    .map(({ x, y }) => ({ x, y }));
}

/** Slope sign on screen of the over strand at the crossing nearest `p`: 1 is "\", -1 is "/". */
function overSlope(mesh: HalfEdgeMesh, p: Vec2): number {
  const topology = solveKnot(mesh);
  const crossing = topology.crossings.reduce((best, c) =>
    Math.hypot(c.midpoint.x - p.x, c.midpoint.y - p.y) < Math.hypot(best.midpoint.x - p.x, best.midpoint.y - p.y) ? c : best,
  );
  const { strands } = buildKnotGeometry(mesh, topology);
  const strand = strands.find((s) => s.strandId === crossing.overStrandId)!;
  const { p0, p1 } = strand.segments[(strand.stepEndSegmentIndices![crossing.overStepIndex]! + 1) % strand.segments.length]!;
  expect(Math.hypot(p0.x - crossing.midpoint.x, p0.y - crossing.midpoint.y)).toBeLessThan(1e-6);
  return Math.sign((p1.x - p0.x) * (p1.y - p0.y));
}

describe("encloseSketch: Kaplan & Cohen figures", () => {
  test("a triangle is the Fig. 1 trefoil: one alternating strand with 3 crossings", () => {
    const { mesh } = encloseSketch(TRIANGLE);
    const topology = solveKnot(mesh);
    const invariants = analyzeKnotInvariants(mesh, topology);
    expect(topology.strands).toHaveLength(1);
    expect(topology.crossings).toHaveLength(3);
    expect(invariants.isAlternating).toBe(true);
    expect(invariants.classification?.rolfsen).toBe("3_1");
  });

  test("the triangle weaves like Fig. 1e, where the bottom crossing has the falling strand on top", () => {
    expect(overSlope(encloseSketch(TRIANGLE).mesh, { x: 0, y: 50 })).toBe(1);
  });

  test("a 2x2 square grid is the Fig. 3 knot: a crossing on each of 12 sides, 3 strands", () => {
    const { mesh } = encloseSketch(grid(2, 2));
    const topology = solveKnot(mesh);
    expect(topology.crossings).toHaveLength(12);
    expect(topology.strands).toHaveLength(3);
    expect(analyzeKnotInvariants(mesh, topology).isAlternating).toBe(true);
    const midpoints = topology.crossings.map((c) => `${Math.round(c.midpoint.x)},${Math.round(c.midpoint.y)}`).sort();
    const sides = grid(2, 2).map(({ points: [a, b] }) => `${(a!.x + b!.x) / 2},${(a!.y + b!.y) / 2}`).sort();
    expect(midpoints).toEqual(sides);
  });
});

describe("encloseSketch: outline", () => {
  test("a regular grid gets a flat outline, one square per junction", () => {
    const { mesh } = encloseSketch(grid(3, 2));
    expect(mesh.getFaces()).toHaveLength(12);
    for (const p of boundaryPoints(mesh)) {
      const onX = Math.abs(p.x + 50) < 1e-6 || Math.abs(p.x - 350) < 1e-6;
      const onY = Math.abs(p.y + 50) < 1e-6 || Math.abs(p.y - 250) < 1e-6;
      expect(onX || onY).toBe(true);
    }
  });

  test("a hand-drawn grid keeps four-sided inner cells instead of sliver walls", () => {
    let seed = 7;
    const wobble = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 14;
    const moved = new Map<string, Vec2>();
    const jitter = (p: Vec2): Vec2 => {
      const key = `${p.x},${p.y}`;
      moved.set(key, moved.get(key) ?? { x: p.x + wobble(), y: p.y + wobble() });
      return moved.get(key)!;
    };
    const { mesh } = encloseSketch(grid(3, 3, jitter));
    const topology = solveKnot(mesh);
    expect(topology.crossings).toHaveLength(24);
    expect(topology.strands).toHaveLength(4);
    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(20);
    }
  });

  test("an open C leaves its bay empty", () => {
    const ring = Array.from({ length: 8 }, (_, i) => ({
      x: 160 * Math.cos((i * 2 * Math.PI) / 9),
      y: 160 * Math.sin((i * 2 * Math.PI) / 9),
    }));
    const { mesh } = encloseSketch(ring.slice(1).map((p, i) => ({ points: [ring[i]!, p] })));
    expect(Math.min(...mesh.getVertices().map((v) => Math.hypot(v.x, v.y)))).toBeGreaterThan(40);
    expect(solveKnot(mesh).strands).toHaveLength(1);
  });
});

describe("encloseSketch: strokes that need helper cells", () => {
  test("an edge between junctions that are not Voronoi neighbours still gets one crossing", () => {
    const strokes = [
      line([0, 0], [300, 0]),
      line([0, 0], [150, 40]),
      line([150, 40], [300, 0]),
      line([0, 0], [150, -40]),
      line([150, -40], [300, 0]),
    ];
    const { mesh } = encloseSketch(strokes);
    const invariants = analyzeKnotInvariants(mesh);
    expect(invariants.crossingCount).toBe(5);
    expect(mesh.getFaces().length).toBe(5);
    expect(invariants.isAlternating).toBe(true);
    // Theta graph with paths of 1, 2 and 2 edges: the Whitehead link.
    expect(invariants.classification?.rolfsen).toBe("5^2_1");
  });

  test("two bent strokes between the same junctions cross once per drawn segment", () => {
    const { mesh } = encloseSketch([
      line([0, 0], [60, 50], [140, 50], [200, 0]),
      line([0, 0], [60, -50], [140, -50], [200, 0]),
    ]);
    const invariants = analyzeKnotInvariants(mesh);
    expect(invariants.crossingCount).toBe(6);
    expect(invariants.isAlternating).toBe(true);
    expect(mesh.getEdges().filter((e) => e.state === "straight")).toHaveLength(0);
  });

  test("a stroke that returns to its own start crosses once per drawn segment", () => {
    const topology = solveKnot(encloseSketch([line([0, 0], [100, 0], [100, 100], [0, 100], [0, 0])]).mesh);
    expect(topology.crossings).toHaveLength(4);
  });

  test("a bent stroke also crosses at its helper cells", () => {
    const rad = (12 * Math.PI) / 180;
    const { mesh } = encloseSketch([
      line([0, 0], [300, 0], [300, -150]),
      line([0, 0], [170 * Math.cos(rad), 170 * Math.sin(rad)]),
    ]);
    expect(mesh.getFaces()).toHaveLength(5);
    expect(mesh.getEdges().filter((e) => e.state === "straight")).toHaveLength(0);
    expect(solveKnot(mesh).crossings).toHaveLength(4);
  });

  test("unequal strokes meeting at a sharp angle are enclosed", () => {
    const rad = (12 * Math.PI) / 180;
    const { mesh } = encloseSketch([line([0, 0], [300, 0]), line([0, 0], [170 * Math.cos(rad), 170 * Math.sin(rad)])]);
    expect(mesh.getFaces().length).toBeLessThanOrEqual(5);
    expect(solveKnot(mesh).crossings).toHaveLength(2);
  });
});

describe("encloseSketch: edge states", () => {
  test("names the mesh edge carrying each stroke and applies the stroke's state and chirality", () => {
    const [a, b, c] = TRIANGLE as [SketchStroke, SketchStroke, SketchStroke];
    const { mesh, crossings } = encloseSketch([a, { ...b, state: "wall" }, { ...c, chirality: "right" }]);
    const edges = crossings.map(([u, v]) => mesh.findEdgeBetween(u, v)!);
    expect(edges.map((e) => e.state)).toEqual(["cross", "wall", "cross"]);
    expect(edges.map((e) => mesh.getEdgeChirality(e.id))).toEqual(["left", "left", "right"]);
  });

  test("no strokes give an empty mesh", () => {
    const { mesh, crossings } = encloseSketch([]);
    expect(mesh.getFaces()).toHaveLength(0);
    expect(crossings).toEqual([]);
  });
});

describe("enclosed mesh through the later stages", () => {
  const mesh = encloseSketch(grid(2, 2)).mesh;

  test("a grid mesh weaves as the mirror image of the same grid sketched", () => {
    const p = { x: 100, y: 50 };
    const built = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, origin: { x: 0, y: 0 } });
    expect(overSlope(built, p)).toBe(-overSlope(mesh, p));
  });

  test("subdivides", () => {
    const fine = subdivideCatmullClark(mesh);
    expect(fine.getFaces().length).toBe(9 * 4);
    expect(solveKnot(fine).crossings.length).toBeGreaterThan(12);
  });

  test("survives a project round trip", () => {
    const project = deserializeProject(serializeProject(meshToProjectData(mesh)));
    expect(solveKnot(projectDataToMesh(project)).crossings).toHaveLength(12);
  });

  test("exports fabrication contours and a closed 3D mesh", () => {
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 12 });
    for (const { layers } of buildKnotFabricationOutlines(geometry, { topology }).strands) {
      layers.forEach((layer) => assertValidFabricationPolygons(layer.polygons));
    }
    expect(exportToFabricationSvg(geometry, { topology })).toContain("<path");
    const { strands } = buildKnotMesh3d(geometry, { topology });
    expect(strands).toHaveLength(3);
    strands.flatMap((s) => s.shells).forEach(assertStrictClosedManifold);
  });
});
