import { expect } from "bun:test";
import { ClipType, Clipper64, FillRule, PathType } from "clipper2-ts";
import { computeTriangleMeshSignedVolume, isSelfIntersectingPolygon, signedArea } from "../index.ts";
import type { FabricationPolygon, TriangleMesh, Vec2 } from "../index.ts";

const isFinitePoint = ({ x, y }: Vec2): boolean => Number.isFinite(x) && Number.isFinite(y);

export function assertValidFabricationPolygons(polys: readonly FabricationPolygon[]): void {
  expect(polys.length).toBeGreaterThan(0);
  for (const poly of polys) {
    expect(poly.outer.length).toBeGreaterThanOrEqual(3);
    expect(signedArea(poly.outer)).toBeGreaterThan(0);
    expect(isSelfIntersectingPolygon(poly.outer)).toBe(false);
    expect(poly.outer.every(isFinitePoint)).toBe(true);
    for (const hole of poly.holes) {
      expect(hole.length).toBeGreaterThanOrEqual(3);
      expect(signedArea(hole)).toBeLessThan(0);
      expect(isSelfIntersectingPolygon(hole)).toBe(false);
      expect(hole.every(isFinitePoint)).toBe(true);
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

const MAX_REPORTED_DEFECTS = 5;

/** The first few ways `mesh` fails to be a closed manifold. Collected rather than asserted one by one, as `expect` is slow. */
function findManifoldDefects({ positions, indices }: TriangleMesh): string[] {
  const defects: string[] = [];
  const report = (defect: string): void => {
    if (defects.length < MAX_REPORTED_DEFECTS) defects.push(defect);
  };

  const vertexCount = positions.length / 3;
  positions.forEach((value, i) => {
    if (!Number.isFinite(value)) report(`position ${i} is ${value}`);
  });

  const edges = new Set<number>();
  const edgeKey = (from: number, to: number): number => from * vertexCount + to;
  for (let t = 0; t < indices.length; t += 3) {
    const corners = [indices[t]!, indices[t + 1]!, indices[t + 2]!] as const;
    const [a, b, c] = corners;
    if (corners.some((v) => !(v >= 0 && v < vertexCount)) || a === b || b === c || c === a) {
      report(`triangle ${t / 3} has corners ${corners.join(", ")}`);
      continue;
    }
    const at = (v: number, axis: number): number => positions[v * 3 + axis]!;
    const [ux, uy, uz] = [at(b, 0) - at(a, 0), at(b, 1) - at(a, 1), at(b, 2) - at(a, 2)];
    const [vx, vy, vz] = [at(c, 0) - at(a, 0), at(c, 1) - at(a, 1), at(c, 2) - at(a, 2)];
    if (!(Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 0)) {
      report(`triangle ${t / 3} has no area`);
    }
    for (const key of [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)]) {
      if (edges.has(key)) report(`edge ${Math.floor(key / vertexCount)}-${key % vertexCount} is used twice in one direction`);
      edges.add(key);
    }
  }
  for (const key of edges) {
    const from = Math.floor(key / vertexCount);
    const to = key % vertexCount;
    if (!edges.has(edgeKey(to, from))) report(`edge ${from}-${to} is open`);
  }
  return defects;
}

export function assertStrictClosedManifold(mesh: TriangleMesh): void {
  expect(mesh.positions.length % 3).toBe(0);
  expect(mesh.indices.length % 3).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(findManifoldDefects(mesh)).toEqual([]);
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
