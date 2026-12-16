import { describe, expect, test } from "bun:test";
import {
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  buildKnotSilhouettePolygons,
  dist,
  exportToSvg,
  getStrandPasses,
  lerp,
  pointInPolygon,
  pointToSegmentDistance,
  segmentSegmentIntersection,
  setPassWidthScale,
  solveKnot,
} from "../index.ts";
import type { FabricationPolygon, KnotGeometry, RibbonStyle, Vec2 } from "../index.ts";
import { assertStrictClosedManifold, assertValidFabricationPolygons } from "./e2eAssertions.ts";
import { trefoilFanMesh } from "./referenceKnots.ts";

const REACH = 0.8;
const { mesh, lobeVertices } = trefoilFanMesh();
const topology = solveKnot(mesh);
const lobes = lobeVertices.map((id) => mesh.getVertex(id)!);
const RIBBON = { ribbonWidth: 14, crossingGap: 3 };
const round = buildKnotGeometry(mesh, topology, { ...RIBBON, vertexCornerStyle: "round" });
const eared = buildKnotGeometry(mesh, topology, { ...RIBBON, vertexCornerStyle: "catsEar", earReach: REACH });

function nearest(points: readonly Vec2[], to: Vec2): Vec2 {
  return points.reduce((best, p) => (dist(p, to) < dist(best, to) ? p : best));
}

function nearestRing(polygons: readonly FabricationPolygon[], to: Vec2): readonly Vec2[] {
  const rings = polygons.map(({ outer }) => outer);
  return rings.reduce((best, ring) => (dist(nearest(ring, to), to) < dist(nearest(best, to), to) ? ring : best));
}

/** Where K&C put each tip: the given part of the way from the middle of the round outline to the junction. */
function tipFor(lobe: Vec2, reach: number): Vec2 {
  const distance = Math.hypot(lobe.x, lobe.y);
  const outline = fabricate(round, "solid").flatMap((p) => p.outer);
  const middle = nearest(outline, lobe);
  const from = Math.hypot(middle.x, middle.y);
  const scale = (from + reach * (distance - from)) / distance;
  return { x: lobe.x * scale, y: lobe.y * scale };
}

function turnDeg(ring: readonly Vec2[], at: Vec2): number {
  const i = ring.indexOf(at);
  const [a, b] = [ring.at(i - 1)!, ring[(i + 1) % ring.length]!];
  const angle = Math.atan2(at.y - a.y, at.x - a.x) - Math.atan2(b.y - at.y, b.x - at.x);
  return Math.abs((Math.atan2(Math.sin(angle), Math.cos(angle)) * 180) / Math.PI);
}

function distanceToRings(p: Vec2, rings: readonly (readonly Vec2[])[]): number {
  return Math.min(...rings.flatMap((ring) => ring.map((a, i) => pointToSegmentDistance(p, a, ring[(i + 1) % ring.length]!))));
}

/** Where the line from `lobe` to the middle of the knot meets `rings`, from the lobe inward. */
function alongAxis(rings: readonly (readonly Vec2[])[], lobe: Vec2): Vec2[] {
  return rings
    .flatMap((ring) => ring.map((a, i) => segmentSegmentIntersection(lobe, { x: 0, y: 0 }, a, ring[(i + 1) % ring.length]!)))
    .filter((p) => p !== null)
    .sort((a, b) => dist(a, lobe) - dist(b, lobe))
    .filter((p, i, all) => i === 0 || dist(p, all[i - 1]!) > 0.01);
}

function fabricate(geometry: KnotGeometry, ribbonStyle: RibbonStyle, role?: string): FabricationPolygon[] {
  const { strands } = buildKnotFabricationOutlines(geometry, { topology, chordTolerance: 0.01, ribbonStroke: { ribbonStyle, outlineWidth: 2 } });
  return strands.flatMap(({ layers }) => layers.filter((l) => role === undefined || l.role === role).flatMap((l) => [...l.polygons]));
}

const holds = ({ outer, holes }: FabricationPolygon, p: Vec2): boolean =>
  pointInPolygon(p, outer) && !holes.some((hole) => pointInPolygon(p, hole));

