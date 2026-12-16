import { describe, expect, test } from "bun:test";
import { assertStrictClosedManifold } from "../../__tests__/e2eAssertions.ts";
import * as coreExports from "../../index.ts";
import { CORNER_STYLES, MAX_RIBBON_WIDTH, STRAND_STYLES } from "../../curves/index.ts";
import type { RibbonParams } from "../../curves/index.ts";
import {
  createCoonsPatchPreset,
  generateCoonsPatchMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot, solveSingleStrand } from "../../knot/index.ts";
import { HalfEdgeMesh, subdivideCatmullClark } from "../../mesh/index.ts";
import { buildInterlacedRailGeometry, buildKnotGeometry, fitRibbonWidth } from "../../ribbon/index.ts";
import { CORNER_JOINS } from "../../style/index.ts";
import type { TriangleMesh } from "../index.ts";
import {
  BASEPLATE_MODES,
  BASEPLATE_THEME_COLORS,
  DEFAULT_EXTRUSION_3D_OPTIONS,
  EXTRUSION_PROFILES,
  MESH_QUALITIES,
  buildKnotMesh3d,
  computeMesh3dCenterAndScale,
  computeTriangleMeshSignedVolume,
  resolveExtrusion3dOptions,
  sanitizeExtrusion3dOptions,
  validateTargetWidthMm,
} from "../index.ts";

function assertClosedManifold(mesh: TriangleMesh, minExpectedVolume = 0): void {
  assertStrictClosedManifold(mesh);

  const { positions: p, indices } = mesh;
  let signedVolume6 = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    signedVolume6 +=
      p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
      p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
      p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
  }
  expect(signedVolume6 / 6).toBeGreaterThan(minExpectedVolume);
  expect(computeTriangleMeshSignedVolume(mesh)).toBeCloseTo(signedVolume6 / 6, 4);
}

interface FaceHit {
  readonly z: number;
  /** Whether a line going up enters the shell here. */
  readonly enters: boolean;
}

/** Where the vertical line at (`x`, `y`) meets the triangle with corners at offsets `a`, `b` and `c` of `p`. */
function hitTriangle(p: Float32Array, a: number, b: number, c: number, x: number, y: number): FaceHit | null {
  const ax = p[a]! - x;
  const ay = p[a + 1]! - y;
  const bx = p[b]! - x;
  const by = p[b + 1]! - y;
  const cx = p[c]! - x;
  const cy = p[c + 1]! - y;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-7) return null;
  const u = (bx * cy - by * cx) / area;
  const v = (cx * ay - cy * ax) / area;
  const w = 1 - u - v;
  if (u < 0 || v < 0 || w < 0) return null;
  return { z: u * p[a + 2]! + v * p[b + 2]! + w * p[c + 2]!, enters: area < 0 };
}

type Faces = Pick<TriangleMesh, "positions" | "indices">;

/** `shells` cut down to the faces that a vertical line within `reach` of (`x`, `y`) can meet. */
function facesNear(shells: readonly Faces[], x: number, y: number, reach: number): Faces[] {
  return shells.map(({ positions: p, indices }) => {
    const near: number[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
      if (
        Math.min(p[a]!, p[b]!, p[c]!) <= x + reach &&
        Math.max(p[a]!, p[b]!, p[c]!) >= x - reach &&
        Math.min(p[a + 1]!, p[b + 1]!, p[c + 1]!) <= y + reach &&
        Math.max(p[a + 1]!, p[b + 1]!, p[c + 1]!) >= y - reach
      ) {
        near.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
      }
    }
    return { positions: p, indices: Uint32Array.from(near) };
  });
}

/** Solid intervals hit by a vertical line through (x, y), one per shell pass, sorted by bottom. */
function materialLayersAt(
  shells: readonly Faces[],
  x: number,
  y: number,
): { bottom: number; top: number }[] {
  const layers: { bottom: number; top: number }[] = [];
  for (const { positions: p, indices } of shells) {
    const entries: number[] = [];
    const exits: number[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t]! * 3;
      const b = indices[t + 1]! * 3;
      const c = indices[t + 2]! * 3;
      // Most faces lie to one side of the line, and this runs for every probe.
      if (p[a]! > x === p[b]! > x && p[b]! > x === p[c]! > x) continue;
      const hit = hitTriangle(p, a, b, c, x, y);
      if (hit) (hit.enters ? entries : exits).push(hit.z);
    }
    expect(entries).toHaveLength(exits.length);
    entries.sort((m, n) => m - n);
    exits.sort((m, n) => m - n);
    entries.forEach((bottom, i) => layers.push({ bottom, top: exits[i]! }));
  }
  return layers.sort((m, n) => m.bottom - n.bottom);
}

/** Where the line at `x` meets the edge from 1 to 2 seen from above, or NaN if it passes beside it. */
function edgeYAt(x: number, x1: number, y1: number, x2: number, y2: number): number {
  return x1 > x === x2 > x ? Number.NaN : y1 + ((x - x1) / (x2 - x1)) * (y2 - y1);
}

/**
 * Points of a `step` grid where two shells share space, or one shell overlaps itself. This looks at millions of
 * points, so the hits at each one are chained through `next` rather than kept in an array of their own.
 */
