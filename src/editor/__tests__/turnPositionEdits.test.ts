import { describe, expect, it } from "bun:test";
import { generateMatrixMesh, meshToProjectData, projectDataToMesh } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { turnAt, withTurnAt } from "../../core/__tests__/turnPositionFixtures.ts";
import { KnotPipeline } from "../pipeline.ts";
import { withProjectCornerOverride, withProjectEdgeCut, withProjectEdgeState, withProjectLink } from "../projectEdits.ts";

/** Two 100-unit cells side by side, the edge between them a wall. */
function walledPair(): ProjectData {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
  mesh.setEdgeState(mesh.findNearestEdge({ x: 100, y: 50 }, 1e-6)!.edge.id, "wall");
  return meshToProjectData(mesh);
}

const MIDDLE = { x: 100, y: 50 };
const LEFT_CELL = { x: 50, y: 50 };
const RIGHT_CELL = { x: 150, y: 50 };
const LEFT_EDGE = { x: 0, y: 50 };
const TOP_LEFT_EDGE = { x: 50, y: 0 };
const TOP_RIGHT_EDGE = { x: 150, y: 0 };

function pairAt(project: ProjectData, mid: { x: number; y: number }): [string, string] {
  const mesh = projectDataToMesh(project);
  const [a, b] = mesh.getEdgeEndpoints(mesh.findNearestEdge(mid, 1e-6)!.edge.id);
  return [a.id, b.id];
}

/** Moved turns on both sides of the middle wall and on the left and top-left boundary edges. */
function movedProject(): ProjectData {
  let project = walledPair();
  project = withTurnAt(project, MIDDLE, LEFT_CELL, { along: 0.1, inward: 0.2 });
  project = withTurnAt(project, MIDDLE, RIGHT_CELL, { along: -0.1, inward: 0.3 });
  project = withTurnAt(project, LEFT_EDGE, LEFT_CELL, { along: 0.2, inward: -0.4 });
  return withTurnAt(project, TOP_LEFT_EDGE, LEFT_CELL, { along: 0.05, inward: -0.1 });
}

function expectUsable(project: ProjectData): void {
  expect(() => projectDataToMesh(project)).not.toThrow();
  expect(() => new KnotPipeline().evaluate(project)).not.toThrow();
}

describe("project edits: moved turns", () => {
  it("a wall that becomes a crossing or straight loses both its moved turns, the other edges keep theirs", () => {
    for (const state of ["cross", "straight"] as const) {
      const project = movedProject();
      const next = withProjectEdgeState(project, pairAt(project, MIDDLE).reverse() as [string, string], state);

      expect(turnAt(next, MIDDLE, LEFT_CELL)).toBeUndefined();
      expect(turnAt(next, MIDDLE, RIGHT_CELL)).toBeUndefined();
      expect(turnAt(next, LEFT_EDGE, LEFT_CELL)).toEqual({ along: 0.2, inward: -0.4 });
      expect(next.turnPositions).toHaveLength(2);
      expectUsable(next);

      const walledAgain = withProjectEdgeState(next, pairAt(project, MIDDLE), "wall");
      expect(turnAt(walledAgain, MIDDLE, LEFT_CELL)).toBeUndefined();
    }
  });

  it("the pipeline follows a wall that becomes a crossing on its cached mesh", () => {
    const project = movedProject();
    const pipeline = new KnotPipeline();
    pipeline.evaluate(project);
    const next = withProjectEdgeState(project, pairAt(project, MIDDLE), "cross");
    const state = pipeline.evaluate(next);
    expect(state.mesh.getHalfEdges().filter((he) => state.mesh.getTurnPosition(he.id) !== undefined)).toHaveLength(2);
  });

  it("the last moved turn going away leaves no field behind", () => {
    const project = withTurnAt(walledPair(), MIDDLE, LEFT_CELL, { along: 0.1, inward: 0.2 });
    const next = withProjectEdgeState(project, pairAt(project, MIDDLE), "cross");
    expect("turnPositions" in next).toBe(false);
  });

  it("setting a wall to wall again, or restyling its bend, keeps its moved turns", () => {
    const project = movedProject();
    const pair = pairAt(project, MIDDLE);
    expect(withProjectEdgeState(project, pair, "wall")).toBe(project);

    const styled = withProjectCornerOverride(project, pair, "pike");
    expect(turnAt(styled, MIDDLE, LEFT_CELL)).toEqual({ along: 0.1, inward: 0.2 });
    const unstyled = withProjectCornerOverride(styled, pair, null);
    expect(turnAt(unstyled, MIDDLE, RIGHT_CELL)).toEqual({ along: -0.1, inward: 0.3 });
  });

  it("cutting a boundary edge clears its moved turn, and uncutting does not bring it back", () => {
    const project = movedProject();
    const pair = pairAt(project, LEFT_EDGE);
    const cut = withProjectEdgeCut(project, [pair[1], pair[0]], true);

    expect(turnAt(cut, LEFT_EDGE, LEFT_CELL)).toBeUndefined();
    expect(turnAt(cut, TOP_LEFT_EDGE, LEFT_CELL)).toEqual({ along: 0.05, inward: -0.1 });
    expect(turnAt(cut, MIDDLE, LEFT_CELL)).toEqual({ along: 0.1, inward: 0.2 });
    expectUsable(cut);

    const uncut = withProjectEdgeCut(cut, pair, false);
    expect(turnAt(uncut, LEFT_EDGE, LEFT_CELL)).toBeUndefined();
    expect(turnAt(uncut, TOP_LEFT_EDGE, LEFT_CELL)).toEqual({ along: 0.05, inward: -0.1 });
  });

  it("linking two boundary edges clears the moved turns of both", () => {
    let project = movedProject();
    project = withTurnAt(project, TOP_RIGHT_EDGE, RIGHT_CELL, { along: 0, inward: -0.2 });
    const linked = withProjectLink(project, pairAt(project, TOP_LEFT_EDGE), pairAt(project, TOP_RIGHT_EDGE));

    expect(turnAt(linked, TOP_LEFT_EDGE, LEFT_CELL)).toBeUndefined();
    expect(turnAt(linked, TOP_RIGHT_EDGE, RIGHT_CELL)).toBeUndefined();
    expect(turnAt(linked, LEFT_EDGE, LEFT_CELL)).toEqual({ along: 0.2, inward: -0.4 });
    expectUsable(linked);
  });
});
