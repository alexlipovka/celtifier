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

  test("arc edge override is allowed on boundary edges and rejected on interior walls", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const boundary = boundaryEdgeId(mesh);
    const interior = interiorEdgeId(mesh);

    mesh.setEdgeCornerStyle(boundary, "arc");
    expect(mesh.getEdgeCornerStyle(boundary)).toBe("arc");

    mesh.setEdgeState(interior, "wall");
    expect(() => mesh.setEdgeCornerStyle(interior, "arc")).toThrow(/boundary/i);
  });

  test("addFace clears arc override on a newly interior edge even when edge.state is wall", () => {
    // 1x2 -> delete face -> set arc on the exposed boundary (whose edge.state is still "wall") -> re-add face
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const sharedId = interiorEdgeId(mesh);
    mesh.setEdgeState(sharedId, "wall");
    const [sa, sb] = mesh.getEdgeEndpoints(sharedId);
    const f1 = mesh.getFaces()[1]!;
    mesh.deleteFace(f1.id);

    expect(mesh.isBoundaryEdge(sharedId)).toBe(true);
    mesh.setEdgeCornerStyle(sharedId, "arc");
    expect(mesh.getEdgeCornerStyle(sharedId)).toBe("arc");

    const e = mesh.addVertex({ x: 200, y: sa.y }).id;
    const f = mesh.addVertex({ x: 200, y: sb.y }).id;
    mesh.addFace([sa.id, sb.id, f, e]);
    expect(mesh.isBoundaryEdge(sharedId)).toBe(false);
    expect(mesh.getEffectiveEdgeState(sharedId)).toBe("wall");
    expect(mesh.getEdgeCornerStyle(sharedId)).toBeUndefined();
  });
});

