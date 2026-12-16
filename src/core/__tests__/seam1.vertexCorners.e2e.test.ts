import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  HalfEdgeMesh,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  exportToBinaryStl,
  exportToFabricationSvg,
  exportToSvg,
  generateMatrixMesh,
  deserializeProject,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
  subdivideCatmullClark,
} from "../index.ts";
import type { CornerJoin, KnotGeometry, KnotTopology, ProjectData, RibbonParams } from "../index.ts";
import {
  assertStrictClosedManifold,
  assertValidBinaryStl,
  assertValidFabricationPolygons,
  polygonPairOverlapArea,
} from "./e2eAssertions.ts";
import { armMiddleEdges, shieldMesh } from "./referenceKnots.ts";

function totalSegments(geometry: KnotGeometry): number {
  return geometry.strands.reduce((acc, s) => acc + s.segments.length, 0);
}

function totalSteps(topology: KnotTopology): number {
  return topology.strands.reduce((acc, s) => acc + s.steps.length, 0);
}

interface ReferenceKnot {
  readonly name: string;
  readonly build: () => HalfEdgeMesh;
  readonly ribbon: Partial<RibbonParams>;
  readonly cornerJoin: CornerJoin;
  /** Extra curve segments from split vertex corners. */
  readonly splitCorners: number;
}

const REFERENCE_KNOTS: readonly ReferenceKnot[] = [
  {
    name: "Celtic Love Knot",
    build: () => generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 }),
    ribbon: { cornerStyle: "sharp", vertexCornerStyle: "round" },
    cornerJoin: "miter",
    splitCorners: 0,
  },
  {
    name: "Solomon's Cross",
    build: () => generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }),
    ribbon: { cornerStyle: "round", vertexCornerStyle: "round" },
    cornerJoin: "round",
    splitCorners: 0,
  },
  {
    name: "Sailor's Celtic Knot",
    build: () => generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200 }),
    ribbon: { cornerStyle: "round", vertexCornerStyle: "sharp" },
    cornerJoin: "round",
    splitCorners: 4,
  },
  {
    name: "Celtic Shield Knot",
    build: () => {
      const mesh = shieldMesh();
      for (const id of armMiddleEdges(mesh)) {
        mesh.setEdgeCornerStyle(id, "arc");
      }
      return mesh;
    },
    ribbon: { vertexCornerStyle: "sharp" },
    cornerJoin: "miter",
    splitCorners: 8,
  },
];

describe("Seam 1 E2E — vertex corner styling on the reference knots", () => {
  for (const knot of REFERENCE_KNOTS) {
    test(`${knot.name}: decorative SVG, zero-overlap fabrication, manifold 3D and STL`, () => {
      const mesh = knot.build();
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { ...DEFAULT_RIBBON_PARAMS, ...knot.ribbon });
      expect(totalSegments(geometry)).toBe(totalSteps(topology) + knot.splitCorners);

      const ribbonStroke = { ...DEFAULT_RIBBON_STROKE_STYLE, cornerJoin: knot.cornerJoin };
      const svg = exportToSvg(geometry, { ribbonStroke });
      const joins = svg.match(/stroke-linejoin="[a-z]+"/g) ?? [];
      expect(joins.length).toBeGreaterThan(0);
      expect(new Set(joins)).toEqual(new Set([`stroke-linejoin="${knot.cornerJoin}"`]));
      expect(svg.includes('stroke-miterlimit="3.864"')).toBe(knot.cornerJoin === "miter");

      const fab = buildKnotFabricationOutlines(geometry, { cornerJoin: knot.cornerJoin, ribbonStroke, topology });
      for (const strandFab of fab.strands) {
        for (const layer of strandFab.layers) {
          assertValidFabricationPolygons(layer.polygons);
        }
      }
      for (let i = 0; i < fab.strands.length; i++) {
        for (let j = i + 1; j < fab.strands.length; j++) {
          expect(
            polygonPairOverlapArea(fab.strands[i]!.layers[0]!.polygons, fab.strands[j]!.layers[0]!.polygons),
          ).toBeLessThan(1e-2);
        }
      }
      const fabSvg = exportToFabricationSvg(geometry, {
        appearance: "filled",
        cornerJoin: knot.cornerJoin,
        ribbonStroke,
        unit: "mm",
        targetWidth: 100,
        topology,
      });
      expect(fabSvg).toContain('class="contour-solid"');

      const mesh3d = buildKnotMesh3d(geometry, {
        profile: "dome",
        thickness: 5,
        weaveHeight: 4,
        baseplate: "silhouette",
        quality: "draft",
        ribbonStroke,
        topology,
      });
      assertStrictClosedManifold(mesh3d.baseplate!);
      for (const strand3d of mesh3d.strands) {
        for (const shell of strand3d.shells) {
          assertStrictClosedManifold(shell);
        }
      }
      assertValidBinaryStl(exportToBinaryStl(mesh3d, { targetWidthMm: 100 }), 100);
    });
  }
});

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => v.x === x && v.y === y)!.id;
}

