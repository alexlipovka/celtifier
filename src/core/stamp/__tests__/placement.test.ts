import { describe, expect, test } from "bun:test";
import { deserializeProject, meshToProjectData } from "../../export/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { signedArea } from "../../math/index.ts";
import { projectDataToMesh } from "../../export/index.ts";
import { placeStamp } from "../index.ts";
import type { StampPlacement } from "../index.ts";

/** 200 x 100 at (10, 20), so the centre is (110, 70). */
const stamp = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, origin: { x: 10, y: 20 } }));

function corner(placement: Partial<StampPlacement>): [number, number] {
  const placed = placeStamp(stamp, {
    position: { x: 110, y: 70 },
    rotationDeg: 0,
    scale: 1,
    mirrored: false,
    ...placement,
  });
  // The stamp's first vertex is its (10, 20) corner, (-100, -50) from the centre.
  return [placed.vertices[0]!.x, placed.vertices[0]!.y];
}

describe("placeStamp", () => {
  test("moves, scales, rotates and mirrors about the bounding-box centre", () => {
    expect(corner({})).toEqual([10, 20]);
    expect(corner({ position: { x: 0, y: 0 } })).toEqual([-100, -50]);
    expect(corner({ scale: 2 })).toEqual([-90, -30]);
    expect(corner({ rotationDeg: 90 })).toEqual([160, -30]);
    expect(corner({ mirrored: true })).toEqual([210, 20]);
  });

  test("mirrors before rotating", () => {
    expect(corner({ mirrored: true, rotationDeg: 90 })).toEqual([160, 170]);
  });

  test("keeps faces counter-clockwise and every crossing's chirality when mirrored", () => {
    const mesh = projectDataToMesh(stamp);
    const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeChirality(interior.id, "right");
    const placed = placeStamp(meshToProjectData(mesh), {
      position: { x: 0, y: 0 },
      rotationDeg: 30,
      scale: 1.5,
      mirrored: true,
    });

    const positions = new Map(placed.vertices.map((v) => [v.id, v]));
    for (const face of placed.faces) {
      expect(signedArea(face.vertexIds.map((id) => positions.get(id)!))).toBeCloseTo(100 * 100 * 1.5 ** 2, 6);
    }
    expect(placed.edgeStates.map((e) => e.chirality)).toEqual(["right"]);
    expect(solveKnot(projectDataToMesh(deserializeProject(placed))).crossings).toHaveLength(1);
  });

  test("rejects a scale that is not positive and non-finite numbers", () => {
    expect(() => corner({ scale: 0 })).toThrow("scale");
    expect(() => corner({ scale: -1 })).toThrow("scale");
    expect(() => corner({ rotationDeg: Number.NaN })).toThrow("rotationDeg");
    expect(() => corner({ position: { x: Infinity, y: 0 } })).toThrow("position");
  });
});
