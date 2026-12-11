import { describe, expect, test } from "bun:test";
import { getSymmetryGizmoHandles } from "../index.ts";
import { makeGridContext } from "./toolTestFixtures.ts";

function makeGizmoContext() {
  const made = makeGridContext({ x: -100, y: -100 });
  made.ctx.ui.getState().setSymmetry({ mode: "d1" });
  return made;
}

describe("symmetry gizmo in Select", () => {
  test("handles sit at the origin and a fixed screen distance along the angle", () => {
    const handles = getSymmetryGizmoHandles(
      { mode: "d1", order: 6, origin: { x: 10, y: 0 }, angleDeg: 90 },
      { x: 0, y: 0, zoom: 2 },
    )!;
    expect(handles.origin).toEqual({ x: 10, y: 0 });
    expect(handles.angleHandle.x).toBeCloseTo(10);
    expect(handles.angleHandle.y).toBeCloseTo(32);
    expect(getSymmetryGizmoHandles({ mode: "off", order: 6, origin: { x: 0, y: 0 }, angleDeg: 0 }, { x: 0, y: 0, zoom: 1 })).toBeNull();
  });

  test("dragging the origin moves it (grid-snapped) over a coincident vertex, outside undo history", () => {
    const { ctx, controller } = makeGizmoContext();
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(25);
    controller.onPointerDown({ x: 0, y: 0 });
    expect(ctx.transient.getState().symmetryGizmoDrag?.kind).toBe("origin");
    controller.onPointerMove({ x: 30, y: 20 });
    controller.onPointerUp({ x: 30, y: 20 });
    expect(ctx.ui.getState().symmetry.origin).toEqual({ x: 25, y: 25 });
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().project.vertices.some((v) => v.x === 0 && v.y === 0)).toBe(true);
  });

  test("dragging the angle handle rotates the axis; Shift snaps to 15 degrees", () => {
    const { ctx, controller } = makeGizmoContext();
    const handle = getSymmetryGizmoHandles(ctx.ui.getState().symmetry, ctx.transient.getState().camera)!.angleHandle;
    controller.onPointerDown(handle);
    expect(ctx.transient.getState().symmetryGizmoDrag?.kind).toBe("angle");
    controller.onPointerMove({ x: 0, y: 64 });
    expect(ctx.ui.getState().symmetry.angleDeg).toBeCloseTo(90);
    controller.onPointerMove({ x: 60, y: 40 }, { shiftKey: true }); // ~33.7 degrees
    expect(ctx.ui.getState().symmetry.angleDeg).toBeCloseTo(30);
    controller.onPointerUp({ x: 60, y: 40 });
    expect(ctx.ui.getState().symmetry.angleDeg).toBeCloseTo(30);
  });

  test("the snap-angle toggle snaps without Shift, and Shift then frees the angle", () => {
    const { ctx, controller } = makeGizmoContext();
    ctx.ui.getState().setSnapAngle(true);
    const handle = getSymmetryGizmoHandles(ctx.ui.getState().symmetry, ctx.transient.getState().camera)!.angleHandle;
    controller.onPointerDown(handle);
    // ~33.7 degrees
    controller.onPointerMove({ x: 60, y: 40 });
    expect(ctx.ui.getState().symmetry.angleDeg).toBeCloseTo(30);
    controller.onPointerMove({ x: 60, y: 40 }, { shiftKey: true });
    expect(ctx.ui.getState().symmetry.angleDeg).toBeCloseTo(33.69, 1);
    controller.onPointerUp({ x: 60, y: 40 });
  });

  test("Escape restores the origin and angle", () => {
    const { ctx, controller } = makeGizmoContext();
    controller.onPointerDown({ x: 0, y: 0 });
    controller.onPointerMove({ x: 40, y: 40 });
    controller.onKeyDown("Escape");
    expect(ctx.ui.getState().symmetry.origin).toEqual({ x: 0, y: 0 });
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
  });

  test("other tools and symmetry off ignore the gizmo", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    controller.onPointerDown({ x: 0, y: 0 });
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
    expect(ctx.transient.getState().vertexDrag).not.toBeNull();
    controller.onPointerUp({ x: 0, y: 0 });

    ctx.ui.getState().setSymmetry({ mode: "d1" });
    ctx.ui.getState().setActiveTool("deleteFace");
    controller.onPointerDown({ x: 60, y: 0 });
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
  });
});