function findOverlaps(shells: readonly TriangleMesh[], step: number): { x: number; y: number }[] {
  // Uneven offsets keep the grid off triangle edges.
  const xAt = (i: number): number => i * step + 0.00713;
  const yAt = (j: number): number => j * step + 0.00379;
  const firstColumn = Math.floor(Math.min(...shells.map(({ bounds }) => bounds.minX)) / step) - 1;
  const firstRow = Math.floor(Math.min(...shells.map(({ bounds }) => bounds.minY)) / step) - 1;
  const columns = Math.ceil(Math.max(...shells.map(({ bounds }) => bounds.maxX)) / step) + 2 - firstColumn;
  const rows = Math.ceil(Math.max(...shells.map(({ bounds }) => bounds.maxY)) / step) + 2 - firstRow;
  const lastHit = new Int32Array(columns * rows).fill(-1);
  const next: number[] = [];
  const heights: number[] = [];
  const entering: boolean[] = [];

  for (const { positions: p, indices } of shells) {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
      const [ax, ay, bx, by, cx, cy] = [p[a]!, p[a + 1]!, p[b]!, p[b + 1]!, p[c]!, p[c + 1]!];
      const maxX = Math.max(ax, bx, cx);
      for (let i = Math.ceil((Math.min(ax, bx, cx) - xAt(0)) / step); xAt(i) <= maxX; i++) {
        const x = xAt(i);
        const ab = edgeYAt(x, ax, ay, bx, by);
        const bc = edgeYAt(x, bx, by, cx, cy);
        const ca = edgeYAt(x, cx, cy, ax, ay);
        // The line at `x` meets two of the three edges.
        const y1 = Number.isNaN(ab) ? bc : ab;
        const y2 = Number.isNaN(ca) ? bc : ca;
        // One row either side makes up for rounding; `hitTriangle` has the last word.
        const lastRow = Math.floor((Math.max(y1, y2) - yAt(0)) / step) + 1;
        for (let j = Math.ceil((Math.min(y1, y2) - yAt(0)) / step) - 1; j <= lastRow; j++) {
          const hit = hitTriangle(p, a, b, c, x, yAt(j));
          if (hit === null) continue;
          const cell = (i - firstColumn) * rows + (j - firstRow);
          next.push(lastHit[cell]!);
          heights.push(hit.z);
          lastHit[cell] = entering.push(hit.enters) - 1;
        }
      }
    }
  }

  const overlaps: { x: number; y: number }[] = [];
  for (let cell = 0; cell < lastHit.length; cell++) {
    const last = lastHit[cell]!;
    // An overlap takes two ways in, so at least three hits.
    if (last < 0 || next[last]! < 0 || next[next[last]!]! < 0) continue;
    const column: number[] = [];
    for (let h = last; h >= 0; h = next[h]!) column.push(h);
    column.reverse();
    let depth = 0;
    if (column.sort((m, n) => heights[m]! - heights[n]!).some((h) => (depth += entering[h] ? 1 : -1) > 1)) {
      overlaps.push({ x: xAt(firstColumn + Math.floor(cell / rows)), y: yAt(firstRow + (cell % rows)) });
    }
  }
  return overlaps;
}

describe("mesh3d — options & empty mesh", () => {
  test("resolveExtrusion3dOptions returns defaults and validates all fields", () => {
    const defaults = resolveExtrusion3dOptions();
    expect(EXTRUSION_PROFILES).toEqual(["flat", "beveled", "dome", "tube"]);
    expect(BASEPLATE_MODES).toEqual(["none", "silhouette", "rectangle", "circle"]);
    expect(MESH_QUALITIES).toEqual(["draft", "standard", "fine"]);
    expect(defaults.profile).toBe("dome");
    expect(defaults.thickness).toBeGreaterThan(0);
    expect(defaults.weaveHeight).toBeGreaterThan(0);
    expect(defaults.baseplate).toBe("none");
    expect(defaults.baseplateThickness).toBeGreaterThan(0);
    expect(defaults.baseplateMargin).toBeGreaterThanOrEqual(0);
    expect(defaults.quality).toBe("standard");
    expect(defaults.ribbonStroke.ribbonStyle).toBe("solid");

    expect(() => resolveExtrusion3dOptions({ profile: "hex" as never })).toThrow();
    expect(() => resolveExtrusion3dOptions({ baseplate: "triangle" as never })).toThrow();
    expect(() => resolveExtrusion3dOptions({ quality: "ultra" as never })).toThrow();
    expect(() => resolveExtrusion3dOptions({ thickness: 0 })).toThrow();
    expect(() => resolveExtrusion3dOptions({ thickness: -2 })).toThrow();
    expect(() => resolveExtrusion3dOptions({ thickness: Number.NaN })).toThrow();
    expect(() => resolveExtrusion3dOptions({ weaveHeight: -0.1 })).toThrow();
    expect(() => resolveExtrusion3dOptions({ weaveHeight: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => resolveExtrusion3dOptions({ baseplateThickness: 0 })).toThrow();
    expect(() => resolveExtrusion3dOptions({ baseplateMargin: -1 })).toThrow();

    expect(typeof coreExports.buildKnotMesh3d).toBe("function");
    expect(typeof coreExports.resolveExtrusion3dOptions).toBe("function");

    expect(sanitizeExtrusion3dOptions(null)).toBeNull();
    expect(sanitizeExtrusion3dOptions("bad")).toBeNull();
    expect(sanitizeExtrusion3dOptions([])).toBeNull();
    expect(
      sanitizeExtrusion3dOptions({
        profile: "tube",
        thickness: -5,
        weaveHeight: 0,
        baseplate: "invalid",
        baseplateThickness: 2.5,
        baseplateMargin: Number.NaN,
        quality: "fine",
      }),
    ).toEqual({
      ...DEFAULT_EXTRUSION_3D_OPTIONS,
      profile: "tube",
      weaveHeight: 0,
      baseplateThickness: 2.5,
      quality: "fine",
    });
  });

  test("returns empty strands and null baseplate/bounds for an empty knot geometry", () => {
    const emptyMesh = new HalfEdgeMesh();
    const topology = solveKnot(emptyMesh);
    const geometry = buildKnotGeometry(emptyMesh, topology);

    for (const baseplate of BASEPLATE_MODES) {
      const result = buildKnotMesh3d(geometry, { baseplate, topology });
      expect(result.strands).toEqual([]);
      expect(result.baseplate).toBeNull();
      expect(result.bounds).toBeNull();
    }
  });

  test("validateTargetWidthMm, computeMesh3dCenterAndScale, and BASEPLATE_THEME_COLORS normalize 3D exports", () => {
    expect(validateTargetWidthMm(undefined)).toBe(100);
    expect(validateTargetWidthMm(undefined, 80)).toBe(80);
    expect(validateTargetWidthMm(120.5)).toBe(120.5);
    expect(() => validateTargetWidthMm(0)).toThrow();
    expect(() => validateTargetWidthMm(-5)).toThrow();
    expect(() => validateTargetWidthMm(Number.NaN)).toThrow();
    expect(() => validateTargetWidthMm(Number.POSITIVE_INFINITY)).toThrow();

    expect(computeMesh3dCenterAndScale(null, 100)).toEqual({
      offsetX: 0,
      offsetY: 0,
      offsetZ: 0,
      scale: 1,
    });
    expect(
      computeMesh3dCenterAndScale(
        { minX: 10, maxX: 50, minY: -20, maxY: 60, minZ: -5, maxZ: 15 },
        100,
      ),
    ).toEqual({
      offsetX: -30,
      offsetY: -20,
      offsetZ: 5,
      scale: 2.5,
    });
    expect(
      computeMesh3dCenterAndScale({ minX: 4, maxX: 4, minY: 0, maxY: 10, minZ: 2, maxZ: 6 }, 100),
    ).toEqual({
      offsetX: -4,
      offsetY: -5,
      offsetZ: -2,
      scale: 1,
    });

    expect(BASEPLATE_THEME_COLORS).toEqual({ light: "#cbd5e1", dark: "#334155" });
    expect(coreExports.BASEPLATE_THEME_COLORS).toEqual(BASEPLATE_THEME_COLORS);
    expect(typeof coreExports.validateTargetWidthMm).toBe("function");
    expect(typeof coreExports.computeMesh3dCenterAndScale).toBe("function");
  });
});

describe("mesh3d — 0-crossing loop & manifold invariants", () => {
  test("1x1 square 0-crossing loop with flat profile forms a planar watertight 2-manifold shell", () => {
    const mesh = generateMatrixMesh({
      rows: 1,
      cols: 1,
      width: 100,
      height: 100,
      origin: { x: -50, y: -50 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      cornerStyle: "round",
    });

    const result = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 6,
      weaveHeight: 5,
      topology,
    });

    expect(result.strands).toHaveLength(1);
    expect(result.strands[0]!.strandId).toBe("strand-0");
    expect(result.strands[0]!.strandIndex).toBe(0);
    expect(result.strands[0]!.shells).toHaveLength(1);
    expect(result.baseplate).toBeNull();

    const shell = result.strands[0]!.shells[0]!;
    assertClosedManifold(shell, 100);

    // 0-crossing loop must stay flat at z = 0 (so z spans [-thickness/2, +thickness/2])
    expect(shell.bounds.minZ).toBeCloseTo(-3, 4);
    expect(shell.bounds.maxZ).toBeCloseTo(3, 4);
    expect(result.bounds).toEqual(shell.bounds);
  });
});

describe("mesh3d — Z-elevation weave wave", () => {
  test("lifts over crossings to +weaveHeight, under crossings to -weaveHeight, and matches with or without topology", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const topology = solveKnot(mesh);
    expect(topology.crossings.length).toBeGreaterThan(0);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      cornerStyle: "round",
    });

    const thickness = 6;
    const weaveHeight = 5;
    const withTopo = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness,
      weaveHeight,
      topology,
    });
    const withoutTopo = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness,
      weaveHeight,
    });

    expect(withTopo.strands.length).toBe(topology.strands.length);
    expect(withTopo.bounds!.minZ).toBeCloseTo(-(weaveHeight + thickness * 0.5), 4);
    expect(withTopo.bounds!.maxZ).toBeCloseTo(weaveHeight + thickness * 0.5, 4);
    expect(withoutTopo.bounds!.minZ).toBeCloseTo(withTopo.bounds!.minZ, 4);
    expect(withoutTopo.bounds!.maxZ).toBeCloseTo(withTopo.bounds!.maxZ, 4);

    for (const s of withTopo.strands) {
      for (const sh of s.shells) {
        assertClosedManifold(sh, 100);
      }
    }
    for (const s of withoutTopo.strands) {
      for (const sh of s.shells) {
        assertClosedManifold(sh, 100);
      }
    }

    // Verify each crossing midpoint has vertices near +weaveHeight on overStrand and -weaveHeight on underStrand
    const findAvgZNearXY = (shell: TriangleMesh, x: number, y: number): number => {
      let bestDistSq = Infinity;
      for (let i = 0; i < shell.positions.length; i += 3) {
        const dx = shell.positions[i]! - x;
        const dy = shell.positions[i + 1]! - y;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) bestDistSq = dSq;
      }
      let sumZ = 0;
      let count = 0;
      const threshSq = bestDistSq + 1;
      for (let i = 0; i < shell.positions.length; i += 3) {
        const dx = shell.positions[i]! - x;
        const dy = shell.positions[i + 1]! - y;
        if (dx * dx + dy * dy <= threshSq) {
          sumZ += shell.positions[i + 2]!;
          count++;
        }
      }
      return sumZ / count;
    };

    for (const crossing of topology.crossings) {
      const overStrand = withTopo.strands.find((s) => s.strandId === crossing.overStrandId)!;
      const underStrand = withTopo.strands.find((s) => s.strandId === crossing.underStrandId)!;
      const overZ = findAvgZNearXY(overStrand.shells[0]!, crossing.midpoint.x, crossing.midpoint.y);
      const underZ = findAvgZNearXY(underStrand.shells[0]!, crossing.midpoint.x, crossing.midpoint.y);
      expect(overZ).toBeGreaterThan(weaveHeight * 0.7);
      expect(underZ).toBeLessThan(-weaveHeight * 0.7);
    }
  });

  test("keeps Z = 0 at straight and wall transitions on a mixed-state mesh", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    for (const e of interiorEdges) {
      mesh.setEdgeState(e.id, "straight");
    }
    const topology = solveKnot(mesh);
    expect(topology.crossings).toHaveLength(0);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const result = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      weaveHeight: 6,
      topology,
    });
    expect(result.strands.length).toBeGreaterThan(0);
    expect(result.bounds!.minZ).toBeCloseTo(-2, 4);
    expect(result.bounds!.maxZ).toBeCloseTo(2, 4);
    for (const s of result.strands) {
      for (const sh of s.shells) {
        assertClosedManifold(sh, 100);
      }
    }
  });
});

