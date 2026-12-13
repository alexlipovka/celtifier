import { describe, expect, test } from "bun:test";
import type { Vec2 } from "../../../core/index.ts";
import { hitTestStrand } from "../../pipeline.ts";
import { getSymmetryGizmoHandles, startCoonsStaging } from "../index.ts";
import type { EditorToolController } from "../toolController.ts";
import { edgeAt, makeGridContext } from "./toolTestFixtures.ts";

const touch = { pointerType: "touch" } as const;

function touchDrag(controller: EditorToolController, from: Vec2, to: Vec2): void {
  controller.onPointerDown(from, touch);
  controller.onPointerMove(to, touch);
  controller.onPointerUp(to, touch);
}

describe("draw on touch", () => {
  function makeDrawContext() {
    const made = makeGridContext();
    const ui = made.ctx.ui.getState();
    ui.setActiveTool("draw");
    ui.setVertexSnapEnabled(true);
    ui.setVertexSnapRadiusPx(12);
    ui.setGridSnapEnabled(false);
    return made;
  }

  test("pressing previews the snapped corner without placing it", () => {
    const { ctx, controller } = makeDrawContext();
    controller.onPointerDown({ x: 205, y: 3 }, touch);
    const draft = ctx.transient.getState().drawDraft;
    expect(draft.points).toHaveLength(0);
    expect(draft.cursorPos).toEqual({ x: 200, y: 0 });
  });

  test("lifting places the corner where the drag ended", () => {
    const { ctx, controller } = makeDrawContext();
    touchDrag(controller, { x: 300, y: 50 }, { x: 203, y: 2 });
    expect(ctx.transient.getState().drawDraft.points).toEqual([
      { position: { x: 200, y: 0 }, snappedVertexId: expect.any(String) },
    ]);
  });

  test("a finger snaps to a vertex from twice as far as a pen", () => {
    for (const [pointerType, snaps] of [["touch", true], ["pen", false]] as const) {
      const { ctx, controller } = makeDrawContext();
      controller.onPointerDown({ x: 220, y: 0 }, { pointerType });
      expect(ctx.transient.getState().drawDraft.snapTargetVertexId !== null).toBe(snaps);
    }
  });

  test("a finger closes a polygon from twice as far from its start", () => {
    const { ctx, controller } = makeDrawContext();
    ctx.ui.getState().setDrawMode("polygon");
    const faceCount = ctx.doc.getState().project.faces.length;
    for (const corner of [{ x: 500, y: 500 }, { x: 600, y: 500 }, { x: 600, y: 600 }, { x: 520, y: 500 }]) {
      touchDrag(controller, corner, corner);
    }
    expect(ctx.doc.getState().project.faces).toHaveLength(faceCount + 1);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
  });

  test("lifting a finger or pen clears the snap preview but keeps placed corners", () => {
    for (const pointerType of ["touch", "pen"] as const) {
      const { ctx, controller } = makeDrawContext();
      const mods = { pointerType };
      controller.onPointerDown({ x: 300, y: 50 }, mods);
      controller.onPointerMove({ x: 203, y: 2 }, mods);
      controller.onPointerUp({ x: 203, y: 2 }, mods);
      const draft = ctx.transient.getState().drawDraft;
      expect(draft.points).toHaveLength(1);
      expect(draft.cursorPos).toBeNull();
      expect(draft.snapTargetVertexId).toBeNull();
      expect(draft.snappedToGrid).toBe(false);
    }
  });

  test("a system cancel mid-press abandons only the corner in progress", () => {
    for (const pointerType of ["touch", "pen"] as const) {
      const { ctx, controller } = makeDrawContext();
      const mods = { pointerType };
      touchDrag(controller, { x: 300, y: 50 }, { x: 200, y: 0 });
      touchDrag(controller, { x: 300, y: 50 }, { x: 300, y: 0 });
      controller.onPointerDown({ x: 250, y: 80 }, mods);
      controller.onPointerMove({ x: 300, y: 100 }, mods);
      controller.onPointerCancel(mods);
      const draft = ctx.transient.getState().drawDraft;
      expect(draft.points.map((p) => p.position)).toEqual([
        { x: 200, y: 0 },
        { x: 300, y: 0 },
      ]);
      expect(draft.cursorPos).toBeNull();
    }
  });

  test("a system cancel during a touch extrude drops the draft", () => {
    const { ctx, controller } = makeDrawContext();
    ctx.ui.getState().setActiveTool("extrude");
    controller.onPointerDown({ x: 50, y: 0 }, touch);
    controller.onPointerMove({ x: 50, y: -40 }, touch);
    expect(ctx.transient.getState().extrudeDraft).not.toBeNull();
    const faces = ctx.doc.getState().project.faces.length;
    controller.onPointerCancel(touch);
    expect(ctx.transient.getState().extrudeDraft).toBeNull();
    expect(ctx.doc.getState().project.faces).toHaveLength(faces);
  });

  test("undoing a point after a lift does not bring the snap preview back", () => {
    const { ctx, controller } = makeDrawContext();
    touchDrag(controller, { x: 300, y: 50 }, { x: 200, y: 0 });
    touchDrag(controller, { x: 300, y: 50 }, { x: 300, y: 0 });
    controller.onKeyDown("Backspace");
    const draft = ctx.transient.getState().drawDraft;
    expect(draft.points).toHaveLength(1);
    expect(draft.cursorPos).toBeNull();
  });

  test("a quad drawn by four touch drags commits on the last lift", () => {
    const { ctx, controller } = makeDrawContext();
    ctx.ui.getState().setDrawMode("quad");
    touchDrag(controller, { x: 210, y: 10 }, { x: 200, y: 0 });
    touchDrag(controller, { x: 290, y: 10 }, { x: 300, y: 0 });
    touchDrag(controller, { x: 290, y: 90 }, { x: 300, y: 100 });
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
    touchDrag(controller, { x: 210, y: 90 }, { x: 200, y: 100 });
    expect(ctx.doc.getState().project.faces).toHaveLength(5);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
  });

  test("mouse still places the corner on press", () => {
    const { ctx, controller } = makeDrawContext();
    controller.onPointerDown({ x: 300, y: 50 }, { pointerType: "mouse" });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(1);
    controller.onPointerUp({ x: 300, y: 50 }, { pointerType: "mouse" });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(1);
  });
});

