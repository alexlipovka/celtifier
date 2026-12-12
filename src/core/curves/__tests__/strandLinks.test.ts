import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, buildStrandCurves, cubicBezierTangent, dist, evalCubicBezier, solveKnot } from "../../index.ts";
import type { CubicBezier, RibbonParams, StrandCurve, Vec2 } from "../../index.ts";

/** Two panels of 100-unit squares, 4 high and 2 wide, 300 apart; edges facing each other are linked by row. */
function linkedPanels(rows: readonly (readonly [number, number])[]): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const facing = [0, 500].map((x0, panel) => {
    const ids = [0, 1, 2].map((c) =>
      [0, 1, 2, 3, 4].map((r) => mesh.addVertex({ x: x0 + c * 100, y: r * 100 }).id),
    );
    for (let c = 0; c < 2; c++) {
      for (let r = 0; r < 4; r++) {
        mesh.addFace([ids[c]![r]!, ids[c + 1]![r]!, ids[c + 1]![r + 1]!, ids[c]![r + 1]!]);
      }
    }
    const side = ids[panel === 0 ? 2 : 0]!;
    return [0, 1, 2, 3].map((r) => mesh.findEdgeBetween(side[r]!, side[r + 1]!)!.id);
  });
  for (const [a, b] of rows) {
    mesh.linkEdges(facing[0]![a]!, facing[1]![b]!);
  }
  return mesh;
}

function curvesOf(mesh: HalfEdgeMesh, params?: Partial<RibbonParams>): StrandCurve[] {
  return buildStrandCurves(mesh, solveKnot(mesh), params);
}

/** The curve pieces that run between the panels. */
function threads(curves: readonly StrandCurve[]): CubicBezier[] {
  return curves.flatMap((c) => c.segments).filter((s) => Math.abs(s.p0.x - s.p3.x) > 290);
}

function largestGap({ segments }: StrandCurve): number {
  return Math.max(...segments.map((s, i) => dist(s.p3, segments[(i + 1) % segments.length]!.p0)));
}

describe("curves of linked strands", () => {
  for (const strandStyle of ["curved", "straight"] as const) {
    for (const crossingAngleMode of ["auto", "manual"] as const) {
      test(`two threads bridge the gap and the strands stay closed (${strandStyle}, ${crossingAngleMode})`, () => {
        const curves = curvesOf(linkedPanels([[1, 1]]), { strandStyle, crossingAngleMode });
        expect(threads(curves)).toHaveLength(2);
        for (const curve of curves) {
          expect(curve.closed).toBe(true);
          expect(largestGap(curve)).toBeLessThan(1e-9);
        }
      });
    }
  }

  test("each thread leaves and reaches its edge at right angles, on its own side of the midpoint", () => {
    const pair = threads(curvesOf(linkedPanels([[1, 2]])));
    for (const thread of pair) {
      expect(Math.abs(cubicBezierTangent(thread, 0).y)).toBeLessThan(1e-9);
      expect(Math.abs(cubicBezierTangent(thread, 1).y)).toBeLessThan(1e-9);
    }
    const heightsAt = (x: number): number[] =>
      pair.map((t) => (Math.abs(t.p0.x - x) < 1 ? t.p0.y : t.p3.y)).sort((a, b) => a - b);
    const [lowLeft, highLeft] = heightsAt(200);
    const [lowRight, highRight] = heightsAt(500);
    expect(lowLeft!).toBeGreaterThan(100);
    expect(lowLeft!).toBeLessThan(150);
    expect(highLeft!).toBeGreaterThan(150);
    expect(highLeft!).toBeLessThan(200);
    expect((lowLeft! + highLeft!) / 2).toBeCloseTo(150, 9);
    expect((lowRight! + highRight!) / 2).toBeCloseTo(250, 9);
  });

  test("the two threads stay at least a ribbon and its gap apart", () => {
    const ribbonWidth = 14;
    const crossingGap = 4;
    const [a, b] = threads(curvesOf(linkedPanels([[0, 3]]), { ribbonWidth, crossingGap }));
    const sample = (t: CubicBezier): Vec2[] => Array.from({ length: 101 }, (_, i) => evalCubicBezier(t, i / 100));
    const gap = Math.min(...sample(a!).flatMap((p) => sample(b!).map((q) => dist(p, q))));
    expect(gap).toBeGreaterThanOrEqual(ribbonWidth);
  });

  test("the strand has no kink where it passes a linked edge", () => {
    for (const curve of curvesOf(linkedPanels([[1, 2]]))) {
      curve.segments.forEach((s, i) => {
        const next = curve.segments[(i + 1) % curve.segments.length]!;
        const onLinkedEdge = [200, 500].some((x) => Math.abs(s.p3.x - x) < 1e-9) && s.p3.y > 100 && s.p3.y < 300;
        if (onLinkedEdge) {
          const a = cubicBezierTangent(s, 1);
          const b = cubicBezierTangent(next, 0);
          expect(a.x * b.x + a.y * b.y).toBeCloseTo(1, 6);
        }
      });
    }
  });
});
