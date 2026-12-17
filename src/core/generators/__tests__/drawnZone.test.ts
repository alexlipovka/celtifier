import { expect, test } from "bun:test";
import { signedArea } from "../../math/index.ts";
import type { Vec2 } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { generateMatrixMesh } from "../matrix.ts";
import {
  DEFAULT_DRAWN_ZONE_OPTIONS,
  addDrawnZone,
  findDrawnAreas,
  planDrawnZone,
  weaveZone,
} from "../zones/index.ts";
import type { ZoneArea } from "../zones/index.ts";

function square(size: number, x = 0, y = 0): Vec2[] {
  const r = size / 2;
  return [
    { x: x - r, y: y - r },
    { x: x + r, y: y - r },
    { x: x + r, y: y + r },
    { x: x - r, y: y + r },
  ];
}

const sizeOf = ({ outer, holes }: ZoneArea): number =>
  signedArea(outer) + holes.reduce((sum, hole) => sum + signedArea(hole), 0);

const RIBBON = 10;

function weave(areas: readonly ZoneArea[], options = DEFAULT_DRAWN_ZONE_OPTIONS, mesh = new HalfEdgeMesh()) {
  const result = addDrawnZone(mesh, planDrawnZone(areas, RIBBON, options).map(weaveZone), RIBBON, options.fill);
  return { mesh, ...result };
}

test("a ring inside another cuts a hole, whatever the order and direction they were drawn in", () => {
  const outer = square(400);
  const inner = square(100);
  for (const rings of [[outer, inner], [inner, outer], [outer, inner.toReversed()], [outer.toReversed(), inner]]) {
    const areas = findDrawnAreas(rings.map((ring) => [ring]));
    expect(areas).toHaveLength(1);
    expect(areas[0]!.holes).toHaveLength(1);
    expect(sizeOf(areas[0]!)).toBeCloseTo(400 ** 2 - 100 ** 2, 0);
  }
});

test("a ring inside a hole is an island, and rings apart are areas of their own", () => {
  expect(findDrawnAreas([[square(400)], [square(200)], [square(80)]]).map(sizeOf).sort((a, b) => a - b)).toEqual([
    80 ** 2,
    400 ** 2 - 200 ** 2,
  ]);
  expect(findDrawnAreas([[square(100)], [square(100, 300)]])).toHaveLength(2);
});

test("rings that overlap in part join up", () => {
  const areas = findDrawnAreas([[square(200)], [square(200, 100)]]);
  expect(areas).toHaveLength(1);
  expect(sizeOf(areas[0]!)).toBeCloseTo(300 * 200, 0);
});

test("mirrored copies join up, and a hole on the axis stays a hole", () => {
  const mirror = (ring: readonly Vec2[]): Vec2[] => ring.map(({ x, y }) => ({ x: -x, y }));
  const half = square(200, 100);
  const hole = square(60, 10);
  const areas = findDrawnAreas([half, hole].map((ring) => [ring, mirror(ring)]));
  expect(areas).toHaveLength(1);
  expect(areas[0]!.holes).toHaveLength(1);
  expect(sizeOf(areas[0]!)).toBeCloseTo(400 * 200 - 80 * 60, 0);
});

test("faces that are there already are left out, with a margin", () => {
  const areas = findDrawnAreas([[square(400)]], [square(100, -50), square(100, 50)], 5);
  expect(areas).toHaveLength(1);
  expect(areas[0]!.holes).toHaveLength(1);
  expect(sizeOf(areas[0]!)).toBeLessThan(400 ** 2 - 200 * 100 - 2 * 300 * 5 + 1);
  expect(findDrawnAreas([[square(100)]], [square(200)])).toEqual([]);
});

test("weaves closed strands that stay inside the outline and out of the hole", () => {
  const { mesh, cells } = weave(findDrawnAreas([[square(600)], [square(200)]]));
  expect(cells).toBeGreaterThan(60);
  expect(mesh.getFaces()).toHaveLength(cells);
  for (const { x, y } of mesh.getVertices()) {
    expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(301);
    expect(Math.max(Math.abs(x), Math.abs(y))).toBeGreaterThan(99);
  }
  expect(solveKnot(mesh).strands.length).toBeGreaterThan(0);
});

test("a bigger cell size gives fewer cells", () => {
  const areas = findDrawnAreas([[square(500)]]);
  const small = weave(areas, { ...DEFAULT_DRAWN_ZONE_OPTIONS, cellSize: 4 });
  const big = weave(areas, { ...DEFAULT_DRAWN_ZONE_OPTIONS, cellSize: 8 });
  expect(small.cells).toBeGreaterThan(2 * big.cells);
});

test("fills only the new zone, and keeps the mesh that was there", () => {
  const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
  const before = mesh.getFaces().map(({ id }) => id);
  const oldEdges = mesh.getEdges().map(({ id, state }) => [id, state] as const);
  const taken = before.map((id) => mesh.getFaceVertices(id));
  const result = weave(findDrawnAreas([[square(1200)]], taken, 4), { ...DEFAULT_DRAWN_ZONE_OPTIONS, fill: "rings" }, mesh);
  expect(result.isFilled).toBe(true);
  expect(mesh.getFaces()).toHaveLength(before.length + result.cells);
  for (const [id, state] of oldEdges) {
    expect(mesh.getEdge(id)!.state).toBe(state);
  }
});

test("says why a zone cannot be woven", () => {
  expect(() => weave(findDrawnAreas([[square(10)]]))).toThrow(/too narrow/);
  expect(() => weave(findDrawnAreas([[square(20000)]]))).toThrow(/too many/);
});
