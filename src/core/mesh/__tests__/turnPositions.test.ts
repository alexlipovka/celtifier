import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh } from "../index.ts";
import type { HalfEdge } from "../index.ts";

function pairMesh(): HalfEdgeMesh {
  return generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
}

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!.id;
}

/** The two half-edges of the edge between the cells: the left cell's, then the right cell's. */
function middleSides(mesh: HalfEdgeMesh): [HalfEdge, HalfEdge] {
  const edge = mesh.findEdgeBetween(vertexAt(mesh, 100, 0), vertexAt(mesh, 100, 100))!;
  const sides = mesh.getHalfEdges().filter((h) => h.edge === edge.id);
  sides.sort((a, b) => mesh.getFaceCentroid(a.face!).x - mesh.getFaceCentroid(b.face!).x);
  return [sides[0]!, sides[1]!];
}

function leftBoundarySide(mesh: HalfEdgeMesh): HalfEdge {
  return mesh.getInnerHalfEdge(mesh.findEdgeBetween(vertexAt(mesh, 0, 0), vertexAt(mesh, 0, 100))!.id);
}

describe("HalfEdgeMesh: moved turns", () => {
  test("a boundary turn takes, reports and clears a position", () => {
    const mesh = pairMesh();
    const side = leftBoundarySide(mesh);

    expect(mesh.getTurnPosition(side.id)).toBeUndefined();
    mesh.setTurnPosition(side.id, { along: 0.25, inward: -0.5 });
    expect(mesh.getTurnPosition(side.id)).toEqual({ along: 0.25, inward: -0.5 });
    mesh.setTurnPosition(side.id, undefined);
    expect(mesh.getTurnPosition(side.id)).toBeUndefined();
  });

  test("the two sides of an interior wall hold separate positions", () => {
    const mesh = pairMesh();
    const [left, right] = middleSides(mesh);
    mesh.setEdgeState(left.edge, "wall");

    mesh.setTurnPosition(left.id, { along: 0.1, inward: 0.2 });
    expect(mesh.getTurnPosition(right.id)).toBeUndefined();
    mesh.setTurnPosition(right.id, { along: -0.3, inward: 0.4 });
    expect(mesh.getTurnPosition(left.id)).toEqual({ along: 0.1, inward: 0.2 });
    expect(mesh.getTurnPosition(right.id)).toEqual({ along: -0.3, inward: 0.4 });

    mesh.setTurnPosition(left.id, undefined);
    expect(mesh.getTurnPosition(right.id)).toEqual({ along: -0.3, inward: 0.4 });
    mesh.setTurnPosition(right.id, undefined);
    expect(mesh.getTurnPosition(right.id)).toBeUndefined();
  });

  test("positions far outside the face are stored as given", () => {
    const mesh = pairMesh();
    const side = leftBoundarySide(mesh);
    mesh.setTurnPosition(side.id, { along: 7, inward: -9 });
    expect(mesh.getTurnPosition(side.id)).toEqual({ along: 7, inward: -9 });
  });

  test("positions are rejected where no strand turns", () => {
    const mesh = pairMesh();
    const [left] = middleSides(mesh);
    const boundary = leftBoundarySide(mesh);
    const position = { along: 0, inward: 0.3 };

    expect(() => mesh.setTurnPosition(left.id, position)).toThrow(/wall/);
    expect(() => mesh.setTurnPosition(boundary.twin, position)).toThrow(/face/);
    mesh.setEdgeCut(boundary.edge, true);
    expect(() => mesh.setTurnPosition(boundary.id, position)).toThrow(/cut/);
  });

  test("positions that are not two finite numbers are rejected", () => {
    const mesh = pairMesh();
    const side = leftBoundarySide(mesh);
    for (const bad of [{ along: Number.NaN, inward: 0 }, { along: 0, inward: Infinity }, { along: 0 }, { along: "1", inward: 0 }]) {
      expect(() => mesh.setTurnPosition(side.id, bad as never)).toThrow(/finite/);
    }
    expect(mesh.getTurnPosition(side.id)).toBeUndefined();
  });

  test("turning an interior wall into a crossing or a straight clears both sides", () => {
    for (const state of ["cross", "straight"] as const) {
      const mesh = pairMesh();
      const [left, right] = middleSides(mesh);
      mesh.setEdgeState(left.edge, "wall");
      mesh.setTurnPosition(left.id, { along: 0.1, inward: 0.2 });
      mesh.setTurnPosition(right.id, { along: 0.1, inward: 0.2 });

      mesh.setEdgeState(left.edge, "wall");
      expect(mesh.getTurnPosition(left.id)).toBeDefined();
      mesh.setEdgeState(left.edge, state);
      mesh.setEdgeState(left.edge, "wall");
      expect(mesh.getTurnPosition(left.id)).toBeUndefined();
      expect(mesh.getTurnPosition(right.id)).toBeUndefined();
    }
  });

  test("cutting a boundary edge clears its position, and uncutting does not bring it back", () => {
    const mesh = pairMesh();
    const side = leftBoundarySide(mesh);
    mesh.setTurnPosition(side.id, { along: 0.1, inward: -0.2 });
    mesh.setEdgeCut(side.edge, true);
    mesh.setEdgeCut(side.edge, false);
    expect(mesh.getTurnPosition(side.id)).toBeUndefined();
  });

  test("deleting a face clears the positions on its side only, and they survive the face growing back", () => {
    const mesh = pairMesh();
    const [left, right] = middleSides(mesh);
    mesh.setEdgeState(left.edge, "wall");
    mesh.setTurnPosition(left.id, { along: 0.1, inward: 0.2 });
    mesh.setTurnPosition(right.id, { along: -0.3, inward: 0.4 });
    const rightFace = mesh.getFaceVertices(right.face!).map((v) => ({ ...v }));

    mesh.deleteFace(right.face!);
    expect(mesh.getTurnPosition(left.id)).toEqual({ along: 0.1, inward: 0.2 });
    expect(mesh.getTurnPosition(right.id)).toBeUndefined();

    mesh.addFace(rightFace.map((v) => mesh.addVertex({ x: v.x, y: v.y }, 0, v.id).id));
    expect(mesh.getTurnPosition(left.id)).toEqual({ along: 0.1, inward: 0.2 });
    expect(mesh.getTurnPosition(right.id)).toBeUndefined();
  });

  test("a face added onto a boundary edge that becomes a crossing clears its position", () => {
    const mesh = new HalfEdgeMesh();
    const [a, b, c, d, e, f] = [[0, 0], [100, 0], [100, 100], [0, 100], [200, 0], [200, 100]].map(
      ([x, y]) => mesh.addVertex({ x: x!, y: y! }).id,
    ) as [string, string, string, string, string, string];
    mesh.addFace([a, b, c, d]);
    const side = mesh.findHalfEdgeBetween(b, c)!;
    mesh.setTurnPosition(side.id, { along: 0, inward: -0.4 });

    mesh.addFace([b, e, f, c]);
    expect(mesh.getEffectiveEdgeState(side.edge)).toBe("cross");
    mesh.setEdgeState(side.edge, "wall");
    expect(mesh.getTurnPosition(side.id)).toBeUndefined();
  });
  test("a face added onto a boundary edge that stays a wall keeps the position on the existing side", () => {
    const mesh = pairMesh();
    const [left, right] = middleSides(mesh);
    mesh.setEdgeState(left.edge, "wall");
    const rightFace = mesh.getFaceVertices(right.face!).map((v) => ({ ...v }));
    mesh.deleteFace(right.face!);
    expect(mesh.isBoundaryEdge(left.edge)).toBe(true);
    mesh.setTurnPosition(left.id, { along: 0.1, inward: -0.4 });

    mesh.addFace(rightFace.map((v) => mesh.addVertex({ x: v.x, y: v.y }, 0, v.id).id));
    expect(mesh.isBoundaryEdge(left.edge)).toBe(false);
    expect(mesh.getEffectiveEdgeState(left.edge)).toBe("wall");
    expect(mesh.getTurnPosition(left.id)).toEqual({ along: 0.1, inward: -0.4 });
    expect(mesh.getTurnPosition(right.id)).toBeUndefined();
  });

  test("removing a vertex or an edge with its faces clears their positions and keeps the others", () => {
    const walled = (): HalfEdgeMesh => {
      const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
      for (const edge of mesh.getEdges()) {
        if (!mesh.isBoundaryEdge(edge.id)) {
          mesh.setEdgeState(edge.id, "wall");
        }
      }
      for (const he of mesh.getHalfEdges()) {
        if (he.face !== null) {
          mesh.setTurnPosition(he.id, { along: 0.1, inward: 0.2 });
        }
      }
      return mesh;
    };
    const faceAt = (mesh: HalfEdgeMesh, x: number, y: number): string =>
      mesh.getFaces().find((face) => Math.hypot(mesh.getFaceCentroid(face.id).x - x, mesh.getFaceCentroid(face.id).y - y) < 1e-6)!.id;
    /** For each stored position, the face on its side; "none" for one left behind on a side without a face. */
    const moved = (mesh: HalfEdgeMesh): string[] =>
      mesh
        .getHalfEdges()
        .filter((he) => mesh.getTurnPosition(he.id) !== undefined)
        .map((he) => he.face ?? "none")
        .sort();
    const fourOf = (faceId: string): string[] => [faceId, faceId, faceId, faceId];

    // The corner vertex goes with its only face.
    const corner = walled();
    const others = [faceAt(corner, 150, 50), faceAt(corner, 50, 150), faceAt(corner, 150, 150)];
    corner.deleteFace(faceAt(corner, 50, 50));
    expect(corner.getVertices().some((v) => v.x === 0 && v.y === 0)).toBe(false);
    expect(moved(corner)).toEqual(others.flatMap(fourOf).sort());

    // The wall between the top cells goes with both of them.
    const wall = walled();
    const below = [faceAt(wall, 50, 150), faceAt(wall, 150, 150)];
    wall.deleteFace(faceAt(wall, 50, 50));
    wall.deleteFace(faceAt(wall, 150, 50));
    expect(wall.getVertices().some((v) => v.x === 100 && v.y === 0)).toBe(false);
    expect(moved(wall)).toEqual(below.flatMap(fourOf).sort());
  });
});
