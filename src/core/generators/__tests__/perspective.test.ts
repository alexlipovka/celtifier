import { describe, expect, test } from "bun:test";
import { isConvexPolygon, signedArea } from "../../math/index.ts";
import { generateMatrixMesh, generatePerspectiveMesh } from "../index.ts";

describe("generatePerspectiveMesh", () => {
  test("creates foreshortened tapered manifold quads with exact counts, convexity, and Euler invariant", () => {
    const mesh = generatePerspectiveMesh({
      rows: 3,
      cols: 4,
      width: 440,
      height: 340,
      margin: 20,
      topScale: 0.4,
      origin: { x: 10, y: 20 },
    });

    // V = (3+1)*(4+1) = 20, F = 12, E = 31
    expect(mesh.getVertices()).toHaveLength(20);
    expect(mesh.getFaces()).toHaveLength(12);
    expect(mesh.getEdges()).toHaveLength(31);
    expect(mesh.getHalfEdges()).toHaveLength(62);

    const V = mesh.getVertices().length;
    const E = mesh.getEdges().length;
    const F = mesh.getFaces().length;
    expect(V - E + F).toBe(1);

    // Every face is strictly convex with positive CCW area
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(4);
      expect(isConvexPolygon(verts)).toBe(true);
      expect(signedArea(verts)).toBeGreaterThan(0);
    }

    // Check top edge span vs bottom edge span (innerWidth = 400, innerHeight = 300)
    // Top y = 20 + 20 = 40, Bottom y = 40 + 300 = 340
    const verts = mesh.getVertices();
    const topVerts = verts.filter((v) => Math.abs(v.y - 40) < 1e-9);
    const bottomVerts = verts.filter((v) => Math.abs(v.y - 340) < 1e-9);
    expect(topVerts).toHaveLength(5);
    expect(bottomVerts).toHaveLength(5);

    const topSpan =
      Math.max(...topVerts.map((v) => v.x)) - Math.min(...topVerts.map((v) => v.x));
    const bottomSpan =
      Math.max(...bottomVerts.map((v) => v.x)) - Math.min(...bottomVerts.map((v) => v.x));
    expect(topSpan).toBeCloseTo(400 * 0.4, 9);
    expect(bottomSpan).toBeCloseTo(400, 9);

    // Check foreshortening: unique sorted y-levels show smaller row height near top, larger near bottom
    const yLevels = [...new Set(verts.map((v) => Number(v.y.toFixed(9))))].sort((a, b) => a - b);
    expect(yLevels).toHaveLength(4);
    const topRowHeight = yLevels[1]! - yLevels[0]!;
    const midRowHeight = yLevels[2]! - yLevels[1]!;
    const botRowHeight = yLevels[3]! - yLevels[2]!;
    expect(topRowHeight).toBeLessThan(midRowHeight);
    expect(midRowHeight).toBeLessThan(botRowHeight);

    // No coincident duplicate vertices
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        const a = verts[i]!;
        const b = verts[j]!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1e-6);
      }
    }
  });

  test("topScale = 1 produces a uniform rectangular grid matching matrix dimensions", () => {
    const persp = generatePerspectiveMesh({
      rows: 2,
      cols: 3,
      width: 300,
      height: 200,
      topScale: 1,
    });
    const matrix = generateMatrixMesh({
      rows: 2,
      cols: 3,
      width: 300,
      height: 200,
    });

    expect(persp.getVertices().map((v) => ({ x: v.x, y: v.y }))).toEqual(
      matrix.getVertices().map((v) => ({ x: v.x, y: v.y })),
    );
  });

  test("validates topScale in (0, 1], counts, dimensions, margin, and origin", () => {
    expect(() => generatePerspectiveMesh({ rows: 0, cols: 2 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 0 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 1.5, cols: 2 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 2, topScale: 0 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 2, topScale: -0.2 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 2, topScale: 1.01 })).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 2, topScale: Number.NaN })).toThrow();
    expect(() =>
      generatePerspectiveMesh({ rows: 2, cols: 2, topScale: Number.POSITIVE_INFINITY }),
    ).toThrow();
    expect(() => generatePerspectiveMesh({ rows: 2, cols: 2, width: 100, margin: 50 })).toThrow();
    expect(() =>
      generatePerspectiveMesh({ rows: 2, cols: 2, origin: { x: Number.NaN, y: 0 } }),
    ).toThrow();
  });
});
