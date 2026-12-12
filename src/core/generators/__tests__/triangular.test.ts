import { describe, expect, test } from "bun:test";
import { solveKnot } from "../../knot/index.ts";
import { dist, isConvexPolygon, signedArea } from "../../math/index.ts";
import { subdivideCatmullClark } from "../../mesh/index.ts";
import { generateTriangularMesh } from "../triangular.ts";

describe("generateTriangularMesh", () => {
  test("creates 2 * rows * cols strictly convex equilateral triangles with sideLength and origin", () => {
    const rows = 3;
    const cols = 4;
    const sideLength = 40;
    const origin = { x: 15, y: -25 };
    const mesh = generateTriangularMesh({ rows, cols, sideLength, origin });

    const expectedV = (rows + 1) * (cols + 1);
    const expectedF = 2 * rows * cols;
    const expectedE = 3 * rows * cols + rows + cols;

    expect(mesh.getVertices()).toHaveLength(expectedV);
    expect(mesh.getFaces()).toHaveLength(expectedF);
    expect(mesh.getEdges()).toHaveLength(expectedE);
    expect(mesh.getHalfEdges()).toHaveLength(2 * expectedE);
    expect(expectedV - expectedE + expectedF).toBe(1);

    // Every edge has length equal to sideLength
    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(dist(a, b)).toBeCloseTo(sideLength, 9);
    }

    // Every face is a strictly convex equilateral triangle
    const expectedArea = (Math.sqrt(3) / 4) * sideLength * sideLength;
    for (const face of mesh.getFaces()) {
      const verts = mesh.getFaceVertices(face.id);
      expect(verts).toHaveLength(3);
      expect(isConvexPolygon(verts)).toBe(true);
      expect(signedArea(verts)).toBeCloseTo(expectedArea, 9);
    }

    // Manifold half-edge pointers are consistent
    for (const he of mesh.getHalfEdges()) {
      expect(mesh.getHalfEdge(he.twin)?.twin).toBe(he.id);
      expect(mesh.getHalfEdge(he.next)?.prev).toBe(he.id);
      expect(mesh.getHalfEdge(he.prev)?.next).toBe(he.id);
    }

    // Respects origin: row 0 col 0 is at origin, odd row 1 is shifted right by 0.5 * sideLength
    const h = (Math.sqrt(3) / 2) * sideLength;
    const verts = mesh.getVertices();
    const minX = Math.min(...verts.map((v) => v.x));
    const maxX = Math.max(...verts.map((v) => v.x));
    const minY = Math.min(...verts.map((v) => v.y));
    const maxY = Math.max(...verts.map((v) => v.y));
    expect(minX).toBeCloseTo(origin.x, 9);
    expect(maxX).toBeCloseTo(origin.x + (cols + 0.5) * sideLength, 9);
    expect(minY).toBeCloseTo(origin.y, 9);
    expect(maxY).toBeCloseTo(origin.y + rows * h, 9);
  });

  test("uses default sideLength 50 and origin (0, 0) when omitted", () => {
    const mesh = generateTriangularMesh({ rows: 1, cols: 1 });

    expect(mesh.getVertices()).toHaveLength(4);
    expect(mesh.getFaces()).toHaveLength(2);
    expect(mesh.getEdges()).toHaveLength(5);

    const verts = mesh.getVertices();
    expect(Math.min(...verts.map((v) => v.x))).toBeCloseTo(0, 9);
    expect(Math.min(...verts.map((v) => v.y))).toBeCloseTo(0, 9);
    for (const edge of mesh.getEdges()) {
      const [a, b] = mesh.getEdgeEndpoints(edge.id);
      expect(dist(a, b)).toBeCloseTo(50, 9);
    }
  });

  test("solves cleanly with solveKnot and subdivides with subdivideCatmullClark", () => {
    const mesh = generateTriangularMesh({ rows: 3, cols: 4 });
    expect(mesh.getFaces()).toHaveLength(24);

    const topology = solveKnot(mesh);
    expect(topology.crossings).toHaveLength(29);
    expect(topology.strands).toHaveLength(1);
    expect(topology.loopCount).toBe(1);

    const subdivided = subdivideCatmullClark(mesh);
    expect(subdivided.getFaces()).toHaveLength(72);
    for (const face of subdivided.getFaces()) {
      const verts = subdivided.getFaceVertices(face.id);
      expect(verts).toHaveLength(4);
      expect(isConvexPolygon(verts)).toBe(true);
    }
  });

  test("validates rows, cols, sideLength, and origin", () => {
    expect(() => generateTriangularMesh({ rows: 0, cols: 2 })).toThrow();
    expect(() => generateTriangularMesh({ rows: 2, cols: 0 })).toThrow();
    expect(() => generateTriangularMesh({ rows: -1, cols: 2 })).toThrow();
    expect(() => generateTriangularMesh({ rows: 1.5, cols: 2 })).toThrow();
    expect(() => generateTriangularMesh({ rows: 2, cols: Number.NaN })).toThrow();
    expect(() => generateTriangularMesh({ rows: 2, cols: 2, sideLength: 0 })).toThrow();
    expect(() => generateTriangularMesh({ rows: 2, cols: 2, sideLength: -10 })).toThrow();
    expect(() =>
      generateTriangularMesh({ rows: 2, cols: 2, sideLength: Number.POSITIVE_INFINITY }),
    ).toThrow();
    expect(() =>
      generateTriangularMesh({ rows: 2, cols: 2, origin: { x: Number.NaN, y: 0 } }),
    ).toThrow();
    expect(() =>
      generateTriangularMesh({ rows: 2, cols: 2, origin: { x: 0, y: Number.NEGATIVE_INFINITY } }),
    ).toThrow();
  });
});
