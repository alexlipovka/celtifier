import { describe, expect, test } from "bun:test";
import {
  CORNER_STYLES,
  CROSSING_ANGLE_MODES,
  bridgeSegments,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  cross,
  cubicBezierTangent,
  dist,
  dot,
  exportToBinaryStl,
  exportToFabricationSvg,
  exportToSvg,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  lerp,
  scale,
  meshToProjectData,
  projectDataToMesh,
  solveKnot,
  sub,
} from "../index.ts";
import type { CubicBezier, HalfEdgeMesh, RibbonParams, StrandStyle, TriangleMesh, Vec2 } from "../index.ts";
import {
  assertStrictClosedManifold,
  assertValidBinaryStl,
  assertValidFabricationPolygons,
  polygonPairOverlapArea,
} from "./e2eAssertions.ts";

const STRAIGHT = { strandStyle: "straight", crossingAngleMode: "manual", ribbonWidth: 8, crossingGap: 3 } as const;

/** A matrix mesh with every vertex pushed off its grid position by up to 18 units each way. */
function irregularMesh(): HalfEdgeMesh {
  const project = meshToProjectData(generateMatrixMesh({ rows: 4, cols: 5, width: 500, height: 400 }));
  const vertices = project.vertices.map((v, i) => ({ ...v, x: v.x + 18 * Math.sin(i * 12.9), y: v.y + 18 * Math.sin(i * 78.2) }));
  return projectDataToMesh({ ...project, vertices });
}

const MESHES: readonly (readonly [string, () => HalfEdgeMesh])[] = [
  ["hexagonal", () => generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 })],
  ["matrix", () => generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 })],
  ["perspective", () => generatePerspectiveMesh({ rows: 4, cols: 5, width: 600, height: 450 })],
  ["stretched matrix", () => generateMatrixMesh({ rows: 4, cols: 4, width: 600, height: 300 })],
  ["polar ring", () => generatePolarRingMesh({ rings: 3, sectors: 12, innerRadius: 80, outerRadius: 260 })],
  ["irregular", irregularMesh],
];

