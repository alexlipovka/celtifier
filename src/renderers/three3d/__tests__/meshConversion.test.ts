import { describe, expect, test } from "bun:test";
import {
  buildKnotGeometry,
  buildKnotMesh3d,
  generateMatrixMesh,
  solveKnot,
} from "../../../core/index.ts";
import {
  computeKnotMeshTransform,
  resolveBaseplateColor,
  triangleMeshToBufferGeometry,
} from "../meshConversion.ts";

describe("three3d meshConversion", () => {
  test("converts TriangleMesh to Y-up BufferGeometry preserving positive signed volume and normals", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 120, height: 80 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology);
    const knot3d = buildKnotMesh3d(geometry, {
      profile: "dome",
      baseplate: "rectangle",
      quality: "draft",
      topology,
    });

    const transform = computeKnotMeshTransform(knot3d.bounds, 100);
    expect(transform.scale).toBeCloseTo(100 / (knot3d.bounds!.maxX - knot3d.bounds!.minX), 6);

    // Smooth indexed geometry for dome
    const strandShell = knot3d.strands[0]!.shells[0]!;
    const smoothGeo = triangleMeshToBufferGeometry(strandShell, transform, false);
    expect(smoothGeo.index).not.toBeNull();
    const pos = smoothGeo.getAttribute("position");
    const norm = smoothGeo.getAttribute("normal");
    expect(pos.count).toBe(strandShell.positions.length / 3);
    expect(norm.count).toBe(pos.count);

    // Verify all positions & normals are finite and minY >= 0
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(pos.getY(i)).toBeGreaterThanOrEqual(-1e-4);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
      expect(nLen).toBeCloseTo(1, 3);
    }

    // Verify signed volume remains positive after Y-up transform + winding flip
    const idx = smoothGeo.index!;
    let vol6 = 0;
    for (let t = 0; t < idx.count; t += 3) {
      const a = idx.getX(t);
      const b = idx.getX(t + 1);
      const c = idx.getX(t + 2);
      const x0 = pos.getX(a), y0 = pos.getY(a), z0 = pos.getZ(a);
      const x1 = pos.getX(b), y1 = pos.getY(b), z1 = pos.getZ(b);
      const x2 = pos.getX(c), y2 = pos.getY(c), z2 = pos.getZ(c);
      vol6 +=
        x0 * (y1 * z2 - z1 * y2) -
        y0 * (x1 * z2 - z1 * x2) +
        z0 * (x1 * y2 - y1 * x2);
    }
    expect(vol6 / 6).toBeGreaterThan(0);

    // Flat non-indexed geometry for baseplate
    const baseGeo = triangleMeshToBufferGeometry(knot3d.baseplate!, transform, true);
    expect(baseGeo.index).toBeNull();
    expect(baseGeo.getAttribute("position").count).toBe(knot3d.baseplate!.indices.length);
    baseGeo.computeBoundingBox();
    expect(baseGeo.boundingBox!.min.y).toBeCloseTo(0, 4);

    smoothGeo.dispose();
    baseGeo.dispose();

    expect(resolveBaseplateColor("light")).toBe("#cbd5e1");
    expect(resolveBaseplateColor("dark")).toBe("#334155");
  });
});
