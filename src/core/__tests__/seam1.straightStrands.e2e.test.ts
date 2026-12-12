import { describe, expect, test } from "bun:test";
import {
  CORNER_STYLES,
  bridgeSegments,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  cross,
  dist,
  exportToBinaryStl,
  exportToFabricationSvg,
  exportToSvg,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  solveKnot,
  sub,
} from "../index.ts";
import type { HalfEdgeMesh, StrandStyle, TriangleMesh, Vec2 } from "../index.ts";
import {
  assertStrictClosedManifold,
  assertValidBinaryStl,
  assertValidFabricationPolygons,
  polygonPairOverlapArea,
} from "./e2eAssertions.ts";

const STRAIGHT = { strandStyle: "straight", ribbonWidth: 8, crossingGap: 3 } as const;

const MESHES: readonly (readonly [string, () => HalfEdgeMesh])[] = [
  ["hexagonal", () => generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 })],
  ["matrix", () => generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 })],
  ["perspective", () => generatePerspectiveMesh({ rows: 4, cols: 5, width: 600, height: 450 })],
  ["polar ring", () => generatePolarRingMesh({ rings: 3, sectors: 12, innerRadius: 80, outerRadius: 260 })],
];

const VARIANTS = [
  ["45 degrees", {}],
  ["steep", { weaveAngleDeg: 65 }],
  ["shallow", { weaveAngleDeg: 30 }],
  ["smoothed", { smoothing: 1 }],
] as const;

function vertex(mesh: TriangleMesh, index: number): { x: number; y: number; z: number } {
  return { x: mesh.positions[index * 3]!, y: mesh.positions[index * 3 + 1]!, z: mesh.positions[index * 3 + 2]! };
}

/** Plan area of a flat-profile shell's top and bottom faces that the sweep folded over. */
function foldedTopArea(mesh: TriangleMesh): number {
  // A flat-profile ring is four vertices: bottom, top, top, bottom.
  const isTop = (index: number): boolean => index % 4 === 1 || index % 4 === 2;
  let folded = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const corners = [...mesh.indices.subarray(t, t + 3)];
    if (corners.every(isTop) || !corners.some(isTop)) {
      const [a, b, c] = corners.map((i) => vertex(mesh, i));
      const area = cross(sub(b!, a!), sub(c!, a!)) / 2;
      folded += Math.max(0, corners.every(isTop) ? -area : area);
    }
  }
  return folded;
}

function heightsNear(mesh: TriangleMesh, p: Vec2, radius: number): number[] {
  return Array.from({ length: mesh.positions.length / 3 }, (_, i) => vertex(mesh, i))
    .filter((v) => dist(v, p) <= radius)
    .map((v) => v.z);
}

describe("Seam 1 E2E — straight strand style", () => {
  for (const [name, makeMesh] of MESHES) {
    test(`${name}: visual SVG draws every run of every strand and bridge`, () => {
      const mesh = makeMesh();
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, STRAIGHT);
      const svg = exportToSvg(geometry);
      expect(svg).not.toMatch(/NaN|Infinity/);
      const paths = [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!.split("C").length - 1);
      const drawn = [
        ...geometry.strands.map((s) => s.segments.length),
        // Each bridge is drawn twice: its halo and its ribbon.
        ...geometry.bridges.map((b) => bridgeSegments(b).length),
        ...geometry.bridges.map((b) => bridgeSegments(b).length),
      ];
      expect(paths).toEqual(drawn);
    });

    for (const [variant, params] of VARIANTS) {
      test(`${name}, ${variant}: fabrication cuts one clean piece per under-pass, without overlap or scraps`, () => {
        const mesh = makeMesh();
        const topology = solveKnot(mesh);
        const geometry = buildKnotGeometry(mesh, topology, { ...STRAIGHT, ...params });
        for (const cornerJoin of ["round", "miter"] as const) {
          const fab = buildKnotFabricationOutlines(geometry, { topology, cornerJoin });
          const pieces = new Map(fab.strands.map((s) => [s.strandId, s.layers[0]!.polygons]));
          for (const { strandId } of geometry.strands) {
            assertValidFabricationPolygons(pieces.get(strandId)!);
            const underPasses = topology.crossings.filter((c) => c.underStrandId === strandId).length;
            expect(pieces.get(strandId)!).toHaveLength(Math.max(1, underPasses));
          }
          const all = [...pieces.values()];
          all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(polygonPairOverlapArea(a, b)).toBeLessThan(1e-2)));
          expect(exportToFabricationSvg(geometry, { topology, cornerJoin })).not.toMatch(/NaN|Infinity/);
        }
      });
    }

    for (const [variant, params] of VARIANTS) {
      test(`${name}, ${variant}: 3D shells are watertight, face up throughout and stay a ribbon apart at crossings`, () => {
        const mesh = makeMesh();
        const topology = solveKnot(mesh);
        const geometry = buildKnotGeometry(mesh, topology, { ...STRAIGHT, ...params });
        const options = { topology, quality: "standard", profile: "flat", thickness: 1, weaveHeight: 5, baseplate: "silhouette" } as const;
        const mesh3d = buildKnotMesh3d(geometry, options);
        assertStrictClosedManifold(mesh3d.baseplate!);
        const shells = new Map(mesh3d.strands.map((s) => [s.strandId, s.shells[0]!]));
        for (const shell of shells.values()) {
          assertStrictClosedManifold(shell);
          expect(foldedTopArea(shell)).toBe(0);
        }
        for (const thick of buildKnotMesh3d(geometry, { ...options, thickness: 6, baseplate: "none" }).strands) {
          expect(foldedTopArea(thick.shells[0]!)).toBe(0);
        }
        for (const { midpoint, overStrandId, underStrandId } of topology.crossings) {
          // A single-strand knot passes here twice, so only strands crossing another can be told apart by id.
          if (overStrandId !== underStrandId) {
            expect(Math.min(...heightsNear(shells.get(overStrandId)!, midpoint, 4))).toBeGreaterThan(2);
            expect(Math.max(...heightsNear(shells.get(underStrandId)!, midpoint, 4))).toBeLessThan(-2);
          }
        }
        assertValidBinaryStl(exportToBinaryStl(mesh3d, { targetWidthMm: 100 }), 100);
      });
    }
  }

  for (const cornerStyle of CORNER_STYLES) {
    test(`${cornerStyle} corners next to straight runs stay valid in fabrication and 3D`, () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 });
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { ...STRAIGHT, cornerStyle });
      for (const strand of buildKnotFabricationOutlines(geometry, { topology }).strands) {
        assertValidFabricationPolygons(strand.layers[0]!.polygons);
      }
      const sweep = (strandStyle: StrandStyle): TriangleMesh[] => {
        const styled = buildKnotGeometry(mesh, topology, { ...STRAIGHT, cornerStyle, strandStyle });
        const { strands } = buildKnotMesh3d(styled, { topology, profile: "flat", quality: "draft" });
        return strands.map((s) => s.shells[0]!);
      };
      const curved = sweep("curved");
      sweep("straight").forEach((shell, i) => {
        assertStrictClosedManifold(shell);
        // The sweep folds slightly at a pinched cusp in either strand style.
        expect(foldedTopArea(shell)).toBeLessThanOrEqual(foldedTopArea(curved[i]!));
      });
    });
  }
});
