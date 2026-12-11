import { describe, expect, test } from "bun:test";
import { signedArea } from "../../math/index.ts";
import { generateMatrixMesh } from "../index.ts";

describe("generateMatrixMesh", () => {
  test("creates a manifold rows x cols quad grid with shared vertices, exact counts, and Euler invariant", () => {
    const mesh = generateMatrixMesh({
      rows: 3,
      cols: 4,
      width: 440,
      height: 340,
      margin: 20,
      origin: { x: 10, y: 30 },
    });

    // V = (3+1)*(4+1) = 20, F = 3*4 = 12, E = 2*3*4 + 3 + 4 = 31
    expect(mesh.getVertices()).toHaveLength(20);
    expect(mesh.getFaces()).toHaveLength(12);
    expect(mesh.getEdges()).toHaveLength(31);
    expect(mesh.getHalfEdges()).toHaveLength(62);

    // Euler characteristic V - E + F = 1
    const V = mesh.getVertices().length;
    const E = mesh.getEdges().length;
    const F = mesh.getFaces().length;
    expect(V - E + F).toBe(1);

    // Boundary vs interior edges: boundary = 2*(3+4) = 14, interior = 31 - 14 = 17
    const boundaryEdges = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(boundaryEdges).toHaveLength(14);
    expect(interiorEdges).toHaveLength(17);

    // Manifold half-edge pointers are consistent
    for (const he of mesh.getHalfEdges()) {
      expect(mesh.getHalfEdge(he.twin)?.twin).toBe(he.id);
      expect(mesh.getHalfEdge(he.next)?.prev).toBe(he.id);
      expect(mesh.getHalfEdge(he.prev)?.next).toBe(he.id);
    }

    // Every face is a 4-gon with positive CCW area and expected cell dimensions (100 x 100)
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(4);
      expect(signedArea(verts)).toBeCloseTo(100 * 100, 9);
    }

    // Check bounding box matches origin + margin .. origin + width/height - margin: [30, 430] x [50, 350]
    const xs = mesh.getVertices().map((v) => v.x);
    const ys = mesh.getVertices().map((v) => v.y);
    expect(Math.min(...xs)).toBeCloseTo(30, 12);
    expect(Math.max(...xs)).toBeCloseTo(430, 12);
    expect(Math.min(...ys)).toBeCloseTo(50, 12);
    expect(Math.max(...ys)).toBeCloseTo(350, 12);

    // Verify no coincident duplicate vertices exist
    const verts = mesh.getVertices();
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        const a = verts[i]!;
        const b = verts[j]!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1e-6);
      }
    }
  });

  test("supports minimal 1x1 grid with default dimensions and validates invalid options", () => {
    const single = generateMatrixMesh({ rows: 1, cols: 1 });
    expect(single.getVertices()).toHaveLength(4);
    expect(single.getEdges()).toHaveLength(4);
    expect(single.getFaces()).toHaveLength(1);
    expect(single.getEdges().every((e) => single.isBoundaryEdge(e.id))).toBe(true);

    // Invalid counts
    expect(() => generateMatrixMesh({ rows: 0, cols: 2 })).toThrow();
    expect(() => generateMatrixMesh({ rows: -1, cols: 2 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 1.5, cols: 2 })).toThrow();
    expect(() => generateMatrixMesh({ rows: Number.NaN, cols: 2 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 0 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: -3 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2.2 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: Number.POSITIVE_INFINITY })).toThrow();

    // Invalid dimensions / margin / origin
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, width: 0 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, width: -100 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, width: Number.NaN })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, height: 0 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, height: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, margin: -1 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, margin: Number.NaN })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, width: 100, margin: 50 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, height: 100, margin: 60 })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, origin: { x: Number.NaN, y: 0 } })).toThrow();
    expect(() => generateMatrixMesh({ rows: 2, cols: 2, origin: { x: 0, y: Number.NEGATIVE_INFINITY } })).toThrow();
  });
});
