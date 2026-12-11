import { describe, expect, test } from "bun:test";
import {
  approxCubicBezierLength,
  cubicBezierBounds,
  cubicBezierMaxDeviationSq,
  cubicBezierTangent,
  evalCubicBezier,
  evalCubicBezierDerivative,
  splitCubicBezier,
  vec2,
} from "../index.ts";
import type { CubicBezier } from "../index.ts";

describe("CubicBezier evaluation, derivative, and tangent", () => {
  test("evaluates midpoint, endpoints, derivative, and unit tangent including collapsed handles", () => {
    const curve: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(0, 4),
      p2: vec2(4, 4),
      p3: vec2(4, 0),
    };

    expect(evalCubicBezier(curve, 0)).toEqual({ x: 0, y: 0 });
    expect(evalCubicBezier(curve, 1)).toEqual({ x: 4, y: 0 });
    const mid = evalCubicBezier(curve, 0.5);
    expect(mid.x).toBeCloseTo(2, 10);
    expect(mid.y).toBeCloseTo(3, 10);

    // At t=0: derivative is 3*(p1 - p0) = (0, 12)
    expect(evalCubicBezierDerivative(curve, 0)).toEqual({ x: 0, y: 12 });
    expect(cubicBezierTangent(curve, 0)).toEqual({ x: 0, y: 1 });
    // At t=0.5: symmetric arch tangent is horizontal (+1, 0)
    const tMid = cubicBezierTangent(curve, 0.5);
    expect(tMid.x).toBeCloseTo(1, 10);
    expect(tMid.y).toBeCloseTo(0, 10);

    // Collapsed handle p1 == p0 falls back cleanly without NaN
    const collapsedStart: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(0, 0),
      p2: vec2(3, 4),
      p3: vec2(6, 0),
    };
    const t0 = cubicBezierTangent(collapsedStart, 0);
    expect(t0.x).toBeCloseTo(0.6, 10);
    expect(t0.y).toBeCloseTo(0.8, 10);

    // Completely degenerate point curve returns zero vector
    const pointCurve: CubicBezier = {
      p0: vec2(1, 2),
      p1: vec2(1, 2),
      p2: vec2(1, 2),
      p3: vec2(1, 2),
    };
    expect(cubicBezierTangent(pointCurve, 0)).toEqual({ x: 0, y: 0 });
  });
});