const VARIANTS = [
  ["45 degrees", {}],
  ["steep", { weaveAngleDeg: 65 }],
  ["shallow", { weaveAngleDeg: 30 }],
  ["smoothed", { smoothing: 1 }],
  ["automatic", { crossingAngleMode: "auto" }],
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

/** Heights of a flat-profile shell within `radius` of `p`, for the pass there that runs along `along` rather than `other`. */
function passHeights(mesh: TriangleMesh, p: Vec2, radius: number, along: Vec2, other: Vec2): number[] {
  const rings = Array.from({ length: mesh.positions.length / 12 }, (_, r) => [0, 1, 2, 3].map((k) => vertex(mesh, r * 4 + k)));
  return rings
    .filter(([, left, right]) => {
      const across = sub(right!, left!);
      return dist(lerp(left!, right!, 0.5), p) <= radius && Math.abs(dot(across, along)) < Math.abs(dot(across, other));
    })
    .flatMap((ring) => ring.map((v) => v.z));
}

function pathCoordinates(path: readonly CubicBezier[]): number[] {
  return [path[0]!.p0, ...path.flatMap(({ p1, p2, p3 }) => [p1, p2, p3])].flatMap(({ x, y }) => [x, y]);
}

function parsePath(d: string): { commands: string; coordinates: number[] } {
  const tokens = d.split(" ");
  return {
    commands: tokens.filter((t) => /^[A-Z]$/.test(t)).join(""),
    coordinates: tokens.filter((t) => !/^[A-Z]$/.test(t)).map(Number),
  };
}

function expectOnePiecePerUnderPass(mesh: HalfEdgeMesh, params: Partial<RibbonParams>): void {
  const topology = solveKnot(mesh);
  const geometry = buildKnotGeometry(mesh, topology, params);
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
}

describe("Seam 1 E2E — straight strand style", () => {
  for (const [name, makeMesh] of MESHES) {
    test(`${name}: visual SVG draws every run of every strand and bridge`, () => {
      const mesh = makeMesh();
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, STRAIGHT);
      const bridgePaths = geometry.bridges.map(bridgeSegments);
      // Each bridge is drawn twice: its halo and its ribbon.
      const expected = [...geometry.strands.map((s) => s.segments), ...bridgePaths, ...bridgePaths].map(pathCoordinates);
      const drawn = [...exportToSvg(geometry).matchAll(/ d="([^"]+)"/g)].map((m) => parsePath(m[1]!));
      expect(drawn.map((d) => d.commands)).toEqual(
        expected.map((c, i) => `M${"C".repeat((c.length - 2) / 6)}${i < geometry.strands.length ? "Z" : ""}`),
      );
      drawn.forEach(({ coordinates }, i) => {
        expect(coordinates).toHaveLength(expected[i]!.length);
        expect(Math.max(...coordinates.map((c, k) => Math.abs(c - expected[i]![k]!)))).toBeLessThan(1e-3);
      });
    });

    for (const [variant, params] of VARIANTS) {
      test(`${name}, ${variant}: fabrication cuts one clean piece per under-pass, without overlap or scraps`, () => {
        expectOnePiecePerUnderPass(makeMesh(), { ...STRAIGHT, ...params });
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
        const tangentAfter = (strandId: string, stepIndex: number): Vec2 => {
          const { segments, stepEndSegmentIndices } = geometry.strands.find((s) => s.strandId === strandId)!;
          return cubicBezierTangent(segments[stepEndSegmentIndices![stepIndex]!]!, 1);
        };
        for (const { midpoint, overStrandId, overStepIndex, underStrandId, underStepIndex } of topology.crossings) {
          const over = tangentAfter(overStrandId, overStepIndex);
          const under = tangentAfter(underStrandId, underStepIndex);
          expect(Math.min(...passHeights(shells.get(overStrandId)!, midpoint, 4, over, under))).toBeWithin(2, 10);
          expect(Math.max(...passHeights(shells.get(underStrandId)!, midpoint, 4, under, over))).toBeWithin(-10, -2);
        }
        assertValidBinaryStl(exportToBinaryStl(mesh3d, { targetWidthMm: 100 }), 100);
      });
    }
  }

  for (const [name, mesh, crowded] of [
    ["hexagons of radius 30 at 65 degrees", generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 }), { weaveAngleDeg: 65 }],
    ["hexagons of radius 30 at 70 degrees", generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 }), { weaveAngleDeg: 70 }],
    ["hexagons of radius 40 at 70 degrees", generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 }), { weaveAngleDeg: 70 }],
    ["smoothed hexagons of radius 30", generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 }), { smoothing: 1 }],
    ["a 7-sector polar ring at 60 degrees", generatePolarRingMesh({ rings: 3, sectors: 7 }), { weaveAngleDeg: 60 }],
  ] as const) {
    test(`${name}: ribbons that run close beside each other are still cut apart`, () => {
      expectOnePiecePerUnderPass(mesh, { ...STRAIGHT, ribbonWidth: 10, crossingGap: 2, ...crowded });
    });
  }

  // Crossings on hexagons of radius r sit r * sqrt(3) / 2 apart in triangles that ribbons wider than r / 2 would fill.
  for (const [name, mesh, ribbon] of [
    ["hexagons of radius 30", generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 }), { ribbonWidth: 14, crossingGap: 1 }],
    ["hexagons of radius 40", generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 }), { ribbonWidth: 19, crossingGap: 2 }],
    ["hexagons of radius 60", generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 }), { ribbonWidth: 24, crossingGap: 2 }],
    ["a 7-sector polar ring", generatePolarRingMesh({ rings: 3, sectors: 7 }), { ribbonWidth: 10, crossingGap: 0.5 }],
  ] as const) {
    test(`${name}, automatic: wide ribbons that do not touch stay separate pieces`, () => {
      expectOnePiecePerUnderPass(mesh, { strandStyle: "straight", crossingAngleMode: "auto", ...ribbon });
    });
  }

  for (const sectors of [7, 12]) {
    test(`${sectors}-sector polar ring, automatic: 3D ribbons keep a full outer corner where they turn along a wall`, () => {
      const mesh = generatePolarRingMesh({ rings: 3, sectors });
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { strandStyle: "straight", crossingAngleMode: "auto", ribbonWidth: 10 });
      const shells = new Map(
        buildKnotMesh3d(geometry, { topology, profile: "flat", quality: "standard" }).strands.map((s) => [s.strandId, s.shells[0]!]),
      );
      topology.strands.forEach(({ id, steps }, s) => {
        const { segments, stepEndSegmentIndices: ends } = geometry.strands[s]!;
        const shell = shells.get(id)!;
        const vertices = Array.from({ length: shell.positions.length / 3 }, (_, v) => vertex(shell, v));
        steps.forEach((step, i) => {
          if (step.transition !== "wall") return;
          const intoWall = segments[ends![i]! - 1]!;
          const bend = intoWall.p3;
          const before = cubicBezierTangent(intoWall, 1);
          const after = cubicBezierTangent(segments[ends![i]!]!, 0);
          const halfTurn = Math.acos(dot(before, after)) / 2;
          const outward = scale(sub(before, after), 1 / (2 * Math.sin(halfTurn)));
          const reach = Math.max(...vertices.filter((v) => dist(v, bend) < 8).map((v) => dot(sub(v, bend), outward)));
          expect(reach).toBeGreaterThan(5 / Math.cos(halfTurn) - 0.01);
        });
      });
    });
  }

  for (const cornerStyle of CORNER_STYLES) for (const crossingAngleMode of CROSSING_ANGLE_MODES) {
    test(`${cornerStyle} corners, ${crossingAngleMode} angles: shapes next to straight runs stay valid in fabrication and 3D`, () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 });
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { ...STRAIGHT, crossingAngleMode, cornerStyle });
      for (const strand of buildKnotFabricationOutlines(geometry, { topology }).strands) {
        assertValidFabricationPolygons(strand.layers[0]!.polygons);
      }
      const sweep = (strandStyle: StrandStyle): TriangleMesh[] => {
        const styled = buildKnotGeometry(mesh, topology, { ...STRAIGHT, crossingAngleMode, cornerStyle, strandStyle });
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
