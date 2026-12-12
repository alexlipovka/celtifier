import { describe, expect, test } from "bun:test";
import {
  BASEPLATE_MODES,
  CORNER_STYLES,
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  EXTRUSION_PROFILES,
  PROJECT_SCHEMA_VERSION,
  RIBBON_STYLES,
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  createCoonsPatchPreset,
  deserializeProject,
  exportToBinaryStl,
  exportToFabricationSvg,
  generateCoonsPatchMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
  solveSingleStrand,
  subdivideCatmullClark,
} from "../index.ts";
import type { HalfEdgeMesh, ProjectData } from "../index.ts";
import {
  assertStrictClosedManifold,
  assertValidBinaryStl,
  assertValidFabricationPolygons,
  polygonPairOverlapArea,
} from "./e2eAssertions.ts";

function parseSvgAttributes(svg: string): {
  viewBox: [number, number, number, number];
  width: string;
  height: string;
} {
  const vbMatch = svg.match(/viewBox="([^"]+)"/);
  const wMatch = svg.match(/width="([^"]+)"/);
  const hMatch = svg.match(/height="([^"]+)"/);
  expect(vbMatch).not.toBeNull();
  expect(wMatch).not.toBeNull();
  expect(hMatch).not.toBeNull();
  const nums = vbMatch![1]!.split(/\s+/).map(Number);
  expect(nums).toHaveLength(4);
  return {
    viewBox: nums as [number, number, number, number],
    width: wMatch![1]!,
    height: hMatch![1]!,
  };
}

interface MeshFamilyCase {
  readonly name: string;
  readonly build: () => HalfEdgeMesh;
}

const MESH_FAMILIES: readonly MeshFamilyCase[] = [
  {
    name: "Matrix 2x3",
    build: () => generateMatrixMesh({ rows: 2, cols: 3, width: 240, height: 160 }),
  },
  {
    name: "Polar Ring",
    build: () => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 50, outerRadius: 180 }),
  },
  {
    name: "Perspective",
    build: () => generatePerspectiveMesh({ rows: 2, cols: 3, width: 240, height: 180, topScale: 0.5 }),
  },
  {
    name: "Hexagonal",
    build: () => generateHexagonalMesh({ rows: 2, cols: 2, radius: 45 }),
  },
  {
    name: "Coons Patch (arch)",
    build: () =>
      generateCoonsPatchMesh({
        rows: 2,
        cols: 3,
        controls: createCoonsPatchPreset("arch"),
      }),
  },
  {
    name: "Catmull-Clark subdivided",
    build: () =>
      subdivideCatmullClark(generateMatrixMesh({ rows: 2, cols: 2, width: 180, height: 180 }), {
        boundaryMode: "smooth",
      }),
  },
];

describe("Seam 1 Phase 4 E2E — mesh families across fabrication SVG & manifold 3D STL", () => {
  test("all 6 mesh families produce zero-overlap fabrication outlines, mm SVG, manifold 3D meshes, and valid STL", () => {
    for (const family of MESH_FAMILIES) {
      const mesh = family.build();
      const topology = solveKnot(mesh);
      expect(topology.strands.length).toBeGreaterThan(0);
      const geometry = buildKnotGeometry(mesh, topology, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 10 });

      // Track A: Fabrication outlines + Fabrication SVG (hairline & filled, mm units)
      const fab = buildKnotFabricationOutlines(geometry, { topology });
      expect(fab.strands).toHaveLength(geometry.strands.length);
      expect(fab.bounds).not.toBeNull();

      for (const strandFab of fab.strands) {
        expect(strandFab.hairlineLoops.length).toBeGreaterThan(0);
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

      const hairlineMmSvg = exportToFabricationSvg(geometry, {
        appearance: "hairline",
        unit: "mm",
        targetWidth: 120,
        padding: 4,
        topology,
      });
      expect(hairlineMmSvg).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(hairlineMmSvg).toContain('class="hairline-cut"');
      expect(hairlineMmSvg).toContain('fill="none"');
      const attrs = parseSvgAttributes(hairlineMmSvg);
      expect(attrs.width).toBe("120mm");
      expect(attrs.height.endsWith("mm")).toBe(true);
      const hMm = Number.parseFloat(attrs.height);
      const vbRatio = attrs.viewBox[3] / attrs.viewBox[2];
      expect(hMm).toBeCloseTo(120 * vbRatio, 2);

      const filledMmSvg = exportToFabricationSvg(geometry, {
        appearance: "filled",
        unit: "mm",
        targetWidth: 120,
        style: { ...DEFAULT_PROJECT_STYLE, colorMode: "palette", paletteId: "celtic" },
        backgroundColor: "#ffffff",
        topology,
      });
      expect(filledMmSvg).toContain('class="contour-solid"');
      expect(filledMmSvg).toContain("<rect");

      // Track B: 3D swept mesh + Binary STL
      const mesh3d = buildKnotMesh3d(geometry, {
        profile: "dome",
        thickness: 5,
        weaveHeight: 4,
        baseplate: "silhouette",
        baseplateThickness: 2,
        baseplateMargin: 4,
        quality: "draft",
        topology,
      });
      expect(mesh3d.strands).toHaveLength(geometry.strands.length);
      expect(mesh3d.baseplate).not.toBeNull();
      assertStrictClosedManifold(mesh3d.baseplate!);
      for (const strand3d of mesh3d.strands) {
        expect(strand3d.shells.length).toBeGreaterThanOrEqual(1);
        for (const shell of strand3d.shells) {
          assertStrictClosedManifold(shell);
        }
      }

      const stl = exportToBinaryStl(mesh3d, { targetWidthMm: 100 });
      assertValidBinaryStl(stl, 100);
    }
  });
});

