import { describe, expect, test } from "bun:test";
import * as coreExports from "../../index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { buildKnotMesh3d } from "../../mesh3d/index.ts";
import { buildKnotGeometry } from "../../ribbon/index.ts";
import { DEFAULT_STL_TARGET_WIDTH_MM, exportToBinaryStl } from "../index.ts";

interface ParsedStl {
  readonly header: string;
  readonly triangleCount: number;
  readonly bounds: {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  };
  readonly signedVolume: number;
  readonly positionalEdgeMismatches: number;
  readonly badNormals: number;
  readonly zeroAreaTriangles: number;
}

function parseAndVerifyBinaryStl(bytes: Uint8Array): ParsedStl {
  expect(bytes.byteLength).toBeGreaterThanOrEqual(84);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = new TextDecoder().decode(bytes.subarray(0, 80)).replace(/\0+$/, "");
  const triangleCount = view.getUint32(80, true);
  expect(bytes.byteLength).toBe(84 + 50 * triangleCount);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let signedVolume6 = 0;
  let badNormals = 0;
  let zeroAreaTriangles = 0;

  const edgeCounts = new Map<string, number>();
  const keyPt = (x: number, y: number, z: number): string =>
    `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;

  let off = 84;
  for (let t = 0; t < triangleCount; t++) {
    const nx = view.getFloat32(off, true);
    const ny = view.getFloat32(off + 4, true);
    const nz = view.getFloat32(off + 8, true);

    const x0 = view.getFloat32(off + 12, true);
    const y0 = view.getFloat32(off + 16, true);
    const z0 = view.getFloat32(off + 20, true);
    const x1 = view.getFloat32(off + 24, true);
    const y1 = view.getFloat32(off + 28, true);
    const z1 = view.getFloat32(off + 32, true);
    const x2 = view.getFloat32(off + 36, true);
    const y2 = view.getFloat32(off + 40, true);
    const z2 = view.getFloat32(off + 44, true);
    const attr = view.getUint16(off + 48, true);
    expect(attr).toBe(0);
    off += 50;

    for (const val of [nx, ny, nz, x0, y0, z0, x1, y1, z1, x2, y2, z2]) {
      expect(Number.isFinite(val)).toBe(true);
    }

    for (const [x, y, z] of [
      [x0, y0, z0],
      [x1, y1, z1],
      [x2, y2, z2],
    ] as const) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }

    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const area2 = Math.hypot(cx, cy, cz);
    if (area2 <= 0) {
      zeroAreaTriangles++;
    } else {
      const nLen = Math.hypot(nx, ny, nz);
      const dotAlign = (cx * nx + cy * ny + cz * nz) / area2;
      if (Math.abs(nLen - 1) > 1e-3 || dotAlign < 0.999) {
        badNormals++;
      }
    }

    signedVolume6 +=
      x0 * (y1 * z2 - z1 * y2) -
      y0 * (x1 * z2 - z1 * x2) +
      z0 * (x1 * y2 - y1 * x2);

    const k0 = keyPt(x0, y0, z0);
    const k1 = keyPt(x1, y1, z1);
    const k2 = keyPt(x2, y2, z2);
    for (const [a, b] of [
      [k0, k1],
      [k1, k2],
      [k2, k0],
    ] as const) {
      const k = `${a}->${b}`;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }

  let positionalEdgeMismatches = 0;
  for (const [k, count] of edgeCounts.entries()) {
    const sep = k.indexOf("->");
    const a = k.slice(0, sep);
    const b = k.slice(sep + 2);
    if (count !== 1 || edgeCounts.get(`${b}->${a}`) !== 1) {
      positionalEdgeMismatches++;
    }
  }

  return {
    header,
    triangleCount,
    bounds: { minX, minY, minZ, maxX, maxY, maxZ },
    signedVolume: signedVolume6 / 6,
    positionalEdgeMismatches,
    badNormals,
    zeroAreaTriangles,
  };
}

describe("exportToBinaryStl", () => {
  test("validates targetWidthMm and handles empty KnotMesh3d", () => {
    expect(DEFAULT_STL_TARGET_WIDTH_MM).toBe(100);
    expect(typeof coreExports.exportToBinaryStl).toBe("function");

    const emptyMesh = new HalfEdgeMesh();
    const topology = solveKnot(emptyMesh);
    const geometry = buildKnotGeometry(emptyMesh, topology);
    const mesh3d = buildKnotMesh3d(geometry, { topology });

    expect(() => exportToBinaryStl(mesh3d, { targetWidthMm: 0 })).toThrow();
    expect(() => exportToBinaryStl(mesh3d, { targetWidthMm: -10 })).toThrow();
    expect(() => exportToBinaryStl(mesh3d, { targetWidthMm: Number.NaN })).toThrow();

    const bytes = exportToBinaryStl(mesh3d, { header: "solid custom" });
    expect(bytes.byteLength).toBe(84);
    const parsed = parseAndVerifyBinaryStl(bytes);
    expect(parsed.triangleCount).toBe(0);
    expect(parsed.header.startsWith("solid ")).toBe(false);
  });

  test("serializes valid manifold binary STL with accurate physical targetWidthMm scaling and outward normals", () => {
    const mesh = generateMatrixMesh({
      rows: 3,
      cols: 4,
      width: 400,
      height: 300,
      origin: { x: -200, y: -150 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, { ribbonWidth: 10 });
    const mesh3d = buildKnotMesh3d(geometry, {
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "silhouette",
      baseplateThickness: 4,
      baseplateMargin: 6,
      quality: "draft",
      topology,
    });

    const expectedTris =
      mesh3d.strands.reduce(
        (acc, s) => acc + s.shells.reduce((a, sh) => a + sh.indices.length / 3, 0),
        0,
      ) + (mesh3d.baseplate ? mesh3d.baseplate.indices.length / 3 : 0);

    const targetWidthMm = 120;
    const bytes = exportToBinaryStl(mesh3d, { targetWidthMm });
    const parsed = parseAndVerifyBinaryStl(bytes);

    expect(parsed.header.toLowerCase().startsWith("solid ")).toBe(false);
    expect(parsed.triangleCount).toBe(expectedTris);
    expect(parsed.zeroAreaTriangles).toBe(0);
    expect(parsed.badNormals).toBe(0);
    expect(parsed.positionalEdgeMismatches).toBe(0);
    expect(parsed.signedVolume).toBeGreaterThan(0);

    // Physical width matches targetWidthMm, grounded at z = 0, centered in XY
    expect(parsed.bounds.maxX - parsed.bounds.minX).toBeCloseTo(targetWidthMm, 3);
    expect(parsed.bounds.minX).toBeCloseTo(-targetWidthMm * 0.5, 3);
    expect(parsed.bounds.maxX).toBeCloseTo(targetWidthMm * 0.5, 3);
    expect(parsed.bounds.minZ).toBeCloseTo(0, 4);

    const srcWidthX = mesh3d.bounds!.maxX - mesh3d.bounds!.minX;
    const srcWidthY = mesh3d.bounds!.maxY - mesh3d.bounds!.minY;
    const srcWidthZ = mesh3d.bounds!.maxZ - mesh3d.bounds!.minZ;
    const expectedScale = targetWidthMm / srcWidthX;
    expect(parsed.bounds.maxY - parsed.bounds.minY).toBeCloseTo(srcWidthY * expectedScale, 3);
    expect(parsed.bounds.maxZ - parsed.bounds.minZ).toBeCloseTo(srcWidthZ * expectedScale, 3);
  });

  test("serializes double-rail knot with rectangle baseplate into a manifold binary STL", () => {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      cornerStyle: "sharp",
    });
    const mesh3d = buildKnotMesh3d(geometry, {
      profile: "beveled",
      thickness: 5,
      weaveHeight: 4,
      baseplate: "rectangle",
      baseplateThickness: 3,
      baseplateMargin: 5,
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.4 },
      topology,
    });

    const bytes = exportToBinaryStl(mesh3d, { targetWidthMm: 80 });
    const parsed = parseAndVerifyBinaryStl(bytes);
    expect(parsed.triangleCount).toBeGreaterThan(0);
    expect(parsed.zeroAreaTriangles).toBe(0);
    expect(parsed.badNormals).toBe(0);
    expect(parsed.positionalEdgeMismatches).toBe(0);
    expect(parsed.signedVolume).toBeGreaterThan(0);
    expect(parsed.bounds.maxX - parsed.bounds.minX).toBeCloseTo(80, 3);
  });
});
