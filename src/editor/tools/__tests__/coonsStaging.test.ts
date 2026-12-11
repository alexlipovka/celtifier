import { describe, expect, test } from "bun:test";
import {
  applyCoonsStaging,
  cancelCoonsStaging,
  getCoonsDraftPreview,
  setCoonsGrid,
  setCoonsPreset,
  startCoonsStaging,
} from "../index.ts";
import { selectEditorTool } from "../../../ui/useKeyboardShortcuts.ts";
import { makeGridContext } from "./toolTestFixtures.ts";

// The default draft is a 400x300 patch centred on the origin: TL (-200,-150), BR (200,150).
function makeStaging() {
  const made = makeGridContext({ x: -100, y: -100 });
  startCoonsStaging(made.ctx, { preset: "rectangle", rows: 4, cols: 4 });
  return made;
}

describe("Coons Patch staging", () => {
  test("starting staging creates a draft with a valid live preview", () => {
    const { ctx } = makeStaging();
    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.rows).toBe(4);
    const preview = getCoonsDraftPreview(draft);
    expect(preview.valid).toBe(true);
    expect(preview.points).toHaveLength(5);
  });

  test("dragging a corner carries its two handles and clears the preset", () => {
    const { ctx, controller } = makeStaging();
    const before = ctx.transient.getState().coonsDraft!.controls;
    controller.onPointerDown({ x: -200, y: -150 });
    expect(ctx.transient.getState().coonsDraft!.activeHandle).toEqual({ kind: "corner", index: 0 });
    controller.onPointerMove({ x: -230, y: -160 });
    controller.onPointerUp({ x: -230, y: -160 });

    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.controls.corners[0]).toEqual({ x: -230, y: -160 });
    expect(draft.controls.handles.top[0]).toEqual({ x: before.handles.top[0].x - 30, y: before.handles.top[0].y - 10 });
    expect(draft.controls.handles.left[0]).toEqual({ x: before.handles.left[0].x - 30, y: before.handles.left[0].y - 10 });
    expect(draft.controls.handles.top[1]).toEqual(before.handles.top[1]);
    expect(draft.preset).toBeNull();
    expect(draft.activeHandle).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("dragging a tangent handle moves only that handle, grid-snapped", () => {
    const { ctx, controller } = makeStaging();
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(25);
    const handle = ctx.transient.getState().coonsDraft!.controls.handles.bottom[1];
    controller.onPointerDown(handle);
    controller.onPointerMove({ x: handle.x + 3, y: handle.y + 38 });
    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.activeHandle).toEqual({ kind: "handle", side: "bottom", index: 1 });
    expect(draft.controls.handles.bottom[1]).toEqual({
      x: Math.round((handle.x + 3) / 25) * 25,
      y: Math.round((handle.y + 38) / 25) * 25,
    });
  });

  test("Apply commits the patch as one undo step and ends staging", () => {
    const { ctx } = makeStaging();
    expect(applyCoonsStaging(ctx)).toEqual({ ok: true });
    const project = ctx.doc.getState().project;
    expect(project.faces).toHaveLength(16);
    expect(project.generator?.kind).toBe("coonsPatch");
    expect(ctx.transient.getState().coonsDraft).toBeNull();
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
  });

  test("Enter applies; Escape and Cancel discard", () => {
    const enter = makeStaging();
    enter.controller.onKeyDown("Enter");
    expect(enter.ctx.doc.getState().project.faces).toHaveLength(16);

    const esc = makeStaging();
    esc.controller.onKeyDown("Escape");
    expect(esc.ctx.transient.getState().coonsDraft).toBeNull();
    expect(esc.ctx.doc.getState().project.faces).toHaveLength(4);

    const cancel = makeStaging();
    cancelCoonsStaging(cancel.ctx);
    expect(cancel.ctx.transient.getState().coonsDraft).toBeNull();
    expect(cancel.ctx.doc.getState().canUndo()).toBe(false);
  });

  test("switching tools keeps the staged patch; Escape still discards it", () => {
    const { ctx, controller } = makeStaging();
    controller.onPointerDown({ x: -200, y: -150 });
    controller.onPointerMove({ x: -230, y: -160 });

    selectEditorTool(ctx, "draw", controller);
    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.controls.corners[0]).toEqual({ x: -230, y: -160 });
    expect(draft.activeHandle).toBeNull();
    expect(ctx.ui.getState().activeTool).toBe("draw");

    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().coonsDraft).toBeNull();
  });

  test("an invalid patch is blocked: red preview cells, warning, nothing committed", () => {
    const { ctx, controller } = makeStaging();
    controller.onPointerDown({ x: -200, y: -150 });
    controller.onPointerMove({ x: 260, y: 220 });
    controller.onPointerUp({ x: 260, y: 220 });
    const preview = getCoonsDraftPreview(ctx.transient.getState().coonsDraft!);
    expect(preview.valid).toBe(false);
    expect(preview.invalidCells.length).toBeGreaterThan(0);

    const res = applyCoonsStaging(ctx);
    expect(res.ok).toBe(false);
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
    expect(ctx.transient.getState().coonsDraft).not.toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("rows/cols and presets update the draft; bad sizes are rejected", () => {
    const { ctx } = makeStaging();
    expect(setCoonsGrid(ctx, 2, 3)).toEqual({ ok: true });
    expect(ctx.transient.getState().coonsDraft).toMatchObject({ rows: 2, cols: 3 });
    expect(setCoonsGrid(ctx, 0, 3).ok).toBe(false);
    expect(ctx.transient.getState().coonsDraft).toMatchObject({ rows: 2, cols: 3 });

    const rect = ctx.transient.getState().coonsDraft!.controls;
    setCoonsPreset(ctx, "arch");
    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.preset).toBe("arch");
    expect(draft.rows).toBe(2);
    expect(draft.controls).not.toEqual(rect);
  });

  test("staging captures the pointer and suspends symmetry", () => {
    const { ctx, controller } = makeStaging();
    ctx.ui.getState().setSymmetry({ mode: "d1" });
    controller.onPointerDown({ x: 0, y: 0 }); // gizmo origin and a mesh vertex, but no Coons handle
    expect(ctx.transient.getState().symmetryGizmoDrag).toBeNull();
    expect(ctx.transient.getState().vertexDrag).toBeNull();
    controller.onPointerUp({ x: 0, y: 0 });
    expect(ctx.doc.getState().canUndo()).toBe(false);

    ctx.ui.getState().setActiveTool("deleteFace");
    controller.onPointerDown({ x: -50, y: -50 });
    controller.onPointerUp({ x: -50, y: -50 });
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
  });
});