describe("highlights on touch press", () => {
  function strandPointAwayFromVertices(ctx: ReturnType<typeof makeGridContext>["ctx"]): Vec2 {
    const derived = ctx.doc.getState().getDerived();
    return derived.strandPolylines[0]!.points.find((pt) =>
      derived.mesh.getVertices().every((v) => Math.hypot(pt.x - v.x, pt.y - v.y) > 30),
    )!;
  }

  test("pressing a strand in Select highlights it and lifting pins it and drops the highlight", () => {
    const { ctx, controller } = makeGridContext();
    const strandPt = strandPointAwayFromVertices(ctx);
    controller.onPointerDown(strandPt, touch);
    const pressed = ctx.transient.getState().hoveredStrandId;
    expect(pressed).not.toBeNull();
    controller.onPointerUp(strandPt, touch);
    expect(ctx.ui.getState().pinnedStrandId).toBe(pressed);
    expect(ctx.transient.getState().hoveredStrandId).toBeNull();
  });

  test("pressing a vertex in Select highlights it until the lift", () => {
    const { ctx, controller } = makeGridContext();
    controller.onPointerDown({ x: 100, y: 100 }, touch);
    expect(ctx.transient.getState().hoveredVertexId).not.toBeNull();
    controller.onPointerUp({ x: 100, y: 100 }, touch);
    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
  });

  test("pressing a boundary edge in Extrude highlights it until the lift", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("extrude");
    controller.onPointerDown({ x: 50, y: 0 }, touch);
    expect(ctx.transient.getState().hoveredEdgeId).not.toBeNull();
    controller.onPointerUp({ x: 50, y: 0 }, touch);
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
  });

  test("mouse hover stays after a click", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("extrude");
    controller.onPointerMove({ x: 50, y: 0 });
    controller.onPointerDown({ x: 50, y: 0 });
    controller.onPointerUp({ x: 50, y: 0 });
    expect(ctx.transient.getState().hoveredEdgeId).not.toBeNull();
  });
});