/** Whether any of `polygons` holds a point. For many points: a polygon whose box misses the point is not looked at. */
function coverage(polygons: readonly FabricationPolygon[]): (p: Vec2) => boolean {
  const boxed = polygons.map((polygon) => {
    const xs = polygon.outer.map(({ x }) => x);
    const ys = polygon.outer.map(({ y }) => y);
    return { polygon, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });
  return (p) =>
    boxed.some(
      ({ polygon, minX, maxX, minY, maxY }) =>
        p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY && holds(polygon, p),
    );
}

describe("trefoil with cat's ears (Kaplan & Cohen Fig. 4b)", () => {
  test("has a sharp outer tip at each lobe, while the rest of the ribbon is that of round corners", () => {
    expect(topology.strands).toHaveLength(1);
    expect(eared.strands.map((s) => s.segments.map(({ p0, p1, p2, p3 }) => [p0, p1, p2, p3]))).toEqual(
      round.strands.map((s) => s.segments.map(({ p0, p1, p2, p3 }) => [p0, p1, p2, p3])),
    );
    expect(eared.bridges).toEqual(round.bridges);

    const plain = fabricate(round, "solid");
    const sharp = fabricate(eared, "solid");
    assertValidFabricationPolygons(sharp);
    for (const lobe of lobes) {
      const ring = nearestRing(sharp, lobe);
      const tip = nearest(ring, lobe);
      expect(dist(tip, tipFor(lobe, REACH))).toBeLessThan(0.05);
      expect(turnDeg(ring, tip)).toBeGreaterThan(90);
    }

    // Nothing is taken away, and all that is added lies between a lobe's round outline and its vertex.
    const [inPlain, inSharp] = [coverage(plain), coverage(sharp)];
    for (let x = -80; x <= 152; x += 1.5) {
      for (let y = -135; y <= 135; y += 1.5) {
        const p = { x: x + 0.013, y: y + 0.017 };
        const [before, after] = [inPlain(p), inSharp(p)];
        if (before) expect(after).toBe(true);
        else if (after) {
          const lobe = lobes.reduce((best, l) => (dist(l, p) < dist(best, p) ? l : best));
          const outward = (p.x * lobe.x + p.y * lobe.y) / Math.hypot(lobe.x, lobe.y);
          expect(outward).toBeGreaterThan(80);
        }
      }
    }
  });

  test.each([
    ["outlined", "outline", 2],
    // Rails take up the share of the width that the default slit ratio of 0.4 leaves.
    ["double", "rails", (14 * 0.6) / 2],
    ["interlaced", "rails", (14 * 0.6) / 2],
  ] as const)("keeps the edge of %s ribbons equally thick round the tip", (ribbonStyle, role, thickness) => {
    const outerRings = fabricate(eared, "solid").map((p) => p.outer);
    const rings = fabricate(eared, ribbonStyle, role).flatMap((p) => [p.outer, ...p.holes]);
    for (const lobe of lobes) {
      const [tip, innerTip] = alongAxis(rings, lobe);
      expect(dist(tip!, tipFor(lobe, REACH))).toBeLessThan(0.05);
      expect(distanceToRings(innerTip!, outerRings)).toBeCloseTo(thickness, 1);
    }
  });

  test("starts from the local width where the strand is wider at the lobe", () => {
    const { mesh: wide, lobeVertices: wideLobes } = trefoilFanMesh();
    const strand = solveKnot(wide).strands[0]!;
    for (const pass of getStrandPasses(wide, strand)) setPassWidthScale(wide, pass, 1.5);
    const tipsOf = (style: "round" | "catsEar"): Vec2[] => {
      const geometry = buildKnotGeometry(wide, solveKnot(wide), { ...RIBBON, vertexCornerStyle: style, earReach: REACH });
      const points = fabricate(geometry, "solid").flatMap((p) => p.outer);
      return wideLobes.map((id) => nearest(points, wide.getVertex(id)!));
    };
    const [middles, tips] = [tipsOf("round"), tipsOf("catsEar")];
    wideLobes.forEach((id, i) => {
      expect(dist(tips[i]!, lerp(middles[i]!, wide.getVertex(id)!, REACH))).toBeLessThan(0.05);
    });
  });

  test.each(["solid", "outlined", "double", "interlaced"] as const)("is drawn in SVG with %s ribbons", (ribbonStyle) => {
    const svg = exportToSvg(eared, { ribbonStroke: { ribbonStyle }, padding: 0 });
    const [minX, minY, width, height] = svg.match(/viewBox="([^"]+)"/)![1]!.split(" ").map(Number) as [number, number, number, number];
    const strandPaths = svg.slice(svg.indexOf('class="strands"'), svg.indexOf('class="bridges"'));
    const points = [...strandPaths.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    for (const lobe of lobes) {
      const tip = tipFor(lobe, REACH);
      expect(tip.x).toBeLessThan(minX + width + 0.05);
      expect(tip.y).toBeGreaterThan(minY - 0.05);
      expect(tip.y).toBeLessThan(minY + height + 0.05);
      if (ribbonStyle !== "interlaced") expect(dist(nearest(points, tip), tip)).toBeLessThan(0.1);
    }
  });

  test.each([
    ["solid", "flat"],
    ["solid", "dome"],
    ["double", "flat"],
    ["double", "tube"],
    ["interlaced", "flat"],
  ] as const)("is sharp in the 3D model with %s ribbons and a %s profile", (ribbonStyle, profile) => {
    const build = (geometry: KnotGeometry) =>
      buildKnotMesh3d(geometry, { topology, profile, quality: "fine", ribbonStroke: { ribbonStyle } });
    const model = build(eared);
    const shells = model.strands.flatMap((s) => s.shells);
    shells.forEach(assertStrictClosedManifold);
    const points = shells.flatMap(({ positions }) =>
      Array.from({ length: positions.length / 3 }, (_, i) => ({ x: positions[3 * i]!, y: positions[3 * i + 1]! })),
    );
    for (const lobe of lobes) {
      expect(dist(nearest(points, lobe), tipFor(lobe, REACH))).toBeLessThan(0.3);
    }
  });

  test("reaches into the silhouette under a 3D model", () => {
    for (const lobe of lobes) {
      const inside = tipFor(lobe, REACH - 0.1);
      expect(buildKnotSilhouettePolygons(round).some((p) => holds(p, inside))).toBe(false);
      expect(buildKnotSilhouettePolygons(eared).some((p) => holds(p, inside))).toBe(true);
    }
  });
});