describe("HalfEdgeMesh — per-vertex corner overrides", () => {
  function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
    const v = mesh.getVertices().find((pt) => Math.abs(pt.x - x) < 1e-6 && Math.abs(pt.y - y) < 1e-6);
    if (!v) throw new Error(`No vertex at (${x}, ${y})`);
    return v.id;
  }

  function makeShieldPentomino(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const grid = new Map<string, string>();
    for (let gy = 0; gy <= 3; gy++) {
      for (let gx = 0; gx <= 3; gx++) {
        grid.set(`${gx},${gy}`, mesh.addVertex({ x: gx * 100, y: gy * 100 }).id);
      }
    }
    const q = (gx: number, gy: number) => [
      grid.get(`${gx},${gy}`)!,
      grid.get(`${gx + 1},${gy}`)!,
      grid.get(`${gx + 1},${gy + 1}`)!,
      grid.get(`${gx},${gy + 1}`)!,
    ];
    mesh.addFace(q(1, 1)); // center
    mesh.addFace(q(1, 0)); // top arm
    mesh.addFace(q(2, 1)); // right arm
    mesh.addFace(q(1, 2)); // bottom arm
    mesh.addFace(q(0, 1)); // left arm
    return mesh;
  }

  test("hasWallCornerAtVertex matches degree-2 boundary corners and interior wall->wall turns", () => {
    const grid1x2 = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    expect(grid1x2.hasWallCornerAtVertex(vertexAt(grid1x2, 0, 0))).toBe(true);
    expect(grid1x2.hasWallCornerAtVertex(vertexAt(grid1x2, 200, 100))).toBe(true);
    // Degree-3 flat boundary vertices have two boundary edges separated by an interior cross edge
    expect(grid1x2.hasWallCornerAtVertex(vertexAt(grid1x2, 100, 0))).toBe(false);
    expect(grid1x2.hasWallCornerAtVertex(vertexAt(grid1x2, 100, 100))).toBe(false);

    // Shield pentomino: 8 outer arm tips are true, 4 inner concave notches are false
    const shield = makeShieldPentomino();
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 100, 0))).toBe(true);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 200, 0))).toBe(true);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 300, 100))).toBe(true);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 100, 100))).toBe(false);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 200, 100))).toBe(false);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 100, 200))).toBe(false);
    expect(shield.hasWallCornerAtVertex(vertexAt(shield, 200, 200))).toBe(false);

    // 2x2 center vertex: straight vertical wall does not create wall->wall; L-corner does
    const grid2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const centerId = vertexAt(grid2x2, 100, 100);
    expect(grid2x2.hasWallCornerAtVertex(centerId)).toBe(false);

    const north = grid2x2.findEdgeBetween(centerId, vertexAt(grid2x2, 100, 0))!.id;
    const south = grid2x2.findEdgeBetween(centerId, vertexAt(grid2x2, 100, 200))!.id;
    const east = grid2x2.findEdgeBetween(centerId, vertexAt(grid2x2, 200, 100))!.id;
    grid2x2.setEdgeState(north, "wall");
    grid2x2.setEdgeState(south, "wall");
    expect(grid2x2.hasWallCornerAtVertex(centerId)).toBe(false);

    grid2x2.setEdgeState(east, "wall");
    expect(grid2x2.hasWallCornerAtVertex(centerId)).toBe(true);
    expect(() => grid2x2.hasWallCornerAtVertex("missing")).toThrow(/Unknown vertex/);
  });

  test("set/get/clearVertexCornerStyle accepts valid styles on wall->wall vertices and rejects invalid inputs", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const corner = vertexAt(mesh, 0, 0);
    const flat = vertexAt(mesh, 100, 0);

    expect(mesh.getVertexCornerStyle(corner)).toBeUndefined();
    for (const style of ["round", "sharp", "pike", "pinched", "bevel"] as const) {
      mesh.setVertexCornerStyle(corner, style);
      expect(mesh.getVertexCornerStyle(corner)).toBe(style);
    }
    mesh.clearVertexCornerStyle(corner);
    expect(mesh.getVertexCornerStyle(corner)).toBeUndefined();

    expect(() => mesh.setVertexCornerStyle(flat, "sharp")).toThrow(/wall/);
    expect(() => mesh.setVertexCornerStyle(corner, "inherit" as "round")).toThrow(/cornerStyle/);
    expect(() => mesh.setVertexCornerStyle(corner, "arc" as "round")).toThrow(/cornerStyle/);
    expect(() => mesh.setVertexCornerStyle("missing", "round")).toThrow(/Unknown vertex/);
  });

  test("setEdgeState and toggleEdgeState prune vertex overrides when no wall->wall corner remains", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const center = vertexAt(mesh, 100, 100);
    const topMid = vertexAt(mesh, 100, 0);
    const rightMid = vertexAt(mesh, 200, 100);
    const north = mesh.findEdgeBetween(center, topMid)!.id;
    const east = mesh.findEdgeBetween(center, rightMid)!.id;

    mesh.setEdgeState(north, "wall");
    mesh.setEdgeState(east, "wall");
    // Now center has L-corner (north & east), topMid has (north & boundary), rightMid has (east & boundary)
    mesh.setVertexCornerStyle(center, "bevel");
    mesh.setVertexCornerStyle(topMid, "sharp");
    mesh.setVertexCornerStyle(rightMid, "pike");

    mesh.setEdgeState(north, "cross");
    expect(mesh.getVertexCornerStyle(center)).toBeUndefined();
    expect(mesh.getVertexCornerStyle(topMid)).toBeUndefined();
    expect(mesh.getVertexCornerStyle(rightMid)).toBe("pike");

    mesh.setEdgeState(north, "wall");
    mesh.setVertexCornerStyle(center, "round");
    mesh.toggleEdgeState(east);
    expect(mesh.getVertexCornerStyle(center)).toBeUndefined();
    expect(mesh.getVertexCornerStyle(rightMid)).toBeUndefined();
  });

  test("addFace and deleteFace prune vertex overrides only on vertices that lose all wall->wall corners", () => {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex({ x: 0, y: 0 }).id;
    const b = mesh.addVertex({ x: 100, y: 0 }).id;
    const c = mesh.addVertex({ x: 100, y: 100 }).id;
    const d = mesh.addVertex({ x: 0, y: 100 }).id;
    const e = mesh.addVertex({ x: 200, y: 0 }).id;
    const f = mesh.addVertex({ x: 200, y: 100 }).id;
    const f0 = mesh.addFace([a, b, c, d]).id;

    mesh.setVertexCornerStyle(a, "sharp");
    mesh.setVertexCornerStyle(b, "bevel");
    mesh.setVertexCornerStyle(c, "pike");

    // Attaching [b, e, f, c] makes shared edge (b, c) an interior cross edge, removing wall->wall at b and c
    const f1 = mesh.addFace([b, e, f, c]).id;
    expect(mesh.getVertexCornerStyle(a)).toBe("sharp");
    expect(mesh.getVertexCornerStyle(b)).toBeUndefined();
    expect(mesh.getVertexCornerStyle(c)).toBeUndefined();

    // Now test deleteFace on an interior L-corner in a 2x2 grid
    const grid = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const cVert = vertexAt(grid, 100, 100);
    const tl = vertexAt(grid, 0, 0);
    const north = grid.findEdgeBetween(cVert, vertexAt(grid, 100, 0))!.id;
    const west = grid.findEdgeBetween(cVert, vertexAt(grid, 0, 100))!.id;
    grid.setEdgeState(north, "wall");
    grid.setEdgeState(west, "wall");
    grid.setVertexCornerStyle(cVert, "pinched");
    grid.setVertexCornerStyle(tl, "sharp");

    // Delete the top-left face (which held the north-west L-corner); cVert becomes a boundary notch with NO wall->wall corner
    const tlFace = grid.getFaces().find((face) => grid.getFaceVertices(face.id).some((v) => v.id === tl))!;
    grid.deleteFace(tlFace.id);
    expect(grid.getVertex(tl)).toBeUndefined();
    expect(grid.getVertexCornerStyle(cVert)).toBeUndefined();
    // Clean up unused variable warning
    expect(f0).toBeString();
    expect(f1).toBeString();
  });
});