/** Decorative SVG and binary STL of a project, rebuilt from its data alone. */
function renderProject(project: ProjectData): { svg: string; stl: Uint8Array; segments: number; steps: number } {
  const mesh = projectDataToMesh(project);
  const topology = solveKnot(mesh);
  const geometry = buildKnotGeometry(mesh, topology, project.ribbon);
  const svg = exportToSvg(geometry, { ribbonStroke: project.ribbonStroke, style: project.style });
  const mesh3d = buildKnotMesh3d(geometry, {
    profile: "beveled",
    quality: "draft",
    ribbonStroke: project.ribbonStroke,
    topology,
  });
  for (const strand3d of mesh3d.strands) {
    for (const shell of strand3d.shells) {
      assertStrictClosedManifold(shell);
    }
  }
  const stl = exportToBinaryStl(mesh3d, { targetWidthMm: 80 });
  return { svg, stl, segments: totalSegments(geometry), steps: totalSteps(topology) };
}

describe("Seam 1 E2E — per-vertex overrides through the mesh lifecycle", () => {
  test("Shield Knot overrides survive a schema v2 round-trip and are pruned when a face fills their corner", () => {
    const mesh = shieldMesh();
    for (const id of armMiddleEdges(mesh)) {
      mesh.setEdgeCornerStyle(id, "arc");
    }
    mesh.setVertexCornerStyle(vertexAt(mesh, 100, 0), "pinched");
    mesh.setVertexCornerStyle(vertexAt(mesh, 0, 100), "bevel");
    mesh.setVertexCornerStyle(vertexAt(mesh, 300, 200), "pike");

    const project: ProjectData = {
      ...meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, vertexCornerStyle: "sharp" }),
      ribbonStroke: { ...DEFAULT_RIBBON_STROKE_STYLE, cornerJoin: "miter" },
    };
    expect(project.vertexCornerOverrides).toHaveLength(3);
    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);

    const before = renderProject(project);
    const after = renderProject(restored);
    expect(after.svg).toBe(before.svg);
    expect(after.stl).toEqual(before.stl);
    // 8 corners: sharp, pinched and pike split; the bevel corner does not.
    expect(before.segments).toBe(before.steps + 7);
    expect(before.svg).toContain('stroke-linejoin="miter"');

    // Filling the notch between the top and left arms turns both of its corners into crossings.
    const notch = mesh.addVertex({ x: 0, y: 0 }).id;
    mesh.addFace([notch, vertexAt(mesh, 100, 0), vertexAt(mesh, 100, 100), vertexAt(mesh, 0, 100)]);
    const filled = meshToProjectData(mesh, project.ribbon, undefined, { ribbonStroke: project.ribbonStroke });
    expect(filled.vertexCornerOverrides).toEqual([{ vertexId: vertexAt(mesh, 300, 200), cornerStyle: "pike" }]);
    expect(filled.cornerOverrides).toHaveLength(4);
    expect(deserializeProject(serializeProject(filled))).toEqual(filled);
    renderProject(filled);
  });

  test("an override clears when its walls become crossings and is carried through Catmull-Clark", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const lCorner = vertexAt(mesh, 200, 100);
    mesh.setEdgeState(mesh.findEdgeBetween(vertexAt(mesh, 100, 100), lCorner)!.id, "wall");
    const leg = mesh.findEdgeBetween(lCorner, vertexAt(mesh, 200, 200))!.id;
    mesh.setEdgeState(leg, "wall");
    mesh.setVertexCornerStyle(lCorner, "sharp");
    mesh.setVertexCornerStyle(vertexAt(mesh, 0, 0), "pinched");

    const subdivided = subdivideCatmullClark(mesh, { boundaryMode: "pinCorners" });
    expect(subdivided.getVertexCornerStyle(vertexAt(subdivided, 0, 0))).toBe("pinched");
    expect(subdivided.getVertexCornerStyle(vertexAt(subdivided, 200, 100))).toBe("sharp");
    const subdividedProject = meshToProjectData(subdivided, DEFAULT_RIBBON_PARAMS);
    const rendered = renderProject(subdividedProject);
    expect(rendered.segments).toBe(rendered.steps + 2);

    mesh.setEdgeState(leg, "cross");
    expect(mesh.getVertexCornerStyle(lCorner)).toBeUndefined();
    expect(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS).vertexCornerOverrides).toEqual([
      { vertexId: vertexAt(mesh, 0, 0), cornerStyle: "pinched" },
    ]);
  });
});

