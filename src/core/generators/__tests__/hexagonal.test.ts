import { describe, expect, test } from "bun:test";
import { dist, isConvexPolygon, signedArea } from "../../math/index.ts";
import { generateHexagonalMesh } from "../index.ts";

describe("generateHexagonalMesh", () => {
  test("creates a 1x1 regular hexagon with exact side lengths and area", () => {
    const radius = 30;
    const mesh = generateHexagonalMesh({ rows: 1, cols: 1, radius, origin: { x: 10, y: 20 } });

    expect(mesh.getVertices()).toHaveLength(6);
    expect(mesh.getEdges()).toHaveLength(6);
    expect(mesh.getFaces()).toHaveLength(1);
    expect(mesh.getEdges().every((e) => mesh.isBoundaryEdge(e.id))).toBe(true);

    const face = mesh.getFaces()[0]!;
    const verts = mesh.getFaceVertices(face.id);
    expect(verts).toHaveLength(6);
    expect(isConvexPolygon(verts)).toBe(true);
    expect(signedArea(verts)).toBeCloseTo((3 * Math.sqrt(3) * radius * radius) / 2, 9);

    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(dist(a, b)).toBeCloseTo(radius, 9);
    }
  });

  test("creates a rows x cols manifold hexagonal patch with shared edges, exact counts, and Euler invariant", () => {
    const rows = 3;
    const cols = 4;
    const radius = 25;
    const mesh = generateHexagonalMesh({ rows, cols, radius });

    // For odd-r rows x cols hex patch:
    // F = r*c = 12
    // E = 3*r*c + 2*r + 2*c - 1 = 36 + 6 + 8 - 1 = 49
    // V = 2*r*c + 2*r + 2*c = 24 + 6 + 8 = 38
    const expectedF = rows * cols;
    const expectedE = 3 * rows * cols + 2 * rows + 2 * cols - 1;
    const expectedV = 2 * rows * cols + 2 * rows + 2 * cols;

    expect(mesh.getFaces()).toHaveLength(expectedF);
    expect(mesh.getEdges()).toHaveLength(expectedE);
    expect(mesh.getVertices()).toHaveLength(expectedV);
    expect(mesh.getHalfEdges()).toHaveLength(2 * expectedE);

    const V = mesh.getVertices().length;
    const E = mesh.getEdges().length;
    const F = mesh.getFaces().length;
    expect(V - E + F).toBe(1);

    // Verify shared interior edges exist: 6*F - E = 72 - 49 = 23 interior edges
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges).toHaveLength(6 * expectedF - expectedE);

    // Manifold half-edge pointers are consistent
    for (const he of mesh.getHalfEdges()) {
      expect(mesh.getHalfEdge(he.twin)?.twin).toBe(he.id);
      expect(mesh.getHalfEdge(he.next)?.prev).toBe(he.id);
      expect(mesh.getHalfEdge(he.prev)?.next).toBe(he.id);
    }

    // Every face is a regular 6-gon of side `radius`
    const expectedArea = (3 * Math.sqrt(3) * radius * radius) / 2;
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(6);
      expect(isConvexPolygon(verts)).toBe(true);
      expect(signedArea(verts)).toBeCloseTo(expectedArea, 9);
    }

    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(dist(a, b)).toBeCloseTo(radius, 9);
    }

    // No coincident duplicate vertices
    const verts = mesh.getVertices();
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        const a = verts[i]!;
        const b = verts[j]!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1e-6);
      }
    }
  });

  test("validates rows, cols, radius, and origin", () => {
    expect(() => generateHexagonalMesh({ rows: 0, cols: 2 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 2, cols: 0 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: -1, cols: 2 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 1.2, cols: 2 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 2, cols: Number.NaN })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 2, cols: 2, radius: 0 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 2, cols: 2, radius: -15 })).toThrow();
    expect(() => generateHexagonalMesh({ rows: 2, cols: 2, radius: Number.POSITIVE_INFINITY })).toThrow();
    expect(() =>
      generateHexagonalMesh({ rows: 2, cols: 2, origin: { x: Number.NaN, y: 0 } }),
    ).toThrow();
  });
});
