import { describe, expect, test } from "bun:test";
import {
  buildKnotGeometry,
  buildTaperedOutline,
  CORNER_JOINS,
  cubicBezierTangent,
  flattenCubicBezier,
  generateMatrixMesh,
  perp,
  rotate,
  solveKnot,
  vec2,
} from "../../index.ts";
import type { CornerJoin, EndCapStyle, Vec2 } from "../../index.ts";
import { buildOuterCorner, leaveCorner } from "../outerCorner.ts";

const ORIGIN = vec2(0, 0);
const HALF_WIDTH = 10;

/** A corner at the origin that turns left by `degrees`, with its outer side on the right. */
function corner(degrees: number, join: CornerJoin, curvatures: readonly [number, number] = [0, 0], limit = 2.5): Vec2[] {
  const before = vec2(1, 0);
  const after = rotate(before, (degrees * Math.PI) / 180);
  return buildOuterCorner(
    ORIGIN,
    { tan: before, norm: perp(before), curvature: curvatures[0] },
    { tan: after, norm: perp(after), curvature: curvatures[1] },
    -HALF_WIDTH,
    join,
    0.001,
    limit,
  );
}

describe("buildOuterCorner", () => {
  test("a bevel adds nothing between the offsets", () => {
    expect(corner(90, "bevel")).toEqual([]);
  });

  test("miter, miter-clip and arcs share the tip of a straight corner within the limit", () => {
    for (const join of ["miter", "miter-clip", "arcs"] as const) {
      const [tip, ...rest] = corner(90, join);
      expect(rest).toEqual([]);
      expect(tip!.x).toBeCloseTo(10, 9);
      expect(tip!.y).toBeCloseTo(-10, 9);
    }
  });

  test("past the limit a miter becomes a bevel and the other two are cut square to the bisector", () => {
    expect(corner(150, "miter")).toEqual([]);
    const outward = rotate(vec2(0, -1), (75 * Math.PI) / 180);
    for (const join of ["miter-clip", "arcs"] as const) {
      const points = corner(150, join);
      expect(points).toHaveLength(2);
      for (const { x, y } of points) expect(x * outward.x + y * outward.y).toBeCloseTo(25, 9);
      // The first point is still on the edge it continues.
      expect(points[0]!.y).toBeCloseTo(-10, 9);
    }
  });

  test("a hairpin is clipped at the limit", () => {
    const points = corner(180, "miter-clip");
    expect(points.map(({ x }) => x)).toEqual([expect.closeTo(25, 6), expect.closeTo(25, 6)]);
    expect(points.map(({ y }) => y)).toEqual([expect.closeTo(-10, 6), expect.closeTo(10, 6)]);
  });

  test("arcs continue the edges along circles concentric with the path", () => {
    const radius = 40;
    // Both sides bend left, so the outer edges have a radius of 50 about the centers of the path's circles.
    const points = corner(90, "arcs", [1 / radius, 1 / radius]);
    const centers = [vec2(0, radius), vec2(-radius, 0)];
    expect(points.length).toBeGreaterThan(3);
    for (const p of points) {
      const onEdge = centers.some((c) => Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - 50) < 1e-6);
      expect(onEdge).toBe(true);
    }
    const tip = points.find((p) => centers.every((c) => Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - 50) < 1e-6))!;
    expect(Math.hypot(tip.x, tip.y)).toBeLessThan(Math.hypot(10, 10));
  });

  test("an arc meets a straight edge on that edge", () => {
    const points = corner(90, "arcs", [1 / 40, 0]);
    const tip = points.at(-1)!;
    expect(tip.x).toBeCloseTo(10, 9);
    expect(Math.hypot(tip.x, tip.y - 40)).toBeCloseTo(50, 9);
  });

  test("arcs are cut at the limit, and fall back to a clipped miter when their circles never meet", () => {
    const full = corner(90, "arcs", [1 / 40, 1 / 60]);
    const cut = corner(90, "arcs", [1 / 40, 1 / 60], 1.1);
    const reach = (points: readonly Vec2[]): number => Math.max(...points.map(({ x, y }) => Math.hypot(x, y)));
    expect(reach(full)).toBeGreaterThan(12);
    expect(reach(cut)).toBeLessThan(11.6);
    expect(corner(170, "arcs", [-1 / 40, -1 / 40])).toEqual(corner(170, "miter-clip"));
  });

  test("every join stays finite and within the limit for any turn and curvature", () => {
    for (const join of CORNER_JOINS) {
      for (let degrees = 10; degrees <= 180; degrees += 5) {
        for (const a of [-0.2, -0.02, 0, 0.02, 0.099, 0.2]) {
          for (const b of [-0.2, -0.02, 0, 0.02, 0.099, 0.2]) {
            for (const { x, y } of corner(degrees, join, [a, b])) {
              expect(Math.hypot(x, y)).toBeLessThan(2.5 * HALF_WIDTH + 2 * HALF_WIDTH);
            }
          }
        }
      }
    }
  });
});

