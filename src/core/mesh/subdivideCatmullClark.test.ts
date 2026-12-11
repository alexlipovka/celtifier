import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../generators/index.ts";
import { HalfEdgeMesh, subdivideCatmullClark } from "./index.ts";

function unitSquare(): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const ids = [
    mesh.addVertex({ x: 0, y: 0 }).id,
    mesh.addVertex({ x: 100, y: 0 }).id,
    mesh.addVertex({ x: 100, y: 100 }).id,
    mesh.addVertex({ x: 0, y: 100 }).id,
  ];
  mesh.addFace(ids);
  return mesh;
}

function hasVertexAt(mesh: HalfEdgeMesh, x: number, y: number): boolean {
  return mesh.getVertices().some((v) => Math.abs(v.x - x) < 1e-9 && Math.abs(v.y - y) < 1e-9);
}

function edgeAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  const hit = mesh.findNearestEdge({ x, y }, 1e-6);
  if (!hit) {
    throw new Error(`no edge at (${x}, ${y})`);
  }
  return hit.edge.id;
}

describe("subdivideCatmullClark", () => {
  test("splits an n-gon into n quads around the face point", () => {
    const mesh = new HalfEdgeMesh();
    const ids = [
      mesh.addVertex({ x: 0, y: 0 }).id,
      mesh.addVertex({ x: 90, y: 0 }).id,
      mesh.addVertex({ x: 0, y: 90 }).id,
    ];
    mesh.addFace(ids);

    const out = subdivideCatmullClark(mesh);

    expect(out.getFaces()).toHaveLength(3);
    expect(out.getFaces().every((f) => out.getFaceVertices(f.id).length === 4)).toBe(true);
    expect(hasVertexAt(out, 30, 30)).toBe(true);
    expect(mesh.getFaces()).toHaveLength(1);
  });

  test("pinCorners keeps original boundary vertices in place", () => {
    const out = subdivideCatmullClark(unitSquare(), { boundaryMode: "pinCorners" });

    for (const [x, y] of [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
      [50, 0],
      [50, 50],
    ] as const) {
      expect(hasVertexAt(out, x, y)).toBe(true);
    }
    expect(out.getVertices()).toHaveLength(9);
  });

  test("smooth boundary applies the cubic B-spline rule to boundary vertices", () => {
    const out = subdivideCatmullClark(unitSquare(), { boundaryMode: "smooth" });

    // 3/4 * (0,0) + 1/8 * (100,0) + 1/8 * (0,100)
    expect(hasVertexAt(out, 12.5, 12.5)).toBe(true);
    expect(hasVertexAt(out, 87.5, 87.5)).toBe(true);
    expect(hasVertexAt(out, 0, 0)).toBe(false);
  });

  test("moves interior vertices by the Catmull-Clark rule", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const centre = mesh.getVertices().find((v) => v.x === 100 && v.y === 100)!;
    mesh.moveVertex(centre.id, { x: 110, y: 100 });

    const out = subdivideCatmullClark(mesh);

    // F = (102.5, 100), R = (105, 100), P = (110, 100): (F + 2R + P) / 4
    expect(hasVertexAt(out, 105.625, 100)).toBe(true);
    expect(out.getFaces()).toHaveLength(16);
  });

  test("children inherit parent edge states and corner overrides; spokes are cross", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const inner = mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id;
    mesh.setEdgeState(inner, "wall");
    mesh.setEdgeCornerStyle(inner, "pinched");
    const top = mesh.findNearestEdge({ x: 50, y: 0 })!.edge.id;
    mesh.setEdgeCornerStyle(top, "sharp");

    const out = subdivideCatmullClark(mesh);

    for (const y of [25, 75]) {
      const child = edgeAt(out, 100, y);
      expect(out.getEffectiveEdgeState(child)).toBe("wall");
      expect(out.getEdgeCornerStyle(child)).toBe("pinched");
    }
    for (const x of [25, 75]) {
      expect(out.getEdgeCornerStyle(edgeAt(out, x, 0))).toBe("sharp");
    }
    const spoke = edgeAt(out, 50, 25);
    expect(out.getEffectiveEdgeState(spoke)).toBe("cross");
    expect(out.getEdgeCornerStyle(spoke)).toBeUndefined();
  });

  test("inherits straight edge states", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    mesh.setEdgeState(mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id, "straight");

    const out = subdivideCatmullClark(mesh);

    expect(out.getEffectiveEdgeState(edgeAt(out, 100, 25))).toBe("straight");
    expect(out.getEffectiveEdgeState(edgeAt(out, 100, 75))).toBe("straight");
  });

  test("rejects results above the face cap before building", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2 });
    expect(() => subdivideCatmullClark(mesh, { maxFaces: 15 })).toThrow(/16 faces.*15/);
    expect(subdivideCatmullClark(mesh, { maxFaces: 16 }).getFaces()).toHaveLength(16);
  });

  test("default cap is 4000 faces", () => {
    const mesh = generateMatrixMesh({ rows: 32, cols: 32 });
    expect(() => subdivideCatmullClark(mesh)).toThrow(/4096 faces.*4000/);
  });

  test("rejects invalid options", () => {
    const mesh = unitSquare();
    expect(() => subdivideCatmullClark(mesh, { maxFaces: 0 })).toThrow();
    expect(() =>
      subdivideCatmullClark(mesh, { boundaryMode: "bogus" as unknown as "smooth" }),
    ).toThrow();
  });
});
