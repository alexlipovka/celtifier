import { describe, expect, test } from "bun:test";
import { DEFAULT_RIBBON_PARAMS, HalfEdgeMesh, meshToProjectData, projectDataToMesh } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { createEditorContext, withProjectEdgeChirality, withProjectSeams } from "../../index.ts";
import { EditorToolController } from "../toolController.ts";
import { withMergedVertices } from "../vertexMerge.ts";

/** Axis-aligned squares of side 100, named by the lower-left corner; vertex ids are `${name}0..3`. */
function makeSquaresContext(corners: Readonly<Record<string, Vec2>>) {
  const mesh = new HalfEdgeMesh();
  for (const [name, { x, y }] of Object.entries(corners)) {
    const pts = [
      { x, y },
      { x: x + 100, y },
      { x: x + 100, y: y + 100 },
      { x, y: y + 100 },
    ];
    const ids = pts.map((p, i) => mesh.addVertex(p, 0, `${name}${i}`).id);
    mesh.addFace(ids, name);
  }
  const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));
  return { ctx, controller: new EditorToolController(ctx) };
}

function drag(controller: EditorToolController, from: Vec2, ...path: Vec2[]): void {
  controller.onPointerDown(from);
  for (const p of path) {
    controller.onPointerMove(p);
  }
  controller.onPointerUp(path[path.length - 1] ?? from);
}

function faceVertexIds(ctx: ReturnType<typeof createEditorContext>, faceId: string): readonly string[] {
  return ctx.doc.getState().project.faces.find((f) => f.id === faceId)!.vertexIds;
}

describe("vertex merge on drag", () => {
  test("dropping a vertex onto another merges them in one undo step", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });

    drag(controller, { x: 100, y: 0 }, { x: 140, y: 3 }, { x: 148, y: 2 });

    const project = ctx.doc.getState().project;
    expect(project.vertices.some((v) => v.id === "a1")).toBe(false);
    expect(faceVertexIds(ctx, "a")).toContain("b0");
    expect(ctx.doc.getState().inTransaction).toBe(false);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === "a1")).toEqual({ id: "a1", x: 100, y: 0 });
  });

  test("merging both ends of a gap zips the squares into a shared interior edge", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });

    drag(controller, { x: 100, y: 0 }, { x: 150, y: 0 });
    drag(controller, { x: 100, y: 100 }, { x: 150, y: 100 });

    const mesh = projectDataToMesh(ctx.doc.getState().project);
    const shared = mesh.findEdgeBetween("b0", "b3")!;
    expect(mesh.isBoundaryEdge(shared.id)).toBe(false);
    expect(ctx.doc.getState().getDerived().topology.strands).toHaveLength(1);
  });

  test("snapping off again during the drag restores the vertex", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });

    controller.onPointerDown({ x: 100, y: 0 });
    controller.onPointerMove({ x: 150, y: 0 });
    expect(ctx.transient.getState().vertexDrag?.mergeTargetId).toBe("b0");
    expect(ctx.doc.getState().project.vertices.some((v) => v.id === "a1")).toBe(false);

    controller.onPointerMove({ x: 120, y: 0 });
    expect(ctx.transient.getState().vertexDrag?.mergeTargetId).toBeNull();
    controller.onPointerUp({ x: 120, y: 0 });
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === "a1")).toEqual({ id: "a1", x: 120, y: 0 });
  });

  test("does not merge with vertex snap off", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });
    ctx.ui.getState().setVertexSnapEnabled(false);

    drag(controller, { x: 100, y: 0 }, { x: 148, y: 2 });

    expect(ctx.doc.getState().project.vertices.find((v) => v.id === "a1")).toEqual({ id: "a1", x: 148, y: 2 });
  });

  test("dropping a vertex onto the other end of an edge collapses the edge", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 } });

    controller.onPointerDown({ x: 100, y: 0 });
    controller.onPointerMove({ x: 100, y: 95 });
    expect(ctx.transient.getState().vertexDrag?.mergeTargetId).toBe("a2");
    controller.onPointerUp({ x: 100, y: 95 });

    expect(faceVertexIds(ctx, "a")).toEqual(["a0", "a2", "a3"]);
    expect(ctx.doc.getState().project.vertices).toHaveLength(3);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
  });

  test("collapsing an edge of a triangle removes the triangle", () => {
    const mesh = new HalfEdgeMesh();
    const ids = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ].map((p, i) => mesh.addVertex(p, 0, `v${i}`).id);
    mesh.addFace([ids[0]!, ids[1]!, ids[2]!], "lower");
    mesh.addFace([ids[0]!, ids[2]!, ids[3]!], "upper");
    const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));

    drag(new EditorToolController(ctx), { x: 100, y: 0 }, { x: 100, y: 97 });

    expect(ctx.doc.getState().project.faces).toEqual([{ id: "upper", vertexIds: ["v0", "v2", "v3"] }]);
    expect(ctx.doc.getState().project.vertices).toHaveLength(3);
  });

  test("does not merge into the opposite corner of the same face", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 } });

    controller.onPointerDown({ x: 100, y: 0 });
    controller.onPointerMove({ x: 3, y: 97 });

    expect(ctx.transient.getState().vertexDrag?.mergeTargetId).toBeNull();
    expect(ctx.doc.getState().project.vertices).toHaveLength(4);
  });

  test("with mirror symmetry the partner merges into the mirrored vertex", () => {
    const { ctx, controller } = makeSquaresContext({
      a: { x: 0, y: 20 },
      b: { x: 150, y: 20 },
      am: { x: 0, y: -120 },
      bm: { x: 150, y: -120 },
    });
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 0, y: 0 }, angleDeg: 0 });

    drag(controller, { x: 100, y: 20 }, { x: 148, y: 22 });

    const ids = ctx.doc.getState().project.vertices.map((v) => v.id);
    expect(ids).not.toContain("a1");
    expect(ids).not.toContain("am2");
    expect(faceVertexIds(ctx, "a")).toContain("b0");
    expect(faceVertexIds(ctx, "am")).toContain("bm3");
  });

  test("mirrored partners from different faces snap together on the axis and merge", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 20 }, am: { x: 0, y: -120 } });
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 0, y: 0 }, angleDeg: 0 });

    drag(controller, { x: 0, y: 20 }, { x: 2, y: 3 });

    const project = ctx.doc.getState().project;
    expect(project.vertices.map((v) => v.id)).not.toContain("am3");
    expect(project.vertices.find((v) => v.id === "a0")).toEqual({ id: "a0", x: 2, y: 0 });
    expect(faceVertexIds(ctx, "am")).toContain("a0");
  });

  test("rotated partners snap together on the center and merge", () => {
    const { ctx, controller } = makeSquaresContext({
      s0: { x: 20, y: 20 },
      s1: { x: -120, y: 20 },
      s2: { x: -120, y: -120 },
      s3: { x: 20, y: -120 },
    });
    ctx.ui.getState().setSymmetry({ mode: "cn", order: 4, origin: { x: 0, y: 0 }, angleDeg: 0 });

    drag(controller, { x: 20, y: 20 }, { x: 3, y: 3 });

    const project = ctx.doc.getState().project;
    expect(project.vertices).toHaveLength(13);
    expect(project.vertices.find((v) => v.id === "s00")).toEqual({ id: "s00", x: 0, y: 0 });
  });

  test("mirrored partners at the ends of an edge collapse it on the axis", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: -50 } });
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 0, y: 0 }, angleDeg: 0 });

    drag(controller, { x: 0, y: 50 }, { x: 0, y: 3 });

    expect(ctx.doc.getState().project.vertices).toHaveLength(3);
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === "a3")).toEqual({ id: "a3", x: 0, y: 0 });
  });
});

