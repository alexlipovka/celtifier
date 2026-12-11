import { expect } from "bun:test";
import { ClipType, Clipper64, FillRule, PathType } from "clipper2-ts";
import { computeTriangleMeshSignedVolume, isSelfIntersectingPolygon, signedArea } from "../index.ts";
import type { FabricationPolygon, TriangleMesh } from "../index.ts";

export function assertValidFabricationPolygons(polys: readonly FabricationPolygon[]): void {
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

export function polygonPairOverlapArea(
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

export function assertStrictClosedManifold(mesh: TriangleMesh): void {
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

export function assertValidBinaryStl(stl: Uint8Array, expectedWidthMm: number): void {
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
