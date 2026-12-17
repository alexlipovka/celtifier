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
  drawnZoneUnit,
  warpZone,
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
  return { mesh, cells: result.faceIds.length, ...result };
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

test("arms that taper to a point stay in one piece", () => {
  const star = [[518, 45], [597, 313], [800, 190], [694, 443], [949, 715], [568, 470], [459, 852], [438, 472], [23, 617], [391, 399], [108, 151], [450, 319]];
  const cases = [
    { scale: 2 },
    { scale: 2, cellSize: 7.5 },
    { scale: 2, drift: 10 },
    { scale: 2, cellSize: 7.5, drift: 26, tidy: 0 },
    // Cells about as wide as the arms, joined by a side that is bent by next to nothing or cuts an inner corner.
    { scale: 10 / 4.6, cellSize: 9, gap: 1.6, drift: 16, tidy: 0 },
    { scale: 10 / 4.6, cellSize: 9, gap: 3.2, drift: 40, tidy: 0 },
    { scale: 10 / 7, cellSize: 7.5, gap: 1.6, drift: 16 },
  ];
  for (const { scale, ...change } of cases) {
    const areas = findDrawnAreas([[star.map(([x, y]) => ({ x: scale * x!, y: scale * y! }))]]);
    const { mesh, cells } = weave(areas, { ...DEFAULT_DRAWN_ZONE_OPTIONS, ...change });
    const reached = new Set([mesh.getFaces()[0]!.id]);
    for (const id of reached) {
      for (const { twin } of mesh.getFaceHalfEdges(id)) {
        const { face } = mesh.requireHalfEdge(twin);
        if (face !== null) {
          reached.add(face);
        }
      }
    }
    expect(reached.size).toBe(cells);
  }
});

test("the tips of a triangle follow its corner as it moves by a little", () => {
  const top = (k: number) => {
    const triangle = [{ x: 350 + k, y: 130 - 3 * k }, { x: 420, y: 2070 }, { x: 65, y: 1165 }];
    return Math.min(...weave(findDrawnAreas([[triangle]])).mesh.getVertices().map(({ y }) => y)) - (130 - 3 * k);
  };
  const gaps = Array.from({ length: 10 }, (_, k) => top(k));
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(20);
});

test("a weave bends with a moved corner, keeping to the outline, until cells would be spoiled", () => {
  const ring = square(600);
  const hole = square(200);
  const before = findDrawnAreas([[ring], [hole]]);
  const woven = planDrawnZone(before, RIBBON, DEFAULT_DRAWN_ZONE_OPTIONS).map(weaveZone);
  const unit = drawnZoneUnit(RIBBON);
  const bend = (by: number) =>
    warpZone(woven, before, findDrawnAreas([[ring.map((p, i) => (i === 2 ? { x: p.x + by, y: p.y + by } : p))], [hole]]), unit);

  const same = bend(0)!;
  same[0]!.points.forEach((p, i) => {
    expect(p.x).toBeCloseTo(woven[0]!.points[i]!.x, 6);
    expect(p.y).toBeCloseTo(woven[0]!.points[i]!.y, 6);
  });
  const bent = bend(60)!;
  expect(bent[0]!.cells).toBe(woven[0]!.cells);
  const reach = Math.max(...bent[0]!.points.map(({ x, y }) => Math.min(x, y) * unit));
  expect(reach).toBeGreaterThan(330);
  expect(reach).toBeLessThan(360);
  for (const { x, y } of bent[0]!.points) {
    expect(Math.max(Math.abs(x), Math.abs(y)) * unit).toBeGreaterThan(99);
  }
  expect(bend(-195)).toBeNull();
  expect(warpZone(woven, before, findDrawnAreas([[ring]]), unit)).toBeNull();
});