describe("CubicBezier de Casteljau split, tight bounds, and arc length", () => {
  test("splitCubicBezier reproduces exact left and right sub-curves", () => {
    const curve: CubicBezier = {
      p0: vec2(1, 2),
      p1: vec2(4, 10),
      p2: vec2(9, -3),
      p3: vec2(12, 5),
    };
    const t = 0.35;
    const { left, right } = splitCubicBezier(curve, t);

    const join = evalCubicBezier(curve, t);
    expect(left.p0).toEqual(curve.p0);
    expect(right.p3).toEqual(curve.p3);
    expect(left.p3.x).toBeCloseTo(join.x, 12);
    expect(left.p3.y).toBeCloseTo(join.y, 12);
    expect(right.p0.x).toBeCloseTo(join.x, 12);
    expect(right.p0.y).toBeCloseTo(join.y, 12);

    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      const lp = evalCubicBezier(left, u);
      const origL = evalCubicBezier(curve, u * t);
      expect(lp.x).toBeCloseTo(origL.x, 10);
      expect(lp.y).toBeCloseTo(origL.y, 10);

      const rp = evalCubicBezier(right, u);
      const origR = evalCubicBezier(curve, t + u * (1 - t));
      expect(rp.x).toBeCloseTo(origR.x, 10);
      expect(rp.y).toBeCloseTo(origR.y, 10);
    }
  });

  test("cubicBezierBounds computes tight analytic bounds tighter than control hull", () => {
    // Symmetric arch: control points have y up to 4, curve peaks at y = 3
    const arch: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(0, 4),
      p2: vec2(4, 4),
      p3: vec2(4, 0),
    };
    const archBounds = cubicBezierBounds(arch);
    expect(archBounds.minX).toBeCloseTo(0, 10);
    expect(archBounds.maxX).toBeCloseTo(4, 10);
    expect(archBounds.minY).toBeCloseTo(0, 10);
    expect(archBounds.maxY).toBeCloseTo(3, 10);

    // S-curve with internal X and Y extrema
    const sCurve: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(10, 8),
      p2: vec2(-6, -4),
      p3: vec2(4, 2),
    };
    const b = cubicBezierBounds(sCurve);
    // Verify against dense sampling (1000 steps)
    let sampleMinX = Infinity;
    let sampleMaxX = -Infinity;
    let sampleMinY = Infinity;
    let sampleMaxY = -Infinity;
    for (let i = 0; i <= 1000; i++) {
      const p = evalCubicBezier(sCurve, i / 1000);
      sampleMinX = Math.min(sampleMinX, p.x);
      sampleMaxX = Math.max(sampleMaxX, p.x);
      sampleMinY = Math.min(sampleMinY, p.y);
      sampleMaxY = Math.max(sampleMaxY, p.y);
    }
    expect(b.minX).toBeCloseTo(sampleMinX, 4);
    expect(b.maxX).toBeCloseTo(sampleMaxX, 4);
    expect(b.minY).toBeCloseTo(sampleMinY, 4);
    expect(b.maxY).toBeCloseTo(sampleMaxY, 4);
    expect(b.minX).toBeLessThanOrEqual(sampleMinX + 1e-12);
    expect(b.maxX).toBeGreaterThanOrEqual(sampleMaxX - 1e-12);

    // Quadratic-degenerate cubic (a === 0 in X, linear in Y): B'(t) = 0 linear case
    // x(t) = 12*t - 24*t^2 => peak at t=0.25 where x(0.25) = 1.5
    const quadDegenerate: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(4, 2),
      p2: vec2(0, 4),
      p3: vec2(-12, 6),
    };
    const qb = cubicBezierBounds(quadDegenerate);
    expect(qb.maxX).toBeCloseTo(1.5, 10);
    expect(qb.minX).toBeCloseTo(-12, 10);
  });

  test("approxCubicBezierLength estimates linear and quarter-circle arc lengths accurately", () => {
    const line: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(1, 4 / 3),
      p2: vec2(2, 8 / 3),
      p3: vec2(3, 4),
    };
    expect(approxCubicBezierLength(line)).toBeCloseTo(5, 10);

    const r = 10;
    const k = 0.5522847498 * r;
    const quarterCircle: CubicBezier = {
      p0: vec2(r, 0),
      p1: vec2(r, k),
      p2: vec2(k, r),
      p3: vec2(0, r),
    };
    expect(approxCubicBezierLength(quarterCircle, 64)).toBeCloseTo((Math.PI * r) / 2, 2);
  });

  test("cubicBezierMaxDeviationSq returns 0 for collinear chord handles and upper-bounds midpoint deviation", () => {
    const straight: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(2, 1),
      p2: vec2(4, 2),
      p3: vec2(6, 3),
    };
    expect(cubicBezierMaxDeviationSq(straight)).toBeCloseTo(0, 12);

    const arch: CubicBezier = {
      p0: vec2(0, 0),
      p1: vec2(0, 4),
      p2: vec2(4, 4),
      p3: vec2(4, 0),
    };
    // Exact bound: (3/4)^2 * max(||p1 - (4/3, 0)||^2, ||p2 - (8/3, 0)||^2)
    // = 0.5625 * ((4/3)^2 + 4^2) = 0.5625 * (16/9 + 16) = 1 + 9 = 10
    expect(cubicBezierMaxDeviationSq(arch)).toBeCloseTo(10, 10);
  });
});
