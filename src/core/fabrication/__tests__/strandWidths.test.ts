import { describe, expect, test } from "bun:test";
import {
  buildKnotFabricationOutlines,
  buildKnotSilhouettePolygons,
  flattenStrandCurve,
  maxWidthScale,
  signedArea,
} from "../../index.ts";
import type { FabricationPolygon, KnotFabricationResult, RibbonStyle } from "../../index.ts";
import { BODY_SCALES, LEG_SCALES, bodyOverLegKnot } from "../../__tests__/referenceKnots.ts";
import type { BodyOverLeg } from "../../__tests__/referenceKnots.ts";

const WIDTH = 14;
const GAP = 3;
const area = (polygons: readonly FabricationPolygon[]): number =>
  polygons.reduce((sum, p) => sum + [p.outer, ...p.holes].reduce((s, ring) => s + signedArea([...ring]), 0), 0);

/** Length of the line from `(x, y)` along `(dx, dy)`, up to `reach`, that lies in `strandId`'s polygons. */
function coveredLength(result: KnotFabricationResult, strandId: string, x: number, y: number, dx: number, dy: number, reach: number): number {
  const rings = result.strands
    .filter((s) => s.strandId === strandId)
    .flatMap((s) => s.layers.flatMap((l) => l.polygons.flatMap((p) => [p.outer, ...p.holes])));
  const hits: number[] = [];
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [sa, sb] = [(a.x - x) * dy - (a.y - y) * dx, (b.x - x) * dy - (b.y - y) * dx];
      if (sa > 0 !== sb > 0) {
        const t = sa / (sa - sb);
        hits.push((a.x + (b.x - a.x) * t - x) * dx + (a.y + (b.y - a.y) * t - y) * dy);
      }
    });
  }
  hits.sort((a, b) => a - b);
  let covered = 0;
  for (let i = 0; i + 1 < hits.length; i += 2) {
    covered += Math.max(0, Math.min(reach, hits[i + 1]!) - Math.max(-reach, hits[i]!));
  }
  return covered;
}

function build({ geometry, topology }: BodyOverLeg, ribbonStyle: RibbonStyle): KnotFabricationResult {
  return buildKnotFabricationOutlines(geometry, { topology, ribbonStroke: { ribbonStyle, doubleGapRatio: 0.4 } });
}

describe("fabrication outlines of strands that change width", () => {
  for (const strandStyle of ["curved", "straight"] as const) {
    test(`${strandStyle}: the body has its full width over the leg, which is cut with the gap on both sides`, () => {
      const knot = bodyOverLegKnot({ strandStyle });
      const result = build(knot, "solid");
      const { midpoint, overStrandId, underStrandId } = knot.crossing;
      const diagonals = ([[1, 1], [1, -1]] as const).map(([a, b]) => [a * Math.SQRT1_2, b * Math.SQRT1_2] as const);
      const across = diagonals.map(([dx, dy]) => coveredLength(result, overStrandId, midpoint.x, midpoint.y, dx, dy, 30));
      const bodyWidth = BODY_SCALES[0] * WIDTH;
      expect(Math.min(...across)).toBeCloseTo(bodyWidth, 1);
      expect(Math.max(...across)).toBeGreaterThan(bodyWidth + 10);
      const legAlong = diagonals.map(([dx, dy]) =>
        coveredLength(result, underStrandId, midpoint.x, midpoint.y, dx, dy, bodyWidth / 2 + GAP + 5),
      );
      expect(Math.max(...legAlong)).toBeCloseTo(10, 1);
    });
  }

  test("a tapering ribbon covers its width times its length", () => {
    const { geometry } = bodyOverLegKnot();
    for (const strand of geometry.strands) {
      const points = flattenStrandCurve(strand, 0.01);
      const expected = points.reduce((sum, p, i) => {
        const q = points[(i + 1) % points.length]!;
        return sum + (Math.hypot(q.x - p.x, q.y - p.y) * WIDTH * ((p.widthScale ?? 1) + (q.widthScale ?? 1))) / 2;
      }, 0);
      const silhouette = area(buildKnotSilhouettePolygons({ ...geometry, strands: [strand], bridges: [] }, 0));
      expect(silhouette).toBeLessThanOrEqual(expected * 1.001);
      expect(silhouette).toBeGreaterThan(expected * 0.9);
    }
  });

  test("a margin grows the silhouette of a tapering knot evenly", () => {
    const { geometry } = bodyOverLegKnot();
    const bare = buildKnotSilhouettePolygons(geometry, 0);
    const grown = buildKnotSilhouettePolygons(geometry, 2);
    const perimeter = bare
      .flatMap((p) => [p.outer, ...p.holes])
      .reduce((sum, ring) => sum + ring.reduce((s, a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        return s + Math.hypot(b.x - a.x, b.y - a.y);
      }, 0), 0);
    expect(area(grown)).toBeGreaterThan(area(bare) + 1.6 * perimeter);
    expect(area(grown)).toBeLessThan(area(bare) + 2.2 * perimeter);
  });

  for (const ribbonStyle of ["outlined", "double", "interlaced"] as const) {
    test(`${ribbonStyle}: every strand keeps clean polygons`, () => {
      const knot = bodyOverLegKnot();
      const result = build(knot, ribbonStyle);
      expect(result.strands).toHaveLength(knot.geometry.strands.length);
      for (const { layers } of result.strands) {
        expect(area(layers.flatMap((l) => l.polygons))).toBeGreaterThan(0);
        for (const { polygons } of layers) {
          for (const { outer } of polygons) expect(signedArea([...outer])).toBeGreaterThan(1);
        }
      }
    });
  }

  test("the fixture really spans a fourfold width", () => {
    expect(BODY_SCALES[0] / LEG_SCALES[0]).toBeCloseTo(4, 9);
    expect(maxWidthScale(bodyOverLegKnot().geometry)).toBeCloseTo(BODY_SCALES[0], 9);
  });
});
