import { describe, expect, test } from "bun:test";
import { meshToProjectData, projectDataToMesh } from "../../export/index.ts";
import { generateMatrixMesh, generatePolarRingMesh } from "../../generators/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { boundaryOutline, findSharedEdges, findStampSnap, placeStamp } from "../index.ts";
import type { StampPlacement } from "../index.ts";

const EXACT = 1e-9;

/** `rows` x `cols` grid of square cells with its top-left corner at `(x, y)`. */
function grid(rows: number, cols: number, x = 0, y = 0, cell = 100): HalfEdgeMesh {
  return generateMatrixMesh({ rows, cols, width: cols * cell, height: rows * cell, origin: { x, y } });
}

function snap(target: HalfEdgeMesh, stamp: HalfEdgeMesh, placement: StampPlacement, tolerance: number) {
  return findStampSnap(boundaryOutline(target), boundaryOutline(stamp), placement, tolerance);
}

/** How many placed stamp boundary edges run exactly opposite to a target boundary edge. */
function sharedEdges(target: HalfEdgeMesh, stamp: HalfEdgeMesh, placement: StampPlacement): number {
  const placed = boundaryOutline(projectDataToMesh(placeStamp(meshToProjectData(stamp), placement)));
  const near = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y) < EXACT;
  return placed.edges.filter((s) => boundaryOutline(target).edges.some((t) => near(s.a, t.b) && near(s.b, t.a))).length;
}

const upright = (x: number, y: number): StampPlacement => ({
  position: { x, y },
  rotationDeg: 0,
  scale: 1,
  mirrored: false,
});

describe("findStampSnap", () => {
  test("slides a grid flush against the facing side of another grid", () => {
    const snapped = snap(grid(2, 2), grid(2, 2), upright(307, 95), 20)!;

    expect(snapped.position.x).toBeCloseTo(300, 9);
    expect(snapped.position.y).toBeCloseTo(100, 9);
    expect(snapped.rotationDeg).toBe(0);
    expect(snapped.scale).toBeCloseTo(1, 12);
    expect(snapped.mirrored).toBe(false);
  });

  test("turns and scales the stamp to lay its edges on the target's", () => {
    const target = grid(2, 2);
    const stamp = grid(2, 2, 500, -40, 90);
    const snapped = snap(target, stamp, { ...upright(305, 97), rotationDeg: 98 }, 30)!;

    expect(snapped.rotationDeg).toBeCloseTo(90, 9);
    expect(snapped.scale).toBeCloseTo(100 / 90, 9);
    expect(sharedEdges(target, stamp, snapped)).toBe(2);
  });

  test("snaps a mirrored stamp without unmirroring it", () => {
    const target = grid(2, 2);
    const stamp = grid(2, 3);
    const snapped = snap(target, stamp, { ...upright(352, 104), mirrored: true, rotationDeg: 4 }, 20)!;

    expect(snapped.mirrored).toBe(true);
    expect(sharedEdges(target, stamp, snapped)).toBe(2);
  });

  test("fits a stamp onto one chord of a polar ring", () => {
    const ring = generatePolarRingMesh({ rings: 1, sectors: 12, innerRadius: 50, outerRadius: 200 });
    const chord = 2 * 200 * Math.sin(Math.PI / 12);
    const angle = 45;
    const reach = 200 * Math.cos(Math.PI / 12) + chord / 2;
    const at = (deg: number, r: number) => ({ x: r * Math.cos((deg * Math.PI) / 180), y: r * Math.sin((deg * Math.PI) / 180) });
    const snapped = snap(ring, grid(1, 1), { position: at(angle + 1, reach + 5), rotationDeg: angle - 6, scale: 1, mirrored: false }, 25)!;

    expect(snapped.rotationDeg).toBeCloseTo(angle, 9);
    expect(snapped.scale).toBeCloseTo(chord / 100, 9);
    expect(snapped.position.x).toBeCloseTo(at(angle, reach).x, 9);
    expect(snapped.position.y).toBeCloseTo(at(angle, reach).y, 9);
  });

  test("prefers the placement sharing more edges over the nearest one", () => {
    const target = grid(3, 1);
    const stamp = grid(3, 1);
    // Off by 55 vertically: one cell out of step is nearer, but shares two edges instead of three.
    const snapped = snap(target, stamp, upright(150, 205), 80)!;

    expect(snapped.position.y).toBeCloseTo(150, 9);
    expect(sharedEdges(target, stamp, snapped)).toBe(3);
  });

  test("gives null past the distance tolerance", () => {
    expect(snap(grid(1, 1), grid(1, 1), upright(159, 50), 10)).not.toBeNull();
    expect(snap(grid(1, 1), grid(1, 1), upright(161, 50), 10)).toBeNull();
    expect(snap(new HalfEdgeMesh(), grid(1, 1), upright(0, 0), 10)).toBeNull();
  });

  test("turns by at most 15 degrees and scales by at most 15%", () => {
    const at = (rotationDeg: number, scale: number) =>
      snap(grid(1, 1), grid(1, 1), { ...upright(150, 50), rotationDeg, scale }, 20);

    expect(at(15, 1)).not.toBeNull();
    expect(at(-15, 1)).not.toBeNull();
    expect(at(16, 1)).toBeNull();
    expect(at(375, 1)!.rotationDeg).toBeCloseTo(360, 9);
    expect(at(0, 1 / 1.15)).not.toBeNull();
    expect(at(0, 1 / 1.16)).toBeNull();
    expect(at(0, 1 / 0.85)).not.toBeNull();
    expect(at(0, 1 / 0.84)).toBeNull();
  });

  test("stays well under a frame on large meshes", () => {
    const target = boundaryOutline(grid(60, 60, 0, 0, 10));
    const stamp = boundaryOutline(grid(60, 60, 0, 0, 10));
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      expect(findStampSnap(target, stamp, { ...upright(903, 302 + i / 10), rotationDeg: 2 }, 15)).not.toBeNull();
    }
    expect((performance.now() - start) / 20).toBeLessThan(16);
  });
});

describe("findSharedEdges", () => {
  const shared = (placement: StampPlacement): string[] =>
    findSharedEdges(boundaryOutline(grid(2, 2)), boundaryOutline(grid(2, 2)), placement)
      .map(({ a, b }) => `${(a.x + b.x) / 2},${(a.y + b.y) / 2}`)
      .sort();

  test("lists the target edges the placed stamp runs along", () => {
    expect(shared(upright(300, 100))).toEqual(["200,150", "200,50"]);
    expect(shared(upright(300, 200))).toEqual(["200,150"]);
    expect(shared({ ...upright(300, 100), mirrored: true, rotationDeg: 90 })).toEqual(["200,150", "200,50"]);
  });

  test("is empty for edges that only come close", () => {
    expect(shared(upright(302, 100))).toEqual([]);
    expect(shared(upright(300, 130))).toEqual([]);
  });
});
