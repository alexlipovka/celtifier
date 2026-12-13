import { describe, expect, test } from "bun:test";
import type { Vec2 } from "../../../core/index.ts";
import { click, edgeAt, hasVertex, makeGridContext } from "./toolTestFixtures.ts";

function makeExtrude(origin: Vec2 = { x: 0, y: 0 }, rows = 1, cols = 1) {
  const made = makeGridContext(origin, rows, cols);
  made.ctx.ui.getState().setActiveTool("extrude");
  return made;
}

describe("Extrude tool", () => {
  test("hovers only boundary edges and drags out a quad committed as 1 undo step", () => {
    const { ctx, controller } = makeExtrude({ x: 0, y: 0 }, 1, 2);
    const mesh = ctx.doc.getState().getDerived().mesh;
    controller.onPointerMove({ x: 100, y: 50 });
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
    controller.onPointerMove({ x: 50, y: 0 });
    expect(ctx.transient.getState().hoveredEdgeId).toBe(edgeAt(mesh, { x: 0, y: 0 }, { x: 100, y: 0 }));

    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 55, y: -60 });
    const draft = ctx.transient.getState().extrudeDraft!;
    expect(draft.valid).toBe(true);
    expect([draft.p0, draft.p1].sort((a, b) => a.x - b.x)).toEqual([{ x: 5, y: -60 }, { x: 105, y: -60 }]);
    controller.onPointerUp({ x: 55, y: -60 });

    expect(ctx.transient.getState().extrudeDraft).toBeNull();
    expect(ctx.doc.getState().project.faces).toHaveLength(3);
    expect(hasVertex(ctx, { x: 105, y: -60 })).toBe(true);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
  });

  test("pressing on an interior edge starts nothing", () => {
    const { ctx, controller } = makeExtrude({ x: 0, y: 0 }, 1, 2);
    controller.onPointerDown({ x: 100, y: 50 });
    expect(ctx.transient.getState().extrudeDraft).toBeNull();
  });

  test("Shift locks the offset to the outward normal and grid snap rounds it", () => {
    const { ctx, controller } = makeExtrude();
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(25);
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 57, y: -62 });
    expect(ctx.transient.getState().extrudeDraft!.offset).toEqual({ x: 0, y: -50 });
    controller.onPointerMove({ x: 90, y: -40 }, { shiftKey: true });
    expect(ctx.transient.getState().extrudeDraft!.offset).toEqual({ x: 0, y: -50 });
    expect(ctx.transient.getState().extrudeDraft!.normalLocked).toBe(true);
    controller.onPointerUp({ x: 90, y: -40 });
    expect(hasVertex(ctx, { x: 100, y: -50 })).toBe(true);
    expect(hasVertex(ctx, { x: 0, y: -50 })).toBe(true);
  });

  test("the lock-to-normal toggle locks without Shift, and Shift then frees the offset", () => {
    const { ctx, controller } = makeExtrude();
    ctx.ui.getState().setLockToNormal(true);
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 90, y: -40 });
    expect(ctx.transient.getState().extrudeDraft!.normalLocked).toBe(true);
    expect(ctx.transient.getState().extrudeDraft!.offset).toEqual({ x: 0, y: -40 });
    controller.onPointerMove({ x: 90, y: -40 }, { shiftKey: true });
    expect(ctx.transient.getState().extrudeDraft!.normalLocked).toBe(false);
    expect(ctx.transient.getState().extrudeDraft!.offset).toEqual({ x: 40, y: -40 });
    controller.onPointerUp({ x: 90, y: -40 });
  });

  test("snap-welds the pulled corners onto nearby vertices", () => {
    const { ctx, controller } = makeExtrude({ x: 0, y: 0 }, 2, 2);
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: 150, y: 50 }); // remove the top-right cell
    ctx.ui.getState().setActiveTool("extrude");

    controller.onPointerDown({ x: 100, y: 50 });
    controller.onPointerMove({ x: 196, y: 53 });
    const draft = ctx.transient.getState().extrudeDraft!;
    expect(draft.valid).toBe(true);
    expect(draft.weldV0Id ?? draft.weldV1Id).not.toBeNull();
    expect([draft.p0, draft.p1]).toContainEqual({ x: 200, y: 100 });
    controller.onPointerUp({ x: 196, y: 53 });

    expect(ctx.doc.getState().project.faces).toHaveLength(4);
    expect(hasVertex(ctx, { x: 196, y: 103 })).toBe(false);
  });

  test("does not weld the pulled corners when vertex snap is off", () => {
    const { ctx, controller } = makeExtrude({ x: 0, y: 0 }, 2, 2);
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: 150, y: 50 }); // remove the top-right cell
    ctx.ui.getState().setActiveTool("extrude");
    ctx.ui.getState().setVertexSnapEnabled(false);

    controller.onPointerDown({ x: 100, y: 50 });
    controller.onPointerMove({ x: 196, y: 47 });
    const draft = ctx.transient.getState().extrudeDraft!;
    expect(draft.valid).toBe(true);
    expect([draft.weldV0Id, draft.weldV1Id]).toEqual([null, null]);
    controller.onPointerUp({ x: 196, y: 47 });

    expect(ctx.doc.getState().project.faces).toHaveLength(4);
    expect(hasVertex(ctx, { x: 196, y: 97 })).toBe(true);
  });

  test("an invalid quad previews red, warns, and commits nothing", () => {
    const { ctx, controller } = makeExtrude();
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 50, y: 60 }); // pulled back over its own face
    const draft = ctx.transient.getState().extrudeDraft!;
    expect(draft.valid).toBe(false);
    expect(draft.error).not.toBeNull();
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
    controller.onPointerUp({ x: 50, y: 60 });
    expect(ctx.transient.getState().extrudeDraft).toBeNull();
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("Escape cancels the drag", () => {
    const { ctx, controller } = makeExtrude();
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 50, y: -60 });
    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().extrudeDraft).toBeNull();
    controller.onPointerUp({ x: 50, y: -60 });
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
  });

  test("replicates across the active symmetry", () => {
    const { ctx, controller } = makeExtrude({ x: -100, y: -100 }, 2, 2);
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    controller.onPointerDown({ x: -100, y: -50 });
    controller.onPointerMove({ x: -160, y: -50 });
    controller.onPointerUp({ x: -160, y: -50 });
    expect(ctx.doc.getState().project.faces).toHaveLength(6);
    expect(hasVertex(ctx, { x: 160, y: -100 })).toBe(true);
  });

  test("extruding onto a cut boundary edge prunes the cut flag", () => {
    const { ctx, controller } = makeExtrude();
    const mesh0 = ctx.doc.getState().getDerived().mesh;
    const bottom = mesh0.findNearestEdge({ x: 50, y: 0 })!.edge;
    const [b0, b1] = mesh0.getEdgeEndpoints(bottom.id);

    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setActiveTool("strand");
    ctx.ui.getState().setStrandMode("cut");
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerUp({ x: 50, y: 0 });
    expect(ctx.doc.getState().getDerived().mesh.isEdgeCut(bottom.id)).toBe(true);

    ctx.ui.getState().setActiveTool("extrude");
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerMove({ x: 50, y: -60 });
    controller.onPointerUp({ x: 50, y: -60 });
    const meshAfter = ctx.doc.getState().getDerived().mesh;
    const shared = meshAfter.findEdgeBetween(b0.id, b1.id)!;
    expect(meshAfter.isBoundaryEdge(shared.id)).toBe(false);
    expect(meshAfter.isEdgeCut(shared.id)).toBe(false);
    expect(ctx.doc.getState().getDerived().topology.openStrandCount).toBe(0);
  });
});
