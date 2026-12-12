import { describe, expect, test } from "bun:test";
import {
  EXTRUSION_PROFILES,
  HalfEdgeMesh,
  analyzeKnotInvariants,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  exportToBinaryStl,
  exportToFabricationSvg,
  exportToSvg,
  findLinkOverlaps,
  fitRibbonWidth,
  solveKnot,
} from "../index.ts";
import type { RibbonStyle } from "../index.ts";
import {
  assertStrictClosedManifold,
  assertValidBinaryStl,
  assertValidFabricationPolygons,
  polygonPairOverlapArea,
} from "./e2eAssertions.ts";

const RIBBON = { ribbonWidth: 12, crossingGap: 3 };
const RIBBON_STYLES: RibbonStyle[] = ["solid", "outlined", "double", "interlaced"];

/** Kaplan & Cohen Fig. 11a without the animal: two panels of 3 x `rows` cells of 50 units, 350 apart. */
function twoPanels(rows: number, links: readonly (readonly [number, number])[]): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const facing = [0, 500].map((x0, panel) => {
    const ids = [0, 1, 2, 3].map((c) =>
      Array.from({ length: rows + 1 }, (_, r) => mesh.addVertex({ x: x0 + c * 50, y: r * 50 }).id),
    );
    for (let c = 0; c < 3; c++) {
      for (let r = 0; r < rows; r++) {
        mesh.addFace([ids[c]![r]!, ids[c + 1]![r]!, ids[c + 1]![r + 1]!, ids[c]![r + 1]!]);
      }
    }
    const side = ids[panel === 0 ? 3 : 0]!;
    return side.slice(1).map((id, r) => mesh.findEdgeBetween(side[r]!, id)!.id);
  });
  for (const [a, b] of links) {
    mesh.linkEdges(facing[0]![a]!, facing[1]![b]!);
  }
  return mesh;
}

describe("two linked panels", () => {
  const mesh = twoPanels(5, [[2, 2], [4, 3]]);
  const topology = solveKnot(mesh);
  const geometry = buildKnotGeometry(mesh, topology, RIBBON);

  test("are one closed, alternating weave with fewer strands than the panels apart", () => {
    expect(topology.openStrandCount).toBe(0);
    expect(analyzeKnotInvariants(mesh, topology).isAlternating).toBe(true);
    expect(topology.strands.length).toBeLessThan(solveKnot(twoPanels(5, [])).strands.length);
    expect(findLinkOverlaps(mesh, RIBBON)).toEqual([]);
  });

  test("Fit Width finds a width at which the links still clear everything", () => {
    const { ribbonWidth } = fitRibbonWidth(mesh, topology, RIBBON);
    expect(ribbonWidth).toBeGreaterThan(RIBBON.ribbonWidth);
    expect(findLinkOverlaps(mesh, { ...RIBBON, ribbonWidth: ribbonWidth! })).toEqual([]);
  });

  test.each(RIBBON_STYLES)("export as styled SVG: %s", (ribbonStyle) => {
    const svg = exportToSvg(geometry, { ribbonStroke: { ribbonStyle } });
    expect(svg).toContain("<path");
    expect(svg).not.toMatch(/NaN|Infinity/);
  });

  test.each(RIBBON_STYLES)("cut into clean pieces that do not overlap: %s", (ribbonStyle) => {
    const result = buildKnotFabricationOutlines(geometry, { ribbonStroke: { ribbonStyle }, topology });
    const pieces = result.strands.map(({ layers }) => layers.flatMap((layer) => layer.polygons));
    pieces.forEach((a, i) => {
      assertValidFabricationPolygons(a);
      for (const b of pieces.slice(i + 1)) {
        expect(polygonPairOverlapArea(a, b)).toBeLessThan(0.5);
      }
    });
    expect(exportToFabricationSvg(geometry, { ribbonStroke: { ribbonStyle }, topology })).not.toMatch(/NaN|Infinity/);
  });

  test.each(["solid", "double", "interlaced"] as const)("sweep into watertight solids: %s", (ribbonStyle) => {
    for (const profile of EXTRUSION_PROFILES) {
      const solid = buildKnotMesh3d(geometry, {
        profile,
        thickness: 6,
        weaveHeight: 5,
        quality: "draft",
        ribbonStroke: { ribbonStyle },
        topology,
      });
      expect(solid.strands).toHaveLength(topology.strands.length);
      for (const { shells } of solid.strands) {
        expect(shells.length).toBeGreaterThan(0);
        shells.forEach(assertStrictClosedManifold);
      }
    }
  });
});

test("two linked loops without a crossing fabricate as one ring", () => {
  const mesh = twoPanels(1, [[0, 0]]);
  for (const e of mesh.getEdges()) {
    mesh.setEdgeState(e.id, "straight");
  }
  const topology = solveKnot(mesh);
  expect(topology.strands).toHaveLength(1);
  const { strands } = buildKnotFabricationOutlines(buildKnotGeometry(mesh, topology, RIBBON), { topology });
  expect(strands).toHaveLength(1);
  const polygons = strands[0]!.layers.flatMap((layer) => layer.polygons);
  expect(polygons).toHaveLength(1);
  expect(polygons[0]!.holes).toHaveLength(1);
});
