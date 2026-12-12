import { describe, expect, test } from "bun:test";
import { dist, evalCubicBezier, pointToSegmentDistance, sub } from "../../math/index.ts";
import type { BezierOrdinates, Vec2 } from "../../math/index.ts";
import { buildEarLine, sampleEar } from "../index.ts";
import type { EarSegment } from "../index.ts";

const HALF_WIDTH = 5;
const VERTEX = { x: 0, y: 0 };
const ROUND = { p0: { x: 30, y: 7 }, p1: { x: 17, y: 7 }, p2: { x: 7, y: 17 }, p3: { x: 7, y: 30 } };

/** A corner between walls along the positive axes, 2 units clear of either, as in K&C Fig. 4c. */
function corner(reach: number, taper?: BezierOrdinates): EarSegment {
  return { ...ROUND, ...(taper && { taper }), ear: { vertex: VERTEX, side: 1, reach } };
}

function earLine(reach: number, inset = 0, halfWidth = HALF_WIDTH, taper?: BezierOrdinates): { points: readonly Vec2[]; tip: Vec2 } {
  const segment = corner(reach, taper);
  const { points, indexOf, tipSample } = buildEarLine(segment, sampleEar(segment, halfWidth, 0.01), halfWidth, () => inset);
  return { points, tip: points[indexOf[tipSample]!]! };
}

function distanceToLine(p: Vec2, line: readonly Vec2[]): number {
  return Math.min(...line.slice(1).map((b, i) => pointToSegmentDistance(p, line[i]!, b)));
}

function tipAngleDeg(points: readonly Vec2[], tip: Vec2): number {
  const at = points.indexOf(tip);
  const [a, b] = [sub(points[at - 1]!, tip), sub(points[at + 1]!, tip)];
  return (Math.abs(Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)) * 180) / Math.PI;
}

describe("buildEarLine", () => {
  // The middle of the centreline is at (13.625, 13.625) and the outline 5 units nearer to the vertex.
  const median = 13.625 - 5 * Math.SQRT1_2;

  test("moves the middle of the outline the given part of the way to the vertex", () => {
    for (const reach of [0.5, 0.8, 1]) {
      const { tip } = earLine(reach);
      expect(tip.x).toBeCloseTo(median * (1 - reach), 9);
      expect(tip.y).toBeCloseTo(median * (1 - reach), 9);
    }
  });

  test("starts and ends on the round outline", () => {
    const { points } = earLine(0.8);
    expect(dist(points[0]!, { x: 30, y: 2 })).toBeLessThan(1e-9);
    expect(dist(points.at(-1)!, { x: 2, y: 30 })).toBeLessThan(1e-9);
  });

  test("runs almost straight along the walls to a right-angled tip, and never reaches a wall", () => {
    const { points, tip } = earLine(0.75);
    expect(tipAngleDeg(points, tip)).toBeGreaterThan(80);
    expect(tipAngleDeg(points, tip)).toBeLessThan(100);
    for (const p of points) {
      expect(Math.abs(Math.min(p.x, p.y) - 2)).toBeLessThan(0.6);
    }
    for (const p of earLine(1).points) {
      expect(Math.min(p.x, p.y)).toBeGreaterThanOrEqual(0);
    }
  });

  test("keeps an inset line at one distance from the outline, with a sharp tip of its own", () => {
    const outline = earLine(0.8).points;
    const { points, tip } = earLine(0.8, 1.5);
    for (const p of points) {
      expect(distanceToLine(p, outline)).toBeCloseTo(1.5, 1);
    }
    expect(tipAngleDeg(points, tip)).toBeLessThan(110);
  });

  test("starts from the outline at the local width", () => {
    const { points, tip } = earLine(0.5, 0, 5, [1, 13 / 15, 11 / 15, 3 / 5]);
    expect(tip.x).toBeCloseTo((13.625 - 4 * Math.SQRT1_2) / 2, 9);
    expect(dist(points.at(-1)!, { x: 4, y: 30 })).toBeLessThan(1e-9);
  });

  test("stays round where the outline already reaches past the vertex", () => {
    const { points } = earLine(0.8, 0, 25);
    const middle = evalCubicBezier(ROUND, 0.5);
    expect(points.some((p) => Math.abs(dist(p, middle) - 25) < 1e-9)).toBe(true);
  });
});