describe("withMergedVertices", () => {
  test("keeps the edge state of a zipped edge and throws when a face folds onto itself", () => {
    const { ctx } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });
    const project = ctx.doc.getState().project;

    expect(() => withMergedVertices(project, new Map([["a0", "a2"]]))).toThrow(/folds face/);

    const zipped = withMergedVertices(
      project,
      new Map([
        ["a1", "b0"],
        ["a2", "b3"],
      ]),
    );
    const mesh = projectDataToMesh(zipped);
    const edge = mesh.findEdgeBetween("b0", "b3")!;
    expect(mesh.isBoundaryEdge(edge.id)).toBe(false);
    expect(mesh.getEffectiveEdgeState(edge.id)).toBe("cross");
  });

  test("preserves existing 'right' crossing chiralities across vertex merges", () => {
    const mesh = new HalfEdgeMesh();
    const a0 = mesh.addVertex({ x: 0, y: 0 }, 0, "a0").id;
    const a1 = mesh.addVertex({ x: 100, y: 0 }, 0, "a1").id;
    const a2 = mesh.addVertex({ x: 100, y: 100 }, 0, "a2").id;
    const a3 = mesh.addVertex({ x: 0, y: 100 }, 0, "a3").id;
    const b1 = mesh.addVertex({ x: 200, y: 0 }, 0, "b1").id;
    const b2 = mesh.addVertex({ x: 200, y: 100 }, 0, "b2").id;
    mesh.addFace([a0, a1, a2, a3], "f0");
    mesh.addFace([a1, b1, b2, a2], "f1");
    // Disconnected square c next to b to merge into b1/b2
    const c0 = mesh.addVertex({ x: 250, y: 0 }, 0, "c0").id;
    const c1 = mesh.addVertex({ x: 350, y: 0 }, 0, "c1").id;
    const c2 = mesh.addVertex({ x: 350, y: 100 }, 0, "c2").id;
    const c3 = mesh.addVertex({ x: 250, y: 100 }, 0, "c3").id;
    mesh.addFace([c0, c1, c2, c3], "f2");

    let project = meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS);
    project = withProjectEdgeChirality(project, ["a1", "a2"], "right");

    const merged = withMergedVertices(
      project,
      new Map([
        ["c0", "b1"],
        ["c3", "b2"],
      ]),
    );
    const mergedMesh = projectDataToMesh(merged);
    expect(mergedMesh.getEdgeChirality(mergedMesh.findEdgeBetween("a1", "a2")!.id)).toBe("right");
  });

  test("a seam survives dragging its vertex, and merging that vertex into another", () => {
    const { ctx, controller } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 }, c: { x: 200, y: 150 } });
    drag(controller, { x: 100, y: 0 }, { x: 150, y: 0 });
    drag(controller, { x: 100, y: 100 }, { x: 150, y: 100 });
    ctx.doc.getState().setProject(withProjectSeams(ctx.doc.getState().project, [["b0", "b3"]]));
    const seams = () => ctx.doc.getState().project.edgeStates.filter((e) => e.seam).map((e) => [...e.vertices].sort());

    drag(controller, { x: 150, y: 100 }, { x: 160, y: 130 });
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === "b3")).toMatchObject({ x: 160, y: 130 });
    expect(seams()).toEqual([["b0", "b3"]]);

    const merged = withMergedVertices(ctx.doc.getState().project, new Map([["b3", "c0"]]));
    expect(merged.edgeStates.filter((e) => e.seam).map((e) => [...e.vertices].sort())).toEqual([["b0", "c0"]]);
  });
});

