import { describe, expect, test } from "bun:test";
import {
  closestPointOnSegment,
  lineLineIntersection,
  pointToSegmentDistance,
  segmentSegmentIntersection,
  vec2,
} from "../index.ts";

describe("Segment closest point and distance", () => {
  test("projects point onto interior, endpoints, and degenerate zero-length segment", () => {
    const a = vec2(0, 0);
    const b = vec2(10, 0);

    expect(closestPointOnSegment(vec2(4, 3), a, b)).toEqual({ x: 4, y: 0 });
    expect(pointToSegmentDistance(vec2(4, 3), a, b)).toBe(3);

    expect(closestPointOnSegment(vec2(-5, 2), a, b)).toEqual({ x: 0, y: 0 });
    expect(closestPointOnSegment(vec2(15, -4), a, b)).toEqual({ x: 10, y: 0 });

    const degenerate = vec2(3, 4);
    expect(closestPointOnSegment(vec2(6, 8), degenerate, degenerate)).toEqual({ x: 3, y: 4 });
    expect(pointToSegmentDistance(vec2(6, 8), degenerate, degenerate)).toBe(5);
  });
});

describe("Line and segment intersections", () => {
  test("computes line-line intersections and returns null for parallel, collinear, or zero-length lines", () => {
    const hit = lineLineIntersection(vec2(0, 0), vec2(2, 2), vec2(0, 2), vec2(2, 0));
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(1, 10);
    expect(hit!.y).toBeCloseTo(1, 10);

    // Intersects outside both defining segments (infinite lines)
    const ext = lineLineIntersection(vec2(0, 0), vec2(1, 0), vec2(5, 1), vec2(5, 2));
    expect(ext).not.toBeNull();
    expect(ext!.x).toBeCloseTo(5, 10);
    expect(ext!.y).toBeCloseTo(0, 10);

    // Parallel
    expect(lineLineIntersection(vec2(0, 0), vec2(4, 0), vec2(0, 2), vec2(4, 2))).toBeNull();
    // Collinear
    expect(lineLineIntersection(vec2(0, 0), vec2(2, 0), vec2(3, 0), vec2(5, 0))).toBeNull();
    // Zero-length defining segment
    expect(lineLineIntersection(vec2(1, 1), vec2(1, 1), vec2(0, 0), vec2(2, 2))).toBeNull();
  });

  test("computes segment-segment intersections including endpoint touches and rejects non-overlapping or parallel", () => {
    // Proper crossing
    const crossHit = segmentSegmentIntersection(vec2(0, 0), vec2(4, 4), vec2(0, 4), vec2(4, 0));
    expect(crossHit).not.toBeNull();
    expect(crossHit!.x).toBeCloseTo(2, 10);
    expect(crossHit!.y).toBeCloseTo(2, 10);

    // T-junction at endpoint
    const tHit = segmentSegmentIntersection(vec2(0, 0), vec2(4, 0), vec2(2, 0), vec2(2, 3));
    expect(tHit).not.toBeNull();
    expect(tHit!.x).toBeCloseTo(2, 10);
    expect(tHit!.y).toBeCloseTo(0, 10);

    // Lines cross, but segments do not reach
    expect(segmentSegmentIntersection(vec2(0, 0), vec2(1, 0), vec2(5, -1), vec2(5, 1))).toBeNull();

    // Parallel & collinear
    expect(segmentSegmentIntersection(vec2(0, 0), vec2(2, 0), vec2(0, 1), vec2(2, 1))).toBeNull();
    expect(segmentSegmentIntersection(vec2(0, 0), vec2(2, 0), vec2(1, 0), vec2(3, 0))).toBeNull();
  });
});