describe("touch pick radii", () => {
  const mouse = { pointerType: "mouse" } as const;

  test("a vertex 20px away is grabbed by touch but not by mouse", () => {
    const { ctx, controller } = makeGridContext();
    controller.onPointerDown({ x: 120, y: 100 }, mouse);
    expect(ctx.transient.getState().vertexDrag).toBeNull();
    controller.onPointerUp({ x: 120, y: 100 }, mouse);
    controller.onPointerDown({ x: 120, y: 100 }, touch);
    expect(ctx.transient.getState().vertexDrag?.originalPos).toEqual({ x: 100, y: 100 });
  });

  test("a strand about 15px away is pinned by a touch tap but not by a mouse click", () => {
    const { ctx, controller } = makeGridContext();
    const derived = ctx.doc.getState().getDerived();
    let near: Vec2 | null = null;
    for (let x = 30; x <= 170 && near === null; x += 1) {
      for (let y = 30; y <= 170 && near === null; y += 1) {
        const p = { x, y };
        const awayFromVertices = derived.mesh.getVertices().every((v) => Math.hypot(v.x - x, v.y - y) > 40);
        const strandDistAbout15 =
          hitTestStrand(derived.strandPolylines, p, 14) === null && hitTestStrand(derived.strandPolylines, p, 16) !== null;
        if (awayFromVertices && strandDistAbout15) {
          near = p;
        }
      }
    }
    expect(near).not.toBeNull();
    controller.onPointerDown(near!, mouse);
    controller.onPointerUp(near!, mouse);
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    controller.onPointerDown(near!, touch);
    controller.onPointerUp(near!, touch);
    expect(ctx.ui.getState().pinnedStrandId).not.toBeNull();
  });

  test("a boundary edge 20px away is picked by touch but not by mouse in Extrude", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("extrude");
    controller.onPointerDown({ x: 50, y: -20 }, mouse);
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
    controller.onPointerUp({ x: 50, y: -20 }, mouse);
    controller.onPointerDown({ x: 50, y: -20 }, touch);
    expect(ctx.transient.getState().extrudeDraft).not.toBeNull();
  });

  test("an interior edge 20px away is painted by a touch breakline stroke but not by mouse", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("wall");
    const edgeState = () => {
      const mesh = ctx.doc.getState().getDerived().mesh;
      return mesh.getEffectiveEdgeState(edgeAt(mesh, { x: 100, y: 0 }, { x: 100, y: 100 }));
    };
    controller.onPointerDown({ x: 120, y: 50 }, mouse);
    controller.onPointerUp({ x: 120, y: 50 }, mouse);
    expect(edgeState()).toBe("cross");
    controller.onPointerDown({ x: 120, y: 50 }, touch);
    controller.onPointerUp({ x: 120, y: 50 }, touch);
    expect(edgeState()).toBe("wall");
  });

  test("the symmetry gizmo angle handle 20px away is grabbed by touch but not by mouse", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 0 });
    const handle = getSymmetryGizmoHandles(ctx.ui.getState().symmetry, ctx.transient.getState().camera)!.angleHandle;
    const near = { x: handle.x + 20, y: handle.y };
    controller.onPointerDown(near, mouse);
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
    controller.onPointerUp(near, mouse);
    controller.onPointerDown(near, touch);
    expect(ctx.transient.getState().symmetryGizmoDrag?.kind).toBe("angle");
  });

  test("a Coons corner 20px away is grabbed by touch but not by mouse", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    startCoonsStaging(ctx, { preset: "rectangle", rows: 4, cols: 4 });
    controller.onPointerDown({ x: -220, y: -150 }, mouse);
    expect(ctx.transient.getState().coonsDraft!.activeHandle).toBeNull();
    controller.onPointerUp({ x: -220, y: -150 }, mouse);
    controller.onPointerDown({ x: -220, y: -150 }, touch);
    expect(ctx.transient.getState().coonsDraft!.activeHandle).toEqual({ kind: "corner", index: 0 });
  });
});