describe("Seam 1 Phase 4 E2E — ribbon styles, corner styles & baseplates", () => {
  test("solid, outlined, double, and interlaced ribbon styles produce valid fabrication SVGs and manifold 3D shells", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 180, height: 180 });
    solveSingleStrand(mesh);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 12 });

    for (const ribbonStyle of RIBBON_STYLES) {
      const ribbonStroke = {
        ...DEFAULT_RIBBON_STROKE_STYLE,
        ribbonStyle,
        outlineWidth: 2,
        outlineColor: "#111111",
        doubleGapRatio: 0.35,
      };
      const fab = buildKnotFabricationOutlines(geometry, { ribbonStroke, topology });
      const strandFab = fab.strands[0]!;

      if (ribbonStyle === "solid") {
        expect(strandFab.layers.map((l) => l.role)).toEqual(["solid"]);
      } else if (ribbonStyle === "outlined") {
        expect(strandFab.layers.map((l) => l.role)).toEqual(["outline", "fill"]);
        // Outline and fill layers must not overlap each other
        expect(
          polygonPairOverlapArea(strandFab.layers[0]!.polygons, strandFab.layers[1]!.polygons),
        ).toBeLessThan(1e-2);
      } else {
        expect(strandFab.layers.map((l) => l.role)).toEqual(["rails"]);
      }
      for (const layer of strandFab.layers) {
        assertValidFabricationPolygons(layer.polygons);
      }

      const hairlineSvg = exportToFabricationSvg(geometry, {
        appearance: "hairline",
        ribbonStroke,
        unit: "mm",
        targetWidth: 90,
        topology,
      });
      const hairlinePaths = hairlineSvg.match(/class="hairline-cut"/g) ?? [];
      expect(hairlinePaths.length).toBe(strandFab.hairlineLoops.length);
      if (ribbonStyle === "outlined") {
        // Outlined hairline deduplicates outer + inner seam loops into unique loops
        const uniqueLoops = new Set(
          strandFab.hairlineLoops.map((loop) =>
            loop.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(";"),
          ),
        );
        expect(uniqueLoops.size).toBe(strandFab.hairlineLoops.length);
      }

      const filledSvg = exportToFabricationSvg(geometry, {
        appearance: "filled",
        ribbonStroke,
        style: { ...DEFAULT_PROJECT_STYLE, colorMode: "palette", strandColors: { "0": "#336699" } },
        unit: "mm",
        targetWidth: 90,
        topology,
      });
      if (ribbonStyle === "outlined") {
        expect(filledSvg).toContain('class="contour-outline"');
        expect(filledSvg).toContain('class="contour-fill"');
        expect(filledSvg).toContain('fill="#111111"');
        expect(filledSvg).toContain('fill="#336699"');
      }

      // 3D swept mesh & STL
      const mesh3d = buildKnotMesh3d(geometry, {
        profile: "beveled",
        thickness: 5,
        weaveHeight: 4,
        quality: "draft",
        ribbonStroke,
        topology,
      });
      const shells = mesh3d.strands[0]!.shells;
      expect(shells.length).toBe(ribbonStyle === "double" || ribbonStyle === "interlaced" ? 2 : 1);
      for (const shell of shells) {
        assertStrictClosedManifold(shell);
      }
      assertValidBinaryStl(exportToBinaryStl(mesh3d, { targetWidthMm: 90 }), 90);
    }
  });

  test("all corner styles (round, sharp, pike, pinched) and miter join stay manifold and valid", () => {
    for (const cornerStyle of CORNER_STYLES) {
      const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 180, height: 180 });
      const wallEdge = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
      mesh.setEdgeState(wallEdge.id, "wall");
      const styledEdge =
        cornerStyle === "arc"
          ? mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!
          : wallEdge;
      mesh.setEdgeCornerStyle(styledEdge.id, cornerStyle);

      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        ...DEFAULT_RIBBON_PARAMS,
        ribbonWidth: 10,
        cornerStyle,
      });

      const fabMiter = buildKnotFabricationOutlines(geometry, {
        cornerJoin: "miter",
        mergeSilhouette: true,
        topology,
      });
      expect(fabMiter.strands).toHaveLength(1);
      assertValidFabricationPolygons(fabMiter.strands[0]!.layers[0]!.polygons);

      for (const profile of EXTRUSION_PROFILES) {
        const mesh3d = buildKnotMesh3d(geometry, {
          profile,
          thickness: 4,
          weaveHeight: 3,
          quality: "draft",
          topology,
        });
        for (const s of mesh3d.strands) {
          for (const shell of s.shells) {
            assertStrictClosedManifold(shell);
          }
        }
      }
    }
  });

  test("all baseplate modes (none, silhouette, rectangle, circle) build manifold solids and valid STL", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 160, height: 160 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 10 });

    for (const baseplate of BASEPLATE_MODES) {
      const mesh3d = buildKnotMesh3d(geometry, {
        profile: "tube",
        thickness: 4,
        weaveHeight: 3,
        baseplate,
        baseplateThickness: 2.5,
        baseplateMargin: 6,
        quality: "draft",
        topology,
      });
      if (baseplate === "none") {
        expect(mesh3d.baseplate).toBeNull();
      } else {
        expect(mesh3d.baseplate).not.toBeNull();
        assertStrictClosedManifold(mesh3d.baseplate!);
        expect(mesh3d.baseplate!.bounds.maxZ - mesh3d.baseplate!.bounds.minZ).toBeCloseTo(2.5, 4);
      }
      assertValidBinaryStl(exportToBinaryStl(mesh3d, { targetWidthMm: 80 }), 80);
    }
  });
});