describe("mesh3d — cross-section profiles & quality presets", () => {
  test("all 4 profiles (flat, beveled, dome, tube) build watertight 2-manifold shells with expected Z & volume ordering", () => {
    const mesh = generateMatrixMesh({
      rows: 3,
      cols: 4,
      width: 400,
      height: 300,
      origin: { x: -200, y: -150 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const volumes: Record<string, number> = {};
    for (const profile of EXTRUSION_PROFILES) {
      const res = buildKnotMesh3d(geometry, {
        profile,
        thickness: 6,
        weaveHeight: 5,
        topology,
      });
      expect(res.strands).toHaveLength(topology.strands.length);
      let totalVol = 0;
      for (const strand of res.strands) {
        expect(strand.shells).toHaveLength(1);
        const shell = strand.shells[0]!;
        assertClosedManifold(shell, 100);
        totalVol += computeTriangleMeshSignedVolume(shell);
      }
      volumes[profile] = totalVol;
      expect(res.bounds!.minZ).toBeCloseTo(-8, 3);
      expect(res.bounds!.maxZ).toBeCloseTo(8, 3);
    }

    // Rectangular flat encloses beveled, dome, and tube
    expect(volumes["beveled"]!).toBeLessThan(volumes["flat"]!);
    expect(volumes["dome"]!).toBeLessThan(volumes["flat"]!);
    expect(volumes["tube"]!).toBeLessThan(volumes["flat"]!);
    expect(volumes["dome"]!).toBeGreaterThan(0);
    expect(volumes["tube"]!).toBeGreaterThan(0);
  });

  test("quality presets (draft, standard, fine) progressively increase triangle density while staying manifold", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const counts: number[] = [];
    for (const quality of MESH_QUALITIES) {
      const res = buildKnotMesh3d(geometry, {
        profile: "dome",
        quality,
        topology,
      });
      let triCount = 0;
      for (const s of res.strands) {
        for (const sh of s.shells) {
          assertClosedManifold(sh, 100);
          triCount += sh.indices.length / 3;
        }
      }
      counts.push(triCount);
    }

    expect(counts[0]!).toBeLessThan(counts[1]!);
    expect(counts[1]!).toBeLessThan(counts[2]!);
  });
});

describe("mesh3d — ribbonStyle mapping (solid, outlined, double, interlaced)", () => {
  test("outlined produces single solid shell; double produces twin parallel 3D rails separated by doubleGapRatio", () => {
    const mesh = generateMatrixMesh({
      rows: 1,
      cols: 1,
      width: 100,
      height: 100,
      origin: { x: -50, y: -50 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const solidRes = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      ribbonStroke: { ribbonStyle: "solid" },
      topology,
    });
    const outlinedRes = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 1.5 },
      topology,
    });
    const doubleRes = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.4 },
      topology,
    });

    expect(solidRes.strands[0]!.shells).toHaveLength(1);
    expect(outlinedRes.strands[0]!.shells).toHaveLength(1);
    expect(outlinedRes.strands[0]!.shells[0]!.indices.length).toBe(
      solidRes.strands[0]!.shells[0]!.indices.length,
    );
    expect(computeTriangleMeshSignedVolume(outlinedRes.strands[0]!.shells[0]!)).toBeCloseTo(
      computeTriangleMeshSignedVolume(solidRes.strands[0]!.shells[0]!),
      3,
    );

    expect(doubleRes.strands[0]!.shells).toHaveLength(2);
    const railA = doubleRes.strands[0]!.shells[0]!;
    const railB = doubleRes.strands[0]!.shells[1]!;
    assertClosedManifold(railA, 10);
    assertClosedManifold(railB, 10);

    const solidVol = computeTriangleMeshSignedVolume(solidRes.strands[0]!.shells[0]!);
    const doubleVol =
      computeTriangleMeshSignedVolume(railA) + computeTriangleMeshSignedVolume(railB);
    // Double rails cover (1 - doubleGapRatio) = 60% of the solid cross-section area
    expect(doubleVol / solidVol).toBeCloseTo(0.6, 2);

    // Outer envelope of twin rails matches solid XY bounds
    expect(doubleRes.bounds!.minX).toBeCloseTo(solidRes.bounds!.minX, 2);
    expect(doubleRes.bounds!.maxX).toBeCloseTo(solidRes.bounds!.maxX, 2);
  });

  test("interlaced on a 0-crossing loop produces twin planar manifold rails at z = 0", () => {
    const mesh = generateMatrixMesh({
      rows: 1,
      cols: 1,
      width: 100,
      height: 100,
      origin: { x: -50, y: -50 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const solidRes = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      weaveHeight: 5,
      ribbonStroke: { ribbonStyle: "solid" },
      topology,
    });
    const interlacedRes = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      weaveHeight: 5,
      ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
      topology,
    });

    expect(interlacedRes.strands).toHaveLength(1);
    expect(interlacedRes.strands[0]!.shells).toHaveLength(2);
    const railPlus = interlacedRes.strands[0]!.shells[0]!;
    const railMinus = interlacedRes.strands[0]!.shells[1]!;
    assertClosedManifold(railPlus, 10);
    assertClosedManifold(railMinus, 10);

    expect(interlacedRes.bounds!.minZ).toBeCloseTo(-2, 4);
    expect(interlacedRes.bounds!.maxZ).toBeCloseTo(2, 4);

    const solidVol = computeTriangleMeshSignedVolume(solidRes.strands[0]!.shells[0]!);
    const interlacedVol =
      computeTriangleMeshSignedVolume(railPlus) + computeTriangleMeshSignedVolume(railMinus);
    expect(interlacedVol / solidVol).toBeCloseTo(0.6, 2);
    expect(interlacedRes.bounds!.minX).toBeCloseTo(solidRes.bounds!.minX, 2);
    expect(interlacedRes.bounds!.maxX).toBeCloseTo(solidRes.bounds!.maxX, 2);
  });

  test("interlaced rails are closed 2-manifolds for every profile, baseplate and corner style", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topology = solveKnot(mesh);
    for (const cornerStyle of CORNER_STYLES) {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, cornerStyle });
      // Corner styles only change the sweep path, so one style covers every profile and baseplate.
      const isBaseStyle = cornerStyle === "round";
      for (const profile of isBaseStyle ? EXTRUSION_PROFILES : (["flat"] as const)) {
        for (const baseplate of isBaseStyle ? BASEPLATE_MODES : (["none"] as const)) {
          const res = buildKnotMesh3d(geometry, {
            profile,
            baseplate,
            quality: "draft",
            ribbonStroke: { ribbonStyle: "interlaced" },
            topology,
          });
          expect(res.strands).toHaveLength(topology.strands.length);
          for (const strand of res.strands) {
            expect(strand.shells).toHaveLength(2);
            for (const shell of strand.shells) {
              assertClosedManifold(shell, 10);
            }
          }
          if (baseplate === "none") {
            expect(res.baseplate).toBeNull();
          } else {
            assertClosedManifold(res.baseplate!, 50);
            const knotMinZ = Math.min(
              ...res.strands.flatMap((s) => s.shells.map((shell) => shell.bounds.minZ)),
            );
            expect(res.baseplate!.bounds.maxZ).toBeCloseTo(knotMinZ, 4);
          }
        }
      }
    }
  });

  test.each([...STRAND_STYLES])("interlaced rails with sharp corners never share space: %s strands", (strandStyle) => {
    const mesh = generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 });
    const topology = solveKnot(mesh);
    const buildShells = (ribbonWidth: number, cornerJoin: "round" | "miter"): TriangleMesh[] => {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth, cornerStyle: "sharp", strandStyle });
      const { strands } = buildKnotMesh3d(geometry, {
        profile: "flat",
        ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin },
        topology,
      });
      return strands.flatMap((s) => s.shells);
    };

    const widest = fitRibbonWidth(mesh, topology, { strandStyle, cornerStyle: "sharp" }).ribbonWidth!;
    const widths = [8, 10, 11, 12, 12.2, 13, 14, 15, 16, 17, 18, 20, 22, 22.5, 24, widest];
    const overlapping = widths.filter((width) => findOverlaps(buildShells(width, "miter"), 0.25).length > 0);
    expect(overlapping).toEqual([]);
    expect(Math.max(...widths)).toBe(widest);

    const shells = buildShells(12, "round");
    expect(findOverlaps(shells, 0.25)).toEqual([]);
    // The grid is fine enough to find a rail that overlaps a copy of itself.
    expect(findOverlaps([...shells, shells[0]!], 0.25).length).toBeGreaterThan(100);
  }, 30_000);

  test.each([...STRAND_STYLES])("interlaced rails keep their material around tight corners: %s strands", (strandStyle) => {
    const mesh = generatePolarRingMesh({ rings: 2, sectors: 7, outerRadius: 120 });
    const topology = solveKnot(mesh);
    const thickness = 6;
    const ribbonStroke = { ribbonStyle: "interlaced", doubleGapRatio: 0.15, cornerJoin: "miter" } as const;
    const ribbonWidth = fitRibbonWidth(mesh, topology, { strandStyle, cornerStyle: "pinched" }).ribbonWidth!;
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth, cornerStyle: "pinched", strandStyle });
    const { rails, metrics } = buildInterlacedRailGeometry(geometry, { ...ribbonStroke, topology });
    const { strands } = buildKnotMesh3d(geometry, { profile: "flat", thickness, ribbonStroke, topology });
    const shells = strands.flatMap((s) => s.shells);
    expect(shells).toHaveLength(rails.length);
    shells.forEach((shell, i) => {
      const straightVolume = rails[i]!.loopLen * metrics.railWidth * thickness;
      expect(Math.abs(computeTriangleMeshSignedVolume(shell) / straightVolume - 1)).toBeLessThan(0.1);
    });
  });

  describe("interlaced rails that bend beside their crossings", () => {
    const flatMatrix = (): HalfEdgeMesh => generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 120 });
    const polar = (): HalfEdgeMesh => generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 });

    function countSharedPoints(mesh: HalfEdgeMesh, style: Partial<RibbonParams>): number {
      const topology = solveKnot(mesh);
      const { strands } = buildKnotMesh3d(buildKnotGeometry(mesh, topology, style), {
        profile: "flat",
        ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin: "miter" },
        topology,
      });
      return findOverlaps(strands.flatMap((s) => s.shells), 0.4).length;
    }

    test.each<[string, () => HalfEdgeMesh, string | null, Partial<RibbonParams>]>([
      ["hairpin beside a cut", flatMatrix, "e10", { cornerStyle: "sharp", ribbonWidth: 23.2 }],
      [
        "crossing beside a cut",
        polar,
        "e39",
        { strandStyle: "straight", crossingAngleMode: "manual", smoothing: 0.5, cornerStyle: "round", ribbonWidth: 23.9 },
      ],
      ["curved pike", flatMatrix, null, { cornerStyle: "pike", ribbonWidth: 20.4 }],
      ["straight pike", flatMatrix, null, { strandStyle: "straight", cornerStyle: "pike", ribbonWidth: 23.8 }],
      ["straight pinched", flatMatrix, null, { strandStyle: "straight", cornerStyle: "pinched", ribbonWidth: 19.9 }],
    ])("never share space where there is room: %s", (_, build, cutEdgeId, style) => {
      const mesh = build();
      if (cutEdgeId) mesh.setEdgeCut(cutEdgeId, true);
      expect(countSharedPoints(mesh, style)).toBe(0);
    });

    test.each<[string, () => HalfEdgeMesh, Partial<RibbonParams>, number]>([
      ["polar, pinched", polar, { cornerStyle: "pinched", ribbonWidth: 29.7 }, 1500],
      ["flat matrix, straight arc", flatMatrix, { strandStyle: "straight", cornerStyle: "arc", ribbonWidth: 36 }, 1000],
    ])("share little space where there is no room to pass: %s", (_, build, style, limit) => {
      expect(countSharedPoints(build(), style)).toBeLessThan(limit);
    });
  });

  test("interlaced rails survive a ribbon far too wide for the mesh", () => {
    const mesh = generatePerspectiveMesh({ rows: 2, cols: 3, width: 90, height: 67.5 });
    const topology = solveKnot(mesh);
    for (const strandStyle of STRAND_STYLES) {
      const geometry = buildKnotGeometry(mesh, topology, {
        ribbonWidth: MAX_RIBBON_WIDTH,
        cornerStyle: "sharp",
        strandStyle,
      });
      const { bounds } = buildKnotMesh3d(geometry, { ribbonStroke: { ribbonStyle: "interlaced" }, topology });
      expect(Object.values(bounds!).every(Number.isFinite)).toBe(true);
    }
  });

  const shallowMesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 80 });
  const interlacedWeaves = [
    {
      name: "square grid",
      mesh: generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }),
      ribbonWidth: 10,
      doubleGapRatio: 0.4,
      maxSinCross: 1,
    },
    {
      name: "shallow crossing angles",
      mesh: shallowMesh,
      ribbonWidth: 10,
      doubleGapRatio: 0.4,
      maxSinCross: 0.8,
    },
    {
      name: "close sub-crossings with a narrow rail gap",
      mesh: shallowMesh,
      ribbonWidth: 10,
      doubleGapRatio: 0.2,
      maxSinCross: 0.9,
    },
    {
      name: "pinched corners next to crossings",
      mesh: generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 30, outerRadius: 120 }),
      ribbonWidth: 6,
      doubleGapRatio: 0.2,
      cornerStyle: "pinched" as const,
      maxSinCross: 1,
    },
    {
      name: "straight strands that bend between crossings",
      mesh: generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 }),
      ribbonWidth: 10,
      doubleGapRatio: 0.4,
      strandStyle: "straight" as const,
      maxSinCross: 1,
    },
    ...STRAND_STYLES.map((strandStyle) => ({
      name: `sharp corners next to crossings, ${strandStyle} strands`,
      mesh: generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 }),
      ribbonWidth: 12,
      doubleGapRatio: 0.4,
      cornerStyle: "sharp" as const,
      strandStyle,
      maxSinCross: 1,
    })),
  ];

  for (const weave of interlacedWeaves) {
    test(`interlaced rails alternate and clear each other in Z at every sub-crossing: ${weave.name}`, () => {
      const { mesh, ribbonWidth, doubleGapRatio } = weave;
      const thickness = 6;
      const weaveHeight = 5;
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        ribbonWidth,
        cornerStyle: weave.cornerStyle ?? "round",
        strandStyle: weave.strandStyle ?? "curved",
      });
      const planar = buildInterlacedRailGeometry(geometry, { doubleGapRatio, topology });
      const sines = planar.rails.flatMap((r) => r.subCrossings.map((c) => c.sinCross));
      expect(Math.min(...sines)).toBeLessThanOrEqual(weave.maxSinCross);

      const res = buildKnotMesh3d(geometry, {
        profile: "flat",
        thickness,
        weaveHeight,
        ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio },
        topology,
      });
      const shells = res.strands.flatMap((s) => s.shells);

      for (const strand of res.strands) {
        const rails = planar.railsByStrand.get(strand.strandId)!;
        rails.forEach((rail, r) => {
          const shell = strand.shells[r]!;
          // A rail that crosses itself has a second layer at the crossing point.
          const heights = rail.subCrossings.map((c) =>
            materialLayersAt([shell], c.point.x, c.point.y).map((l) => (l.bottom + l.top) / 2),
          );
          expect(heights.length).toBeGreaterThan(0);
          expect(heights.length % 2).toBe(0);
          rail.subCrossings.forEach((c, k) => {
            const next = rail.subCrossings[(k + 1) % rail.subCrossings.length]!;
            expect(c.parity).not.toBe(next.parity);
            const expected = c.parity === "over" ? weaveHeight : -weaveHeight;
            expect(heights[k]!.some((z) => Math.abs(z - expected) < 1e-3)).toBe(true);
          });
        });
      }

      expect(planar.bridges).toHaveLength(topology.crossings.length * 4);
      const reach = ribbonWidth / 2;
      const steps = 12;
      let minClearance = Infinity;
      for (const { crossingPoint: c } of planar.bridges) {
        const nearby = facesNear(shells, c.x, c.y, reach);
        for (let i = 0; i <= steps; i++) {
          for (let j = 0; j <= steps; j++) {
            // Uneven offsets keep the probes off shared triangle edges.
            const dx = reach * ((2 * i) / steps - 1) + 0.00713;
            const dy = reach * ((2 * j) / steps - 1) + 0.00379;
            if (Math.hypot(dx, dy) > reach) continue;
            const layers = materialLayersAt(nearby, c.x + dx, c.y + dy);
            for (let k = 1; k < layers.length; k++) {
              minClearance = Math.min(minClearance, layers[k]!.bottom - layers[k - 1]!.top);
            }
          }
        }
      }
      expect(minClearance).toBeGreaterThan((2 * weaveHeight - thickness) * 0.9);
      expect(minClearance).toBeLessThan(Infinity);
    });
  }

  test("interlaced weave spans the full Z range with or without explicit topology", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });
    for (const options of [{ topology }, {}]) {
      const { bounds } = buildKnotMesh3d(geometry, {
        profile: "flat",
        thickness: 4,
        weaveHeight: 5,
        ribbonStroke: { ribbonStyle: "interlaced" },
        ...options,
      });
      expect(bounds!.minZ).toBeCloseTo(-7, 4);
      expect(bounds!.maxZ).toBeCloseTo(7, 4);
    }
  });
});

