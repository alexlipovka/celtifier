import { describe, expect, test } from "bun:test";
import { signedArea } from "../../math/index.ts";
import { generatePolarRingMesh } from "../index.ts";

describe("generatePolarRingMesh", () => {
  test("creates an annular manifold mesh with shared vertices modulo sectors and zero Math.round seams", () => {
    const rings = 2;
    const sectors = 6;
    const innerRadius = 25.3;
    const outerRadius = 95.7;
    const center = { x: 100.25, y: -40.5 };

    const mesh = generatePolarRingMesh({
      rings,
      sectors,
      innerRadius,
      outerRadius,
      center,
    });

    // V = (2+1)*6 = 18, F = 2*6 = 12, E = (2*2+1)*6 = 30
    expect(mesh.getVertices()).toHaveLength(18);
    expect(mesh.getFaces()).toHaveLength(12);
    expect(mesh.getEdges()).toHaveLength(30);
    expect(mesh.getHalfEdges()).toHaveLength(60);

    // Annular Euler invariant: V - E + F = 0 (genus 0, 2 boundary components)
    const V = mesh.getVertices().length;
    const E = mesh.getEdges().length;
    const F = mesh.getFaces().length;
    expect(V - E + F).toBe(0);

    // Boundary edges: 2 * sectors = 12; interior edges: 18
    const boundaryEdges = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(boundaryEdges).toHaveLength(2 * sectors);
    expect(interiorEdges).toHaveLength(30 - 2 * sectors);

    // Verify two closed boundary loops (inner and outer) each of length `sectors`
    const boundaryHes = mesh.getHalfEdges().filter((he) => he.face === null);
    expect(boundaryHes).toHaveLength(2 * sectors);
    const visited = new Set<string>();
    const loopLengths: number[] = [];
    for (const start of boundaryHes) {
      if (visited.has(start.id)) continue;
      let len = 0;
      let cur = start;
      while (!visited.has(cur.id)) {
        visited.add(cur.id);
        len++;
        cur = mesh.getHalfEdge(cur.next)!;
      }
      expect(cur.id).toBe(start.id);
      loopLengths.push(len);
    }
    expect(loopLengths).toEqual([sectors, sectors]);

    // Verify exact fractional radii (no Math.round quantization)
    const radii = mesh
      .getVertices()
      .map((v) => Math.hypot(v.x - center.x, v.y - center.y))
      .sort((a, b) => a - b);
    const midRadius = (innerRadius + outerRadius) / 2;
    expect(radii[0]).toBeCloseTo(innerRadius, 12);
    expect(radii[sectors]).toBeCloseTo(midRadius, 12);
    expect(radii[2 * sectors]).toBeCloseTo(outerRadius, 12);

    // Every face is a strictly positive-area quad
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(4);
      expect(signedArea(verts)).toBeGreaterThan(0);
    }

    // No coincident duplicate vertices (no seam duplication at angle 0 / 2pi)
    const verts = mesh.getVertices();
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        const a = verts[i]!;
        const b = verts[j]!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1e-6);
      }
    }
  });

  test("supports minimal rings = 1, sectors = 3 with valid convex faces and seam sharing", () => {
    const mesh = generatePolarRingMesh({ rings: 1, sectors: 3 });
    expect(mesh.getVertices()).toHaveLength(6);
    expect(mesh.getFaces()).toHaveLength(3);
    expect(mesh.getEdges()).toHaveLength(9);
    expect(mesh.getVertices().length - mesh.getEdges().length + mesh.getFaces().length).toBe(0);
  });

  test("rejects invalid rings, sectors < 3, invalid radii, and non-finite center", () => {
    expect(() => generatePolarRingMesh({ rings: 0, sectors: 6 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: -2, sectors: 6 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 1.5, sectors: 6 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: Number.NaN, sectors: 6 })).toThrow();

    expect(() => generatePolarRingMesh({ rings: 2, sectors: 2 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 0 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: -4 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 4.5 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: Number.POSITIVE_INFINITY })).toThrow();

    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 0 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: -10 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: Number.NaN })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, outerRadius: 0 })).toThrow(/outerRadius/);
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, outerRadius: -10 })).toThrow(/outerRadius/);
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 100, outerRadius: 100 })).toThrow();
    expect(() => generatePolarRingMesh({ rings: 2, sectors: 6, innerRadius: 120, outerRadius: 80 })).toThrow();

    expect(() =>
      generatePolarRingMesh({ rings: 2, sectors: 6, center: { x: Number.NaN, y: 0 } }),
    ).toThrow();
    expect(() =>
      generatePolarRingMesh({ rings: 2, sectors: 6, center: { x: 0, y: Number.POSITIVE_INFINITY } }),
    ).toThrow();
  });
});
