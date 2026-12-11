import { describe, expect, test } from "bun:test";
import { ClipType, Clipper64, FillRule, PathType } from "clipper2-ts";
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
  computeTriangleMeshSignedVolume,
  createCoonsPatchPreset,
  deserializeProject,
  exportToBinaryStl,
  exportToFabricationSvg,
  generateCoonsPatchMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  isSelfIntersectingPolygon,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  signedArea,
  solveKnot,
  solveSingleStrand,
  subdivideCatmullClark,
} from "../index.ts";
import type {
  FabricationPolygon,
  HalfEdgeMesh,
  ProjectData,
  TriangleMesh,
} from "../index.ts";

function assertValidFabricationPolygons(polys: readonly FabricationPolygon[]): void {
  expect(polys.length).toBeGreaterThan(0);
  for (const poly of polys) {
    expect(poly.outer.length).toBeGreaterThanOrEqual(3);
    expect(signedArea(poly.outer)).toBeGreaterThan(0);
    expect(isSelfIntersectingPolygon(poly.outer)).toBe(false);
    for (const pt of poly.outer) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
    }
    for (const hole of poly.holes) {
      expect(hole.length).toBeGreaterThanOrEqual(3);
      expect(signedArea(hole)).toBeLessThan(0);
      expect(isSelfIntersectingPolygon(hole)).toBe(false);
      for (const pt of hole) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }
  }
}

function toClipperPaths(polys: readonly FabricationPolygon[], scale = 1e4) {
  const paths = [];
  for (const poly of polys) {
    paths.push(poly.outer.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })));
    for (const h of poly.holes) {
      paths.push(h.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })));
    }
  }
  return paths;
}

function polygonPairOverlapArea(
  a: readonly FabricationPolygon[],
  b: readonly FabricationPolygon[],
  scale = 1e4,
): number {
  const clipper = new Clipper64();
  clipper.addPaths(toClipperPaths(a, scale), PathType.Subject);
  clipper.addPaths(toClipperPaths(b, scale), PathType.Clip);
  const out: { x: number; y: number }[][] = [];
  clipper.execute(ClipType.Intersection, FillRule.NonZero, out);
  let area = 0;
  for (const p of out) {
    area += signedArea(p.map((pt) => ({ x: pt.x / scale, y: pt.y / scale })));
  }
  return Math.abs(area);
}

function assertStrictClosedManifold(mesh: TriangleMesh): void {
  expect(mesh.positions.length % 3).toBe(0);
  expect(mesh.indices.length % 3).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(0);

  const vertexCount = mesh.positions.length / 3;
  for (let i = 0; i < mesh.positions.length; i++) {
    expect(Number.isFinite(mesh.positions[i]!)).toBe(true);
  }

  const edgeCounts = new Map<string, number>();
  const triCount = mesh.indices.length / 3;

  for (let t = 0; t < triCount; t++) {
    const i0 = mesh.indices[t * 3]!;
    const i1 = mesh.indices[t * 3 + 1]!;
    const i2 = mesh.indices[t * 3 + 2]!;
    expect(i0).toBeGreaterThanOrEqual(0);
    expect(i0).toBeLessThan(vertexCount);
    expect(i1).toBeGreaterThanOrEqual(0);
    expect(i1).toBeLessThan(vertexCount);
    expect(i2).toBeGreaterThanOrEqual(0);
    expect(i2).toBeLessThan(vertexCount);
    expect(i0).not.toBe(i1);
    expect(i1).not.toBe(i2);
    expect(i2).not.toBe(i0);

    const x0 = mesh.positions[i0 * 3]!;
    const y0 = mesh.positions[i0 * 3 + 1]!;
    const z0 = mesh.positions[i0 * 3 + 2]!;
    const x1 = mesh.positions[i1 * 3]!;
    const y1 = mesh.positions[i1 * 3 + 1]!;
    const z1 = mesh.positions[i1 * 3 + 2]!;
    const x2 = mesh.positions[i2 * 3]!;
    const y2 = mesh.positions[i2 * 3 + 1]!;
    const z2 = mesh.positions[i2 * 3 + 2]!;

    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    expect(area2).toBeGreaterThan(0);

    for (const [a, b] of [
      [i0, i1],
      [i1, i2],
      [i2, i0],
    ] as const) {
      const key = `${a}:${b}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }

  expect(edgeCounts.size).toBe(triCount * 3);
  for (const [key, count] of edgeCounts.entries()) {
    expect(count).toBe(1);
    const sep = key.indexOf(":");
    const a = key.slice(0, sep);
    const b = key.slice(sep + 1);
    expect(edgeCounts.get(`${b}:${a}`)).toBe(1);
  }

  expect(computeTriangleMeshSignedVolume(mesh)).toBeGreaterThan(0);
}

function assertValidBinaryStl(stl: Uint8Array, expectedWidthMm: number): void {
  expect(stl.byteLength).toBeGreaterThan(84);
  const headerPrefix = new TextDecoder().decode(stl.subarray(0, 6));
  expect(headerPrefix).not.toBe("solid ");

  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const triCount = view.getUint32(80, true);
  expect(triCount).toBeGreaterThan(0);
  expect(stl.byteLength).toBe(84 + 50 * triCount);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;

  for (let t = 0; t < triCount; t++) {
    const off = 84 + t * 50;
    const nx = view.getFloat32(off, true);
    const ny = view.getFloat32(off + 4, true);
    const nz = view.getFloat32(off + 8, true);
    expect(Number.isFinite(nx)).toBe(true);
    expect(Number.isFinite(ny)).toBe(true);
    expect(Number.isFinite(nz)).toBe(true);
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);

    for (let v = 0; v < 3; v++) {
      const vx = view.getFloat32(off + 12 + v * 12, true);
      const vy = view.getFloat32(off + 16 + v * 12, true);
      const vz = view.getFloat32(off + 20 + v * 12, true);
      expect(Number.isFinite(vx)).toBe(true);
      expect(Number.isFinite(vy)).toBe(true);
      expect(Number.isFinite(vz)).toBe(true);
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz;
    }
  }

  expect(maxX - minX).toBeCloseTo(expectedWidthMm, 1);
  expect((minX + maxX) * 0.5).toBeCloseTo(0, 1);
  expect((minY + maxY) * 0.5).toBeCloseTo(0, 1);
  expect(minZ).toBeCloseTo(0, 2);
}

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
  test("solid, outlined, and double ribbon styles produce valid fabrication SVGs and manifold 3D shells", () => {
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
      expect(shells.length).toBe(ribbonStyle === "double" ? 2 : 1);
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