describe("mesh3d — C0 corner styles & diverse mesh generators", () => {
  test("handles all corner styles (round, sharp, pike, pinched) with solid and double styles cleanly", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const topology = solveKnot(mesh);

    for (const cornerStyle of CORNER_STYLES) {
      const geometry = buildKnotGeometry(mesh, topology, {
        ribbonWidth: 10,
        cornerStyle,
      });
      for (const ribbonStyle of ["solid", "double"] as const) {
        const res = buildKnotMesh3d(geometry, {
          profile: "beveled",
          thickness: 5,
          weaveHeight: 4,
          ribbonStroke: { ribbonStyle, doubleGapRatio: 0.4 },
          topology,
        });
        expect(res.strands.length).toBe(topology.strands.length);
        for (const strand of res.strands) {
          expect(strand.shells).toHaveLength(ribbonStyle === "double" ? 2 : 1);
          for (const shell of strand.shells) {
            assertClosedManifold(shell, 10);
          }
        }
      }
    }
  });

  test("handles per-edge cornerOverrides on a single-strand knot", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 3,
      width: 300,
      height: 200,
      origin: { x: -150, y: -100 },
    });
    const boundaryEdges = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    mesh.setEdgeCornerStyle(boundaryEdges[0]!.id, "sharp");
    mesh.setEdgeCornerStyle(boundaryEdges[1]!.id, "pike");
    mesh.setEdgeCornerStyle(boundaryEdges[2]!.id, "pinched");

    solveSingleStrand(mesh);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      cornerStyle: "round",
    });
    const res = buildKnotMesh3d(geometry, {
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      topology,
    });
    expect(res.strands.length).toBeGreaterThanOrEqual(1);
    for (const s of res.strands) {
      for (const sh of s.shells) {
        assertClosedManifold(sh, 50);
      }
    }
  });

  test("builds watertight 2-manifold shells across polarRing, perspective, hexagonal, Coons, and Catmull-Clark meshes", () => {
    const polar = generatePolarRingMesh({
      rings: 2,
      sectors: 6,
      innerRadius: 40,
      outerRadius: 140,
    });
    const perspective = generatePerspectiveMesh({
      rows: 3,
      cols: 3,
      width: 240,
      height: 240,
      topScale: 0.45,
    });
    const hexagonal = generateHexagonalMesh({
      rows: 2,
      cols: 2,
      radius: 50,
    });
    const coonsControls = createCoonsPatchPreset("wave");
    const coons = generateCoonsPatchMesh({
      rows: 2,
      cols: 2,
      controls: coonsControls,
    });
    const catmull = subdivideCatmullClark(
      generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 }),
    );

    for (const mesh of [polar, perspective, hexagonal, coons, catmull]) {
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        ribbonWidth: 8,
        cornerStyle: "round",
      });
      const res = buildKnotMesh3d(geometry, {
        profile: "tube",
        thickness: 5,
        weaveHeight: 4,
        quality: "draft",
        topology,
      });
      expect(res.strands.length).toBe(topology.strands.length);
      for (const s of res.strands) {
        for (const sh of s.shells) {
          assertClosedManifold(sh, 1);
        }
      }
    }
  });

  test("preserves scale invariance across 0.01x and 100x meshes", () => {
    for (const scaleFactor of [0.01, 100]) {
      const mesh = generateMatrixMesh({
        rows: 2,
        cols: 2,
        width: 200 * scaleFactor,
        height: 200 * scaleFactor,
        origin: { x: -100 * scaleFactor, y: -100 * scaleFactor },
      });
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, {
        ribbonWidth: 10 * scaleFactor,
        crossingGap: 4 * scaleFactor,
        cornerStyle: "sharp",
      });
      const res = buildKnotMesh3d(geometry, {
        profile: "flat",
        thickness: 6 * scaleFactor,
        weaveHeight: 5 * scaleFactor,
        quality: "draft",
        topology,
      });
      expect(res.strands.length).toBe(topology.strands.length);
      for (const s of res.strands) {
        for (const sh of s.shells) {
          assertClosedManifold(sh, 0);
        }
      }
    }
  });
});

