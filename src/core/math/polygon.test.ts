import { describe, expect, test } from "bun:test";
import {
  isConvexPolygon,
  isSelfIntersectingPolygon,
  normalizeWinding,
  pointInPolygon,
  signedArea,
  vec2,
} from "./index.ts";

describe("Polygon signedArea and normalizeWinding", () => {
  test("computes signed area for CCW, CW, and degenerate polygons and normalizes to CCW", () => {
    const ccwSquare = [vec2(0, 0), vec2(4, 0), vec2(4, 4), vec2(0, 4)];
    const cwSquare = [vec2(0, 0), vec2(0, 4), vec2(4, 4), vec2(4, 0)];

    expect(signedArea(ccwSquare)).toBe(16);
    expect(signedArea(cwSquare)).toBe(-16);
    expect(signedArea([vec2(0, 0), vec2(1, 0)])).toBe(0);

    const normFromCw = normalizeWinding(cwSquare);
    expect(signedArea(normFromCw)).toBe(16);

    const normFromCcw = normalizeWinding(ccwSquare);
    expect(signedArea(normFromCcw)).toBe(16);
    expect(normFromCcw).toEqual(ccwSquare);
  });
});

describe("Polygon convexity, self-intersection, and containment", () => {
  test("isConvexPolygon detects strictly convex (CCW/CW) vs collinear, zero-edge, concave, bowtie, and pentagram", () => {
    const ccwSquare = [vec2(0, 0), vec2(4, 0), vec2(4, 4), vec2(0, 4)];
    const cwTriangle = [vec2(0, 0), vec2(0, 3), vec2(3, 0)];
    expect(isConvexPolygon(ccwSquare)).toBe(true);
    expect(isConvexPolygon(cwTriangle)).toBe(true);

    // Too few vertices
    expect(isConvexPolygon([vec2(0, 0), vec2(1, 0)])).toBe(false);

    // Zero-length consecutive edge
    expect(isConvexPolygon([vec2(0, 0), vec2(4, 0), vec2(4, 0), vec2(0, 4)])).toBe(false);

    // Collinear consecutive edge (midpoint on bottom edge)
    expect(
      isConvexPolygon([vec2(0, 0), vec2(2, 0), vec2(4, 0), vec2(4, 4), vec2(0, 4)]),
    ).toBe(false);

    // Concave dart
    const concave = [vec2(0, 0), vec2(4, 0), vec2(1, 1), vec2(0, 4)];
    expect(isConvexPolygon(concave)).toBe(false);

    // Bowtie
    const bowtie = [vec2(0, 0), vec2(4, 4), vec2(4, 0), vec2(0, 4)];
    expect(isConvexPolygon(bowtie)).toBe(false);

    // Pentagram (all turns have same sign, but winding number is 2)
    const pentagram = Array.from({ length: 5 }, (_, k) => {
      const angle = (k * 2 * Math.PI * 2) / 5;
      return vec2(Math.cos(angle) * 10, Math.sin(angle) * 10);
    });
    expect(isConvexPolygon(pentagram)).toBe(false);
  });

  test("isSelfIntersectingPolygon distinguishes simple concave/convex polygons from bowties, pentagrams, and foldbacks", () => {
    const square = [vec2(0, 0), vec2(4, 0), vec2(4, 4), vec2(0, 4)];
    const concaveL = [
      vec2(0, 0),
      vec2(4, 0),
      vec2(4, 1),
      vec2(1, 1),
      vec2(1, 4),
      vec2(0, 4),
    ];
    const bowtie = [vec2(0, 0), vec2(4, 4), vec2(4, 0), vec2(0, 4)];
    const foldback = [vec2(0, 0), vec2(4, 0), vec2(2, 0), vec2(0, 4)];

    expect(isSelfIntersectingPolygon(square)).toBe(false);
    expect(isSelfIntersectingPolygon(concaveL)).toBe(false);
    expect(isSelfIntersectingPolygon(bowtie)).toBe(true);
    expect(isSelfIntersectingPolygon(foldback)).toBe(true);
    expect(isSelfIntersectingPolygon([vec2(0, 0), vec2(1, 0)])).toBe(false);
  });

  test("pointInPolygon handles concave regions, boundary points, and outside points", () => {
    const concaveL = [
      vec2(0, 0),
      vec2(4, 0),
      vec2(4, 1),
      vec2(1, 1),
      vec2(1, 4),
      vec2(0, 4),
    ];

    expect(pointInPolygon(vec2(0.5, 0.5), concaveL)).toBe(true);
    expect(pointInPolygon(vec2(3, 0.5), concaveL)).toBe(true);
    expect(pointInPolygon(vec2(0.5, 3), concaveL)).toBe(true);
    // Inside convex hull, outside concave L
    expect(pointInPolygon(vec2(2.5, 2.5), concaveL)).toBe(false);
    // Outside completely
    expect(pointInPolygon(vec2(-1, 2), concaveL)).toBe(false);
    // On boundary edge and vertex
    expect(pointInPolygon(vec2(2, 0), concaveL)).toBe(true);
    expect(pointInPolygon(vec2(1, 1), concaveL)).toBe(true);
    // Degenerate
    expect(pointInPolygon(vec2(0, 0), [vec2(0, 0), vec2(1, 1)])).toBe(false);
  });
});
