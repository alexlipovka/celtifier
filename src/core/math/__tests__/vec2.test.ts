import { describe, expect, test } from "bun:test";
import {
  add,
  cross,
  dist,
  distSq,
  dot,
  len,
  lenSq,
  lerp,
  midpoint,
  neg,
  normalize,
  perp,
  rotate,
  scale,
  sub,
  vec2,
} from "../index.ts";

describe("Vec2 basic operations", () => {
  test("midpoint is halfway between two points", () => {
    expect(midpoint(vec2(3, 4), vec2(1, -2))).toEqual({ x: 2, y: 1 });
  });

  test("constructs and performs arithmetic (add, sub, scale, neg, dot, cross)", () => {
    const a = vec2(3, 4);
    const b = vec2(1, -2);

    expect(a).toEqual({ x: 3, y: 4 });
    expect(add(a, b)).toEqual({ x: 4, y: 2 });
    expect(sub(a, b)).toEqual({ x: 2, y: 6 });
    expect(scale(a, 2.5)).toEqual({ x: 7.5, y: 10 });
    expect(neg(b)).toEqual({ x: -1, y: 2 });
    expect(dot(a, b)).toBe(-5);
    expect(cross(a, b)).toBe(-10);
  });

  test("computes lengths, distances, perp, rotate, lerp, and safe normalize", () => {
    const a = vec2(3, 4);
    const b = vec2(0, 0);

    expect(lenSq(a)).toBe(25);
    expect(len(a)).toBe(5);
    expect(distSq(a, vec2(6, 8))).toBe(25);
    expect(dist(a, vec2(6, 8))).toBe(5);

    const n = normalize(a);
    expect(n.x).toBeCloseTo(0.6, 12);
    expect(n.y).toBeCloseTo(0.8, 12);
    expect(normalize(b)).toEqual({ x: 0, y: 0 });
    expect(normalize(vec2(1e-16, -1e-16))).toEqual({ x: 0, y: 0 });

    expect(perp(vec2(3, 4))).toEqual({ x: -4, y: 3 });

    const r = rotate(vec2(1, 0), Math.PI / 2);
    expect(r.x).toBeCloseTo(0, 12);
    expect(r.y).toBeCloseTo(1, 12);

    expect(lerp(vec2(0, 10), vec2(10, 20), 0.25)).toEqual({ x: 2.5, y: 12.5 });
  });
});