describe("Seam 1 Phase 4 E2E — schema v2 persistence invariance", () => {
  test("schema v2 JSON round-trip preserves Fabrication SVG and Binary STL byte-for-byte", () => {
    const mesh = subdivideCatmullClark(
      generateCoonsPatchMesh({ rows: 2, cols: 2, controls: createCoonsPatchPreset("wave") }),
      { boundaryMode: "pinCorners" },
    );
    const boundaryEdge = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCornerStyle(boundaryEdge.id, "pike");

    const base = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 11, cornerStyle: "sharp" });
    const project: ProjectData = {
      ...base,
      ribbonStroke: {
        ...DEFAULT_RIBBON_STROKE_STYLE,
        ribbonStyle: "outlined",
        outlineWidth: 2,
        outlineColor: "#222222",
      },
      style: {
        ...DEFAULT_PROJECT_STYLE,
        colorMode: "palette",
        paletteId: "nordic",
        strandColors: { "0": "#aa3344" },
      },
    };

    expect(project.version).toBe(PROJECT_SCHEMA_VERSION);
    expect(PROJECT_SCHEMA_VERSION).toBe(2);

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);

    const restoredMesh = projectDataToMesh(restored);
    const topoA = solveKnot(mesh);
    const topoB = solveKnot(restoredMesh);
    const geomA = buildKnotGeometry(mesh, topoA, project.ribbon);
    const geomB = buildKnotGeometry(restoredMesh, topoB, restored.ribbon);

    const svgOpts = {
      appearance: "filled" as const,
      cornerJoin: "miter" as const,
      unit: "mm" as const,
      targetWidth: 110,
    };
    const svgA = exportToFabricationSvg(geomA, {
      ...svgOpts,
      ribbonStroke: project.ribbonStroke,
      style: project.style,
      topology: topoA,
    });
    const svgB = exportToFabricationSvg(geomB, {
      ...svgOpts,
      ribbonStroke: restored.ribbonStroke,
      style: restored.style,
      topology: topoB,
    });
    expect(svgB).toBe(svgA);

    const mesh3dA = buildKnotMesh3d(geomA, {
      profile: "dome",
      baseplate: "silhouette",
      quality: "draft",
      ribbonStroke: project.ribbonStroke,
      topology: topoA,
    });
    const mesh3dB = buildKnotMesh3d(geomB, {
      profile: "dome",
      baseplate: "silhouette",
      quality: "draft",
      ribbonStroke: restored.ribbonStroke,
      topology: topoB,
    });
    const stlA = exportToBinaryStl(mesh3dA, { targetWidthMm: 110 });
    const stlB = exportToBinaryStl(mesh3dB, { targetWidthMm: 110 });
    expect(stlB).toEqual(stlA);
  });
});