describe("mesh3d — watertight baseplates (none, rectangle, circle, silhouette)", () => {
  test("rectangle and circle baseplates are closed 2-manifold prisms seated cleanly under knot bottoms", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 3,
      width: 300,
      height: 200,
      origin: { x: -150, y: -100 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });

    const knotOnly = buildKnotMesh3d(geometry, {
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "none",
      topology,
    });
    expect(knotOnly.baseplate).toBeNull();
    const kb = knotOnly.bounds!;

    const margin = 12;
    const plateThick = 4;

    const rectRes = buildKnotMesh3d(geometry, {
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "rectangle",
      baseplateThickness: plateThick,
      baseplateMargin: margin,
      topology,
    });
    expect(rectRes.baseplate).not.toBeNull();
    const rectPlate = rectRes.baseplate!;
    assertClosedManifold(rectPlate, 100);
    expect(rectPlate.bounds.maxZ).toBeCloseTo(kb.minZ, 4);
    expect(rectPlate.bounds.minZ).toBeCloseTo(kb.minZ - plateThick, 4);
    expect(rectPlate.bounds.minX).toBeCloseTo(kb.minX - margin, 3);
    expect(rectPlate.bounds.maxX).toBeCloseTo(kb.maxX + margin, 3);
    expect(rectPlate.bounds.minY).toBeCloseTo(kb.minY - margin, 3);
    expect(rectPlate.bounds.maxY).toBeCloseTo(kb.maxY + margin, 3);
    expect(rectRes.bounds!.minZ).toBeCloseTo(kb.minZ - plateThick, 4);
    expect(rectRes.bounds!.maxZ).toBeCloseTo(kb.maxZ, 4);

    const circleRes = buildKnotMesh3d(geometry, {
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "circle",
      baseplateThickness: plateThick,
      baseplateMargin: margin,
      topology,
    });
    expect(circleRes.baseplate).not.toBeNull();
    const circlePlate = circleRes.baseplate!;
    assertClosedManifold(circlePlate, 100);
    expect(circlePlate.bounds.maxZ).toBeCloseTo(kb.minZ, 4);
    expect(circlePlate.bounds.minZ).toBeCloseTo(kb.minZ - plateThick, 4);
    const cx = (kb.minX + kb.maxX) * 0.5;
    const cy = (kb.minY + kb.maxY) * 0.5;
    const plateRadius = (circlePlate.bounds.maxX - circlePlate.bounds.minX) * 0.5;
    for (const s of circleRes.strands) {
      for (const sh of s.shells) {
        for (let i = 0; i < sh.positions.length; i += 3) {
          const r = Math.hypot(sh.positions[i]! - cx, sh.positions[i + 1]! - cy);
          expect(r).toBeLessThanOrEqual(plateRadius - margin + 0.1);
        }
      }
    }
  });

  test("silhouette baseplate triangulates polygons with holes into a closed 2-manifold prism", () => {
    const polar = generatePolarRingMesh({
      rings: 2,
      sectors: 8,
      innerRadius: 60,
      outerRadius: 160,
    });
    const topology = solveKnot(polar);
    const geometry = buildKnotGeometry(polar, topology, { ribbonWidth: 10 });

    const tightRes = buildKnotMesh3d(geometry, {
      profile: "beveled",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "silhouette",
      baseplateThickness: 4,
      baseplateMargin: 2,
      quality: "draft",
      topology,
    });
    const wideRes = buildKnotMesh3d(geometry, {
      profile: "beveled",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "silhouette",
      baseplateThickness: 4,
      baseplateMargin: 12,
      quality: "draft",
      topology,
    });

    expect(tightRes.baseplate).not.toBeNull();
    expect(wideRes.baseplate).not.toBeNull();
    const tightPlate = tightRes.baseplate!;
    const widePlate = wideRes.baseplate!;

    assertClosedManifold(tightPlate, 100);
    assertClosedManifold(widePlate, 100);

    const knotMinZ = Math.min(...tightRes.strands.flatMap((s) => s.shells.map((sh) => sh.bounds.minZ)));
    expect(tightPlate.bounds.maxZ).toBeCloseTo(knotMinZ, 4);
    expect(tightPlate.bounds.minZ).toBeCloseTo(knotMinZ - 4, 4);

    // Expanding margin increases baseplate volume
    expect(computeTriangleMeshSignedVolume(widePlate)).toBeGreaterThan(
      computeTriangleMeshSignedVolume(tightPlate),
    );

    // Central polar hole at (0, 0) must remain open (no top cap triangle contains (0, 0))
    const { positions, indices } = tightPlate;
    let containsOrigin = false;
    for (let t = 0; t < indices.length; t += 3) {
      const i0 = indices[t]! * 3;
      const i1 = indices[t + 1]! * 3;
      const i2 = indices[t + 2]! * 3;
      if (
        Math.abs(positions[i0 + 2]! - tightPlate.bounds.maxZ) > 1e-3 ||
        Math.abs(positions[i1 + 2]! - tightPlate.bounds.maxZ) > 1e-3 ||
        Math.abs(positions[i2 + 2]! - tightPlate.bounds.maxZ) > 1e-3
      ) {
        continue;
      }
      const x0 = positions[i0]!, y0 = positions[i0 + 1]!;
      const x1 = positions[i1]!, y1 = positions[i1 + 1]!;
      const x2 = positions[i2]!, y2 = positions[i2 + 1]!;
      const c0 = x0 * y1 - y0 * x1;
      const c1 = x1 * y2 - y1 * x2;
      const c2 = x2 * y0 - y2 * x0;
      if ((c0 >= 0 && c1 >= 0 && c2 >= 0) || (c0 <= 0 && c1 <= 0 && c2 <= 0)) {
        containsOrigin = true;
        break;
      }
    }
    expect(containsOrigin).toBe(false);
  });

  test("silhouette baseplate handles multi-island disconnected knots as a single closed 2-manifold mesh", () => {
    const mesh = new HalfEdgeMesh();
    // Two disjoint 1x1 squares
    const a0 = mesh.addVertex({ x: -120, y: -20 }).id;
    const a1 = mesh.addVertex({ x: -80, y: -20 }).id;
    const a2 = mesh.addVertex({ x: -80, y: 20 }).id;
    const a3 = mesh.addVertex({ x: -120, y: 20 }).id;
    mesh.addFace([a0, a1, a2, a3]);

    const b0 = mesh.addVertex({ x: 80, y: -20 }).id;
    const b1 = mesh.addVertex({ x: 120, y: -20 }).id;
    const b2 = mesh.addVertex({ x: 120, y: 20 }).id;
    const b3 = mesh.addVertex({ x: 80, y: 20 }).id;
    mesh.addFace([b0, b1, b2, b3]);

    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 8 });
    const res = buildKnotMesh3d(geometry, {
      profile: "flat",
      thickness: 4,
      baseplate: "silhouette",
      baseplateThickness: 3,
      baseplateMargin: 4,
      topology,
    });
    expect(res.baseplate).not.toBeNull();
    assertClosedManifold(res.baseplate!, 100);
  });

  test("silhouette baseplate is manifold across matrix, perspective, hexagonal, and Coons meshes", () => {
    const meshes = [
      generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300, origin: { x: -200, y: -150 } }),
      generatePerspectiveMesh({ rows: 2, cols: 2, width: 200, height: 200, topScale: 0.5 }),
      generateHexagonalMesh({ rows: 2, cols: 2, radius: 50 }),
      generateCoonsPatchMesh({ rows: 2, cols: 2, controls: createCoonsPatchPreset("arch") }),
    ];

    for (const mesh of meshes) {
      const topology = solveKnot(mesh);
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 9 });
      const res = buildKnotMesh3d(geometry, {
        profile: "dome",
        thickness: 5,
        weaveHeight: 4,
        baseplate: "silhouette",
        baseplateThickness: 3,
        baseplateMargin: 5,
        quality: "draft",
        topology,
      });
      expect(res.baseplate).not.toBeNull();
      assertClosedManifold(res.baseplate!, 10);
    }
  });
});