describe("vertex merge: moved turns", () => {
  /** Squares `a` and `b` with a gap between them; `a` has moved turns on three sides, `b` on the side facing `a`. */
  function movedSquares() {
    const { ctx } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });
    const project = ctx.doc.getState().project;
    return {
      ...project,
      turnPositions: [
        { vertices: ["a0", "a1"], side: "left", along: 0.1, inward: -0.2 },
        { vertices: ["a2", "a1"], side: "right", along: 0.3, inward: -0.4 },
        { vertices: ["a3", "a0"], side: "left", along: -0.1, inward: 0.25 },
        { vertices: ["b3", "b0"], side: "left", along: 0.2, inward: -0.3 },
      ],
    } satisfies typeof project;
  }

  const turnOf = (mesh: HalfEdgeMesh, from: string, to: string) => mesh.getTurnPosition(mesh.findHalfEdgeBetween(from, to)!.id);

  test("moved turns follow their edges when a vertex is merged into another", () => {
    const merged = withMergedVertices(movedSquares(), new Map([["a1", "b0"]]));
    const mesh = projectDataToMesh(merged);

    expect(turnOf(mesh, "a0", "b0")).toEqual({ along: 0.1, inward: -0.2 });
    expect(turnOf(mesh, "b0", "a2")).toEqual({ along: 0.3, inward: -0.4 });
    expect(turnOf(mesh, "a3", "a0")).toEqual({ along: -0.1, inward: 0.25 });
    expect(turnOf(mesh, "b3", "b0")).toEqual({ along: 0.2, inward: -0.3 });
    expect(merged.turnPositions).toHaveLength(4);
  });

  test("boundary edges zipped into a crossing lose their moved turns", () => {
    const merged = withMergedVertices(
      movedSquares(),
      new Map([
        ["a1", "b0"],
        ["a2", "b3"],
      ]),
    );
    const mesh = projectDataToMesh(merged);

    expect(mesh.getEffectiveEdgeState(mesh.findEdgeBetween("b0", "b3")!.id)).toBe("cross");
    expect(turnOf(mesh, "b0", "b3")).toBeUndefined();
    expect(turnOf(mesh, "b3", "b0")).toBeUndefined();
    expect(turnOf(mesh, "a0", "b0")).toEqual({ along: 0.1, inward: -0.2 });
    expect(turnOf(mesh, "a3", "a0")).toEqual({ along: -0.1, inward: 0.25 });
    expect(merged.turnPositions).toHaveLength(2);
  });

  test("a merge without moved turns adds no field", () => {
    const { ctx } = makeSquaresContext({ a: { x: 0, y: 0 }, b: { x: 150, y: 0 } });
    expect("turnPositions" in withMergedVertices(ctx.doc.getState().project, new Map([["a1", "b0"]]))).toBe(false);
  });
});
