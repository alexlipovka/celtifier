import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh } from "../index.ts";

function interiorEdgeId(mesh: HalfEdgeMesh): string {
  return mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!.id;
}

function boundaryEdgeId(mesh: HalfEdgeMesh): string {
  return mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id;
}

describe("HalfEdgeMesh — per-edge corner overrides", () => {
  test("boundary edges accept, report, and clear a corner override", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const edgeId = boundaryEdgeId(mesh);

    expect(mesh.getEdgeCornerStyle(edgeId)).toBeUndefined();
    mesh.setEdgeCornerStyle(edgeId, "pinched");
    expect(mesh.getEdgeCornerStyle(edgeId)).toBe("pinched");
    mesh.clearEdgeCornerStyle(edgeId);
    expect(mesh.getEdgeCornerStyle(edgeId)).toBeUndefined();
  });

  test("interior edges accept an override only while they are walls", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const edgeId = interiorEdgeId(mesh);

    expect(() => mesh.setEdgeCornerStyle(edgeId, "sharp")).toThrow(/wall/);
    mesh.setEdgeState(edgeId, "wall");
    mesh.setEdgeCornerStyle(edgeId, "sharp");
    expect(mesh.getEdgeCornerStyle(edgeId)).toBe("sharp");
  });

  test("switching an interior wall to cross or straight clears its override", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const edgeId = interiorEdgeId(mesh);

    mesh.setEdgeState(edgeId, "wall");
    mesh.setEdgeCornerStyle(edgeId, "pike");
    mesh.setEdgeState(edgeId, "wall");
    expect(mesh.getEdgeCornerStyle(edgeId)).toBe("pike");
    mesh.setEdgeState(edgeId, "straight");
    expect(mesh.getEdgeCornerStyle(edgeId)).toBeUndefined();

    mesh.setEdgeState(edgeId, "wall");
    mesh.setEdgeCornerStyle(edgeId, "pike");
    expect(mesh.toggleEdgeState(edgeId)).toBe("cross");
    expect(mesh.getEdgeCornerStyle(edgeId)).toBeUndefined();
  });

  test("a boundary override is dropped when a new face turns the edge into an interior cross edge", () => {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex({ x: 0, y: 0 }).id;
    const b = mesh.addVertex({ x: 100, y: 0 }).id;
    const c = mesh.addVertex({ x: 100, y: 100 }).id;
    const d = mesh.addVertex({ x: 0, y: 100 }).id;
    const e = mesh.addVertex({ x: 200, y: 0 }).id;
    const f = mesh.addVertex({ x: 200, y: 100 }).id;
    mesh.addFace([a, b, c, d]);
    const shared = mesh.findEdgeBetween(b, c)!.id;
    mesh.setEdgeCornerStyle(shared, "sharp");

    mesh.addFace([b, e, f, c]);
    expect(mesh.getEffectiveEdgeState(shared)).toBe("cross");
    expect(mesh.getEdgeCornerStyle(shared)).toBeUndefined();
  });

  test("an interior wall override survives when deleting a face makes it a boundary", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const edgeId = interiorEdgeId(mesh);
    mesh.setEdgeState(edgeId, "wall");
    mesh.setEdgeCornerStyle(edgeId, "round");

    mesh.deleteFace(mesh.getFaces()[0]!.id);
    expect(mesh.getEdgeCornerStyle(edgeId)).toBe("round");
  });

  test("rejects unknown corner styles and unknown edges", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const edgeId = boundaryEdgeId(mesh);
    expect(() => mesh.setEdgeCornerStyle(edgeId, "bevel" as "round")).toThrow(/cornerStyle/);
    expect(() => mesh.setEdgeCornerStyle("nope", "round")).toThrow(/Unknown edge/);
  });
});