describe("mesh3d — vertex corners", () => {
  test("Shield and Sailor's knots sweep to watertight shells with split vertex corners", () => {
    const shield = new HalfEdgeMesh();
    const ids = new Map<string, string>();
    const at = (x: number, y: number): string => {
      const key = `${x},${y}`;
      if (!ids.has(key)) {
        ids.set(key, shield.addVertex({ x, y }).id);
      }
      return ids.get(key)!;
    };
    for (const [x, y] of [[100, 0], [0, 100], [100, 100], [200, 100], [100, 200]] as const) {
      shield.addFace([at(x, y), at(x + 100, y), at(x + 100, y + 100), at(x, y + 100)]);
    }
    for (const e of shield.getEdges()) {
      if (shield.getEdgeEndpoints(e.id).every((v) => shield.getVertexEdges(v.id).length === 2)) {
        shield.setEdgeCornerStyle(e.id, "arc");
      }
    }
    const sailor = generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200 });

    for (const mesh of [shield, sailor]) {
      const topology = solveKnot(mesh);
      for (const vertexCornerStyle of ["sharp", "pike", "pinched", "bevel"] as const) {
        const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, vertexCornerStyle });
        const res = buildKnotMesh3d(geometry, {
          profile: "flat",
          thickness: 5,
          weaveHeight: 4,
          quality: "draft",
          topology,
        });
        expect(res.strands.length).toBe(topology.strands.length);
        for (const s of res.strands) {
          for (const sh of s.shells) {
            assertClosedManifold(sh, 1);
          }
        }
      }
    }
  });
});

