import { describe, expect, test } from "bun:test";
import { turnAt, turnPoints, withTurnAt } from "../../__tests__/turnPositionFixtures.ts";
import { deserializeProject, meshToProjectData, projectDataToMesh, serializeProject } from "../../export/index.ts";
import type { ProjectData } from "../../export/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { placeStamp, weldStamp } from "../index.ts";
import type { StampPlacement } from "../index.ts";

/** `rows` x `cols` grid of 100-unit cells with its top-left corner at the origin. */
function grid(rows: number, cols: number): ProjectData {
  return meshToProjectData(generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100 }));
}

const at = (x: number, y: number, rest: Partial<StampPlacement> = {}): StampPlacement => ({
  position: { x, y },
  rotationDeg: 0,
  scale: 1,
  mirrored: false,
  ...rest,
});

function weld(target: ProjectData, stamp: ProjectData, placement: StampPlacement): ProjectData {
  const result = weldStamp(target, stamp, placement);
  if (!result.ok) {
    throw new Error(result.error);
  }
  projectDataToMesh(result.project);
  return result.project;
}

/** One cell with its left turn pulled out and up, and its top turn pushed in and to the right. */
function movedCell(): ProjectData {
  const cell = withTurnAt(grid(1, 1), { x: 0, y: 50 }, { x: 50, y: 50 }, { along: 0.25, inward: -0.5 });
  return withTurnAt(cell, { x: 50, y: 0 }, { x: 50, y: 50 }, { along: 0.1, inward: 0.2 });
}

describe("placeStamp: moved turns", () => {
  test("the fixture's turns are where their numbers say", () => {
    // On the cell's own side the left edge runs towards y = 0 and the top edge towards larger x.
    expect(turnPoints(movedCell())).toEqual(["-50.000,25.000", "60.000,20.000"]);
  });

  test("moving, turning and scaling a stamp carries its moved turns with their edges", () => {
    // 90 degrees about the centre (50, 50), doubled, centre moved to (300, 400): (x, y) -> (300 - 2(y - 50), 400 + 2(x - 50))
    const placed = placeStamp(movedCell(), at(300, 400, { rotationDeg: 90, scale: 2 }));
    expect(turnPoints(placed)).toEqual(["350.000,200.000", "360.000,420.000"]);
  });

  test("a flipped stamp mirrors its moved turns", () => {
    // Mirrored in place about x = 50.
    const placed = placeStamp(movedCell(), at(50, 50, { mirrored: true }));
    expect(turnPoints(placed)).toEqual(["150.000,25.000", "40.000,20.000"]);
    expect(turnAt(placed, { x: 100, y: 50 }, { x: 50, y: 50 })).toEqual({ along: -0.25, inward: -0.5 });
    expect(() => projectDataToMesh(placed)).not.toThrow();
  });

  test("a stamp without moved turns gains no field", () => {
    expect("turnPositions" in placeStamp(grid(1, 1), at(50, 50, { mirrored: true }))).toBe(false);
  });
});

describe("weldStamp: moved turns", () => {
  test("both pieces keep their moved turns, a seam keeps each piece's on its own side", () => {
    const target = withTurnAt(movedCell(), { x: 100, y: 50 }, { x: 50, y: 50 }, { along: -0.1, inward: -0.3 });
    const stamp = movedCell();

    const welded = weld(target, stamp, at(150, 50));

    expect(turnAt(welded, { x: 100, y: 50 }, { x: 50, y: 50 })).toEqual({ along: -0.1, inward: -0.3 });
    expect(turnAt(welded, { x: 100, y: 50 }, { x: 150, y: 50 })).toEqual({ along: 0.25, inward: -0.5 });
    expect(turnAt(welded, { x: 0, y: 50 }, { x: 50, y: 50 })).toEqual({ along: 0.25, inward: -0.5 });
    expect(turnAt(welded, { x: 50, y: 0 }, { x: 50, y: 50 })).toEqual({ along: 0.1, inward: 0.2 });
    expect(turnAt(welded, { x: 150, y: 0 }, { x: 150, y: 50 })).toEqual({ along: 0.1, inward: 0.2 });
    expect(welded.turnPositions).toHaveLength(5);
    expect(deserializeProject(serializeProject(welded)).turnPositions).toEqual(welded.turnPositions);
  });

  test("a flipped stamp is welded with its moved turns mirrored", () => {
    // The stamp's pulled-out left turn lands on its right side, away from the seam at x = 100.
    const welded = weld(grid(1, 1), movedCell(), at(150, 50, { mirrored: true }));
    expect(turnPoints(welded)).toEqual(["140.000,20.000", "250.000,25.000"]);
  });

  test("only the stamp, or only the target, having moved turns works too", () => {
    expect(weld(grid(1, 1), movedCell(), at(150, 50)).turnPositions).toHaveLength(2);
    expect(weld(movedCell(), grid(1, 1), at(150, 50)).turnPositions).toHaveLength(2);
    expect("turnPositions" in weld(grid(1, 1), grid(1, 1), at(150, 50))).toBe(false);
  });
});
