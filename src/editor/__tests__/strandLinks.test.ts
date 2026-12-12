import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, meshToProjectData } from "../../core/index.ts";
import type { ProjectData, VertexPair } from "../../core/index.ts";
import { KnotPipeline } from "../pipeline.ts";
import { withProjectEdgeCut, withProjectLink, withoutProjectLink } from "../projectEdits.ts";
import { withMergedVertices } from "../tools/vertexMerge.ts";

const LEFT: VertexPair = ["a1", "a2"];
const RIGHT: VertexPair = ["b0", "b3"];

/** Two unit-100 squares 200 apart; corners run counterclockwise from the lower left. */
function twoSquares(): ProjectData {
  const mesh = new HalfEdgeMesh();
  for (const [name, x] of [["a", 0], ["b", 300]] as const) {
    const corners = [[0, 0], [100, 0], [100, 100], [0, 100]] as const;
    mesh.addFace(corners.map(([dx, dy], i) => mesh.addVertex({ x: x + dx, y: dy }, 0, `${name}${i}`).id));
  }
  return meshToProjectData(mesh);
}

describe("link edits", () => {
  test("linking cuts both edges; unlinking by either edge leaves them cut", () => {
    const linked = withProjectLink(twoSquares(), LEFT, RIGHT);
    expect(linked.links).toEqual([{ edges: [LEFT, RIGHT] }]);
    expect(linked.edgeStates.filter((e) => e.cut)).toHaveLength(2);
    const unlinked = withoutProjectLink(linked, ["b3", "b0"]);
    expect("links" in unlinked).toBe(false);
    expect(unlinked.edgeStates.filter((e) => e.cut)).toHaveLength(2);
  });

  test("rejoining a linked edge removes its link and leaves the other edge cut", () => {
    const rejoined = withProjectEdgeCut(withProjectLink(twoSquares(), LEFT, RIGHT), LEFT, false);
    expect("links" in rejoined).toBe(false);
    expect(rejoined.edgeStates.filter((e) => e.cut).map((e) => e.vertices)).toEqual([RIGHT]);
  });

  test("merging vertices keeps a link whose edge moved to other vertices", () => {
    const project = withProjectLink(twoSquares(), LEFT, RIGHT);
    const spare: ProjectData = { ...project, vertices: [...project.vertices, { id: "s", x: 320, y: -10 }] };
    const merged = withMergedVertices(spare, new Map([["b0", "s"]]));
    expect(merged.links).toHaveLength(1);
    expect(merged.links![0]!.edges.flat().sort()).toEqual(["a1", "a2", "b3", "s"]);
  });
});

describe("KnotPipeline with links", () => {
  test("adding and removing a link re-solves on the cached mesh", () => {
    const pipeline = new KnotPipeline();
    const project = twoSquares();
    const before = pipeline.evaluate(project);
    expect(before.topology.loopCount).toBe(2);
    const { mesh } = before;

    const linked = withProjectLink(project, LEFT, RIGHT);
    const state = pipeline.evaluate(linked);
    expect(state.mesh).toBe(mesh);
    expect(state.topology).toMatchObject({ loopCount: 1, openStrandCount: 0 });

    expect(pipeline.evaluate(withoutProjectLink(linked, LEFT)).topology).toMatchObject({
      loopCount: 0,
      openStrandCount: 2,
    });
    expect(pipeline.evaluate(project).topology).toMatchObject({ loopCount: 2, openStrandCount: 0 });
  });

  test("a link to an edge that is not cut is refused and leaves the last state intact", () => {
    const pipeline = new KnotPipeline();
    const linked = withProjectLink(twoSquares(), LEFT, RIGHT);
    pipeline.evaluate(linked);
    const broken: ProjectData = { ...linked, edgeStates: linked.edgeStates.filter((e) => e.vertices[0] !== "a1") };
    expect(() => pipeline.evaluate(broken)).toThrow("must be cut");
    expect(pipeline.evaluate({ ...linked, ribbon: { ...linked.ribbon, ribbonWidth: 9 } }).topology.loopCount).toBe(1);
  });

  test("moving a vertex until the link overlaps keeps the link and reports it, and moving back clears it", () => {
    const pipeline = new KnotPipeline();
    const linked = withProjectLink(twoSquares(), LEFT, RIGHT);
    expect(pipeline.evaluate(linked).linkOverlaps).toEqual([]);
    // Carry square b to the far side of a, so that the link has to double back across both.
    const moved: ProjectData = {
      ...linked,
      vertices: linked.vertices.map((v) => (v.id.startsWith("b") ? { ...v, x: v.x - 600 } : v)),
    };
    const state = pipeline.evaluate(moved);
    expect(state.topology.loopCount).toBe(1);
    expect(state.linkOverlaps.map((o) => o.kind)).toEqual(["mesh"]);
    expect(pipeline.evaluate(linked).linkOverlaps).toEqual([]);
  });
});