describe("Seam 1 E2E — vertex corner compatibility and guards", () => {
  test("a v2 project without the vertex corner fields loads with defaults and inherits the global corner style", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const project = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, cornerStyle: "sharp" });
    const legacy = JSON.parse(serializeProject(project)) as {
      version: number;
      ribbon: { vertexCornerStyle?: unknown };
      ribbonStroke: { cornerJoin?: unknown };
      vertexCornerOverrides?: unknown;
    };
    delete legacy.ribbon.vertexCornerStyle;
    delete legacy.ribbonStroke.cornerJoin;
    delete legacy.vertexCornerOverrides;
    expect(legacy.version).toBe(2);

    const loaded = deserializeProject(JSON.stringify(legacy));
    expect(loaded.ribbon.vertexCornerStyle).toBe("inherit");
    expect(loaded.ribbonStroke.cornerJoin).toBe("round");
    expect(loaded.vertexCornerOverrides).toEqual([]);

    const inherited = renderProject(loaded);
    const explicit = renderProject({ ...loaded, ribbon: { ...loaded.ribbon, vertexCornerStyle: "sharp" } });
    expect(inherited.svg).toBe(explicit.svg);
    expect(inherited.segments).toBe(inherited.steps + 4);
    expect(inherited.svg).not.toContain('stroke-linejoin="miter"');
  });

  test("arc is rejected on interior walls, including from project JSON", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const interior = mesh.findEdgeBetween(vertexAt(mesh, 100, 0), vertexAt(mesh, 100, 100))!;
    mesh.setEdgeState(interior.id, "wall");
    expect(() => mesh.setEdgeCornerStyle(interior.id, "arc")).toThrow(/boundary/);

    const project = meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS);
    const raw = JSON.parse(serializeProject(project)) as { cornerOverrides: unknown[] };
    raw.cornerOverrides = [{ vertices: [vertexAt(mesh, 100, 0), vertexAt(mesh, 100, 100)], cornerStyle: "arc" }];
    expect(() => projectDataToMesh(deserializeProject(raw))).toThrow(/boundary/);
  });

  test("acute triangle corners stay manifold in fabrication and 3D for every split style", () => {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex({ x: 0, y: 0 }).id;
    const b = mesh.addVertex({ x: 200, y: 0 }).id;
    const c = mesh.addVertex({ x: 200, y: 40 }).id;
    mesh.addFace([a, b, c]);
    for (const vertexCornerStyle of ["sharp", "pike", "pinched", "bevel"] as const) {
      const project = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 6, vertexCornerStyle });
      renderProject(project);
      const restored = projectDataToMesh(project);
      const topology = solveKnot(restored);
      const geometry = buildKnotGeometry(restored, topology, project.ribbon);
      const fab = buildKnotFabricationOutlines(geometry, { cornerJoin: "miter", topology });
      for (const strandFab of fab.strands) {
        assertValidFabricationPolygons(strandFab.layers[0]!.polygons);
      }
    }
  });
});
