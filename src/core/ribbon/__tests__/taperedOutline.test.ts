import { describe, expect, test } from "bun:test";
import { buildTaperedOutline, signedArea } from "../../index.ts";
import type { RibbonPoint, Vec2 } from "../../index.ts";

/** Winding number of `rings` around `p`; a nonzero fill paints `p` unless it is 0. */
function winding(rings: readonly (readonly Vec2[])[], p: Vec2): number {
  let count = 0;
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const side = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (a.y <= p.y && b.y > p.y && side > 0) count++;
      if (a.y > p.y && b.y <= p.y && side < 0) count--;
    });
  }
  return count;
}

const half = (scale: number): number => 5 * scale;
const options = { closed: false, cornerJoin: "miter", chordTolerance: 0.01 } as const;

describe("buildTaperedOutline", () => {
  test("a straight taper is a trapezium as wide as the scales say", () => {
    const points: RibbonPoint[] = [{ x: 0, y: 0, widthScale: 2 }, { x: 100, y: 0, widthScale: 1 }];
    const rings = buildTaperedOutline(points, half, options);
    expect(rings).toHaveLength(1);
    expect(signedArea([...rings[0]!])).toBeCloseTo(1500, 9);
    expect(winding(rings, { x: 1, y: 9.8 })).toBe(1);
    expect(winding(rings, { x: 99, y: 5.2 })).toBe(0);
  });

  test("round caps add half a disc of the local width", () => {
    const points: RibbonPoint[] = [{ x: 0, y: 0, widthScale: 2 }, { x: 100, y: 0, widthScale: 1 }];
    const rings = buildTaperedOutline(points, half, { ...options, roundCaps: true });
    expect(winding(rings, { x: -9.8, y: 0 })).toBe(1);
    expect(winding(rings, { x: 104.8, y: 0 })).toBe(1);
    expect(winding(rings, { x: 105.2, y: 0 })).toBe(0);
  });

  test("a closed ring keeps its hole", () => {
    const points: RibbonPoint[] = Array.from({ length: 120 }, (_, i) => {
      const a = (i / 120) * 2 * Math.PI;
      return { x: 50 * Math.cos(a), y: 50 * Math.sin(a), widthScale: 1.5 + 0.5 * Math.cos(a) };
    });
    const rings = buildTaperedOutline(points, half, { ...options, closed: true });
    expect(winding(rings, { x: 0, y: 0 })).toBe(0);
    expect(winding(rings, { x: 59.5, y: 0 })).toBe(1);
    expect(winding(rings, { x: -54.5, y: 0 })).toBe(1);
    expect(winding(rings, { x: -56, y: 0 })).toBe(0);
  });

  test("a bend tighter than the ribbon is wide leaves no unpainted spot", () => {
    const radius = 4;
    const points: RibbonPoint[] = [
      { x: -30, y: -radius, widthScale: 1 },
      ...Array.from({ length: 25 }, (_, i) => {
        const a = -Math.PI / 2 + (i / 24) * Math.PI;
        return { x: radius * Math.cos(a), y: radius * Math.sin(a), widthScale: 2 };
      }),
      { x: -30, y: radius, widthScale: 1 },
    ];
    const rings = buildTaperedOutline(points, half, options);
    for (let x = -28; x <= 13; x += 0.37) {
      for (let y = -8; y <= 8; y += 0.37) {
        const distance = Math.min(...points.slice(1, -1).map((p) => Math.hypot(p.x - x, p.y - y)));
        if (distance < 9) expect(winding(rings, { x: x + 1e-4, y: y + 1e-4 })).toBeGreaterThan(0);
      }
    }
  });

  test("a right-angle corner is mitred outside and filled inside", () => {
    const points: RibbonPoint[] = [
      { x: 0, y: 0, widthScale: 1 }, { x: 50, y: 0, widthScale: 2 }, { x: 50, y: 50, widthScale: 1 },
    ];
    const rings = buildTaperedOutline(points, half, options);
    expect(winding(rings, { x: 59, y: -9 })).toBeGreaterThan(0);
    expect(winding(rings, { x: 45, y: 5 })).toBeGreaterThan(0);
    const round = buildTaperedOutline(points, half, { ...options, cornerJoin: "round" });
    expect(winding(round, { x: 59, y: -9 })).toBe(0);
  });
});