describe("leaveCorner", () => {
  const degreesBetween = (a: Vec2, b: Vec2): number => (Math.acos(Math.min(1, a.x * b.x + a.y * b.y)) * 180) / Math.PI;

  test("recovers the tangent and curvature of a flattened circle", () => {
    const at = (k: number): Vec2 | undefined => (k < 20 ? vec2(30 * Math.cos(k / 10), 30 * Math.sin(k / 10)) : undefined);
    const { dir, curvature } = leaveCorner(at);
    expect(degreesBetween(dir, vec2(0, 1))).toBeLessThan(0.01);
    expect(curvature).toBeCloseTo(1 / 30, 4);
    expect(leaveCorner((k) => at(19 - k)).curvature).toBeCloseTo(-1 / 30, 4);
  });

  test("a straight run up to another corner keeps its direction", () => {
    const points = [vec2(0, 0), vec2(5, 0), vec2(5, 5)];
    expect(leaveCorner((k) => points[k])).toEqual({ dir: vec2(1, 0), curvature: 0 });
    const intoCurve = [vec2(0, 0), vec2(50, 0), vec2(52, 0.2), vec2(54, 0.6)];
    expect(leaveCorner((k) => intoCurve[k])).toEqual({ dir: vec2(1, 0), curvature: 0 });
  });

  test("finds the tangents of every flattened strand that ends in a corner", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
      for (const ribbonWidth of [10, 20, 40]) {
        const { strands } = buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth, cornerStyle });
        for (const segment of strands.flatMap((s) => s.segments)) {
          const points = flattenCubicBezier(segment, 0.05);
          if (points.length < 4) continue;
          expect(degreesBetween(leaveCorner((k) => points[k]).dir, cubicBezierTangent(segment, 0))).toBeLessThan(0.75);
        }
      }
    }
  });
});

describe("joins of curved ribbons", () => {
  test("a hairpin between two curves is clipped with parallel sides", () => {
    const arm = (side: 1 | -1): Vec2[] =>
      Array.from({ length: 12 }, (_, k) => vec2(40 * Math.sin(k / 10), side * 40 * (1 - Math.cos(k / 10))));
    const points = [...arm(1).reverse(), ...arm(-1).slice(1)];
    for (const cornerJoin of ["miter-clip", "arcs"] as const) {
      const [ring] = buildTaperedOutline(points, () => 8, { closed: false, cornerJoin, miterLimit: 2.5, chordTolerance: 0.01 });
      const tip = ring!.filter(({ x }) => x < -19);
      expect(tip.map(({ x }) => x)).toEqual([expect.closeTo(-20, 1), expect.closeTo(-20, 1)]);
      expect(tip.map(({ y }) => Math.abs(y))).toEqual([expect.closeTo(8, 1), expect.closeTo(8, 1)]);
    }
  });
});

describe("end caps of an outline", () => {
  const ends = (endCap: EndCapStyle): number[] => {
    const rings = buildTaperedOutline(
      [{ x: 0, y: 0, widthScale: 2 }, { x: 100, y: 0, widthScale: 1 }],
      (widthScale) => 5 * widthScale,
      { closed: false, cornerJoin: "round", chordTolerance: 0.01, endCap },
    );
    const xs = rings.flat().map(({ x }) => x);
    return [Math.min(...xs), Math.max(...xs)];
  };

  test("a square cap runs on by half the local width, as far as a round one", () => {
    expect(ends("flat")).toEqual([0, 100]);
    expect(ends("square")).toEqual([-10, 105]);
    const [left, right] = ends("round");
    expect(left).toBeCloseTo(-10, 1);
    expect(right).toBeCloseTo(105, 1);
  });
});