describe("mesh3d — open strands and endCaps", () => {
  test("open strands sweep to watertight outward-facing 2-manifold shells across all profiles, styles, and endCaps", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const cutEdge = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(cutEdge.id, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 4 });

    for (const endCap of ["flat", "round", "square"] as const) {
      for (const profile of EXTRUSION_PROFILES) {
        for (const ribbonStyle of ["solid", "double", "interlaced"] as const) {
          const res = buildKnotMesh3d(geometry, {
            profile,
            thickness: 6,
            weaveHeight: 5,
            quality: "draft",
            baseplate: profile === "flat" && ribbonStyle === "solid" ? "silhouette" : "none",
            ribbonStroke: { ribbonStyle, endCap },
            topology,
          });
          expect(res.strands.length).toBe(topology.strands.length);
          for (const s of res.strands) {
            expect(s.shells.length).toBeGreaterThan(0);
            for (const sh of s.shells) {
              assertClosedManifold(sh, 1);
            }
          }
          if (res.baseplate) {
            assertClosedManifold(res.baseplate, 10);
          }
        }
      }
    }
  });

  test.each(["flat", "round", "square"] as const)("cut interlaced rails with sharp corners never share space: %s caps", (endCap) => {
    const mesh = generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 });
    mesh.setEdgeCut(mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id, true);
    const topology = solveKnot(mesh);
    for (const ribbonWidth of [12, 16, 20]) {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth, cornerStyle: "sharp" });
      const ribbonStroke = { ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin: "miter", endCap } as const;
      const { strands } = buildKnotMesh3d(geometry, { profile: "flat", ribbonStroke, topology });
      expect(findOverlaps(strands.flatMap((s) => s.shells), 0.25)).toEqual([]);
    }
  });

  test("a square cap runs on by half the width, as far as a round one", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    mesh.setEdgeCut(mesh.getEdges()[0]!.id, true);
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });
    const volume = (endCap: "flat" | "round" | "square"): number => {
      const { strands } = buildKnotMesh3d(geometry, { profile: "flat", thickness: 6, ribbonStroke: { endCap }, topology });
      return strands.flatMap((s) => s.shells).reduce((sum, shell) => sum + computeTriangleMeshSignedVolume(shell), 0);
    };
    const openEnds = 2 * topology.strands.filter((s) => !s.closed).length;
    expect(openEnds).toBeGreaterThan(0);
    expect(volume("square") - volume("flat")).toBeCloseTo(openEnds * 5 * 10 * 6, 1);
    expect(volume("round")).toBeLessThan(volume("square"));
  });

  test("interlaced rails stay watertight with every line join", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topology = solveKnot(mesh);
    for (const cornerStyle of ["sharp", "pike", "pinched"] as const) {
      const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 14, cornerStyle });
      for (const cornerJoin of CORNER_JOINS) {
        const ribbonStroke = { ribbonStyle: "interlaced", cornerJoin } as const;
        const { strands, baseplate } = buildKnotMesh3d(geometry, { profile: "flat", baseplate: "silhouette", ribbonStroke, topology });
        for (const shell of strands.flatMap((s) => s.shells)) assertClosedManifold(shell, 1);
        assertClosedManifold(baseplate!, 10);
      }
    }
  });

  test.each(["round", "sharp"] as const)("cut straight interlaced rails never share space at Fit Width: %s corners", (cornerStyle) => {
    const mesh = generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 });
    mesh.setEdgeCut(mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id, true);
    const topology = solveKnot(mesh);
    const style = { strandStyle: "straight", cornerStyle } as const;
    const ribbonWidth = fitRibbonWidth(mesh, topology, style).ribbonWidth!;
    const geometry = buildKnotGeometry(mesh, topology, { ...style, ribbonWidth });
    const ribbonStroke = { ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin: "miter" } as const;
    const { strands } = buildKnotMesh3d(geometry, { profile: "flat", ribbonStroke, topology });
    expect(findOverlaps(strands.flatMap((s) => s.shells), 0.25)).toEqual([]);
  });
});
