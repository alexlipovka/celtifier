import { describe, expect, test } from "bun:test";
import { startCoonsStaging } from "../../editor/tools/index.ts";
import type { ZoneDraftState } from "../../editor/index.ts";
import { click, makeGridContext } from "../../editor/tools/__tests__/toolTestFixtures.ts";
import { handleEditorKeyDown } from "../useKeyboardShortcuts.ts";
import { readActionStripState, resolveActionStrip, runActionStripAction } from "../actionStrip.ts";

function stripFor(ctx: ReturnType<typeof makeGridContext>["ctx"]) {
  return resolveActionStrip(readActionStripState(ctx.ui.getState(), ctx.transient.getState()));
}

describe("action strip", () => {
  test("is empty when nothing is in progress", () => {
    const { ctx } = makeGridContext();
    expect(stripFor(ctx)).toEqual([]);
  });

  test("polygon draw offers undo point, close and cancel", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("polygon");
    click(controller, { x: 400, y: 0 });

    expect(stripFor(ctx).map((a) => [a.id, a.enabled])).toEqual([
      ["undoPoint", true],
      ["closePolygon", false],
      ["cancelDraw", true],
    ]);
  });

  test("undo point removes the last polygon corner", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("polygon");
    click(controller, { x: 400, y: 0 });
    click(controller, { x: 500, y: 0 });

    runActionStripAction("undoPoint", controller);

    expect(ctx.transient.getState().drawDraft.points).toHaveLength(1);
  });

  test("close commits the polygon and the strip disappears", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("polygon");
    const facesBefore = ctx.doc.getState().project.faces.length;
    click(controller, { x: 200, y: 0 });
    click(controller, { x: 300, y: 0 });
    click(controller, { x: 300, y: 100 });
    click(controller, { x: 200, y: 100 });
    expect(stripFor(ctx).find((a) => a.id === "closePolygon")?.enabled).toBe(true);

    runActionStripAction("closePolygon", controller);

    expect(ctx.doc.getState().project.faces.length).toBe(facesBefore + 1);
    expect(stripFor(ctx)).toEqual([]);
  });

  test("zone editing offers merge, undo, done and cancel", () => {
    const { ctx } = makeGridContext();
    const draft = { isMerging: false, pickedZone: null, edits: [] } as unknown as ZoneDraftState;
    ctx.transient.getState().setZoneDraft(draft);
    expect(stripFor(ctx).map((a) => [a.label, a.enabled])).toEqual([
      ["Merge", true],
      ["Undo", false],
      ["Done", true],
      ["Cancel", true],
    ]);
    ctx.transient.getState().setZoneDraft({ ...draft, isMerging: true, pickedZone: 1 });
    expect(stripFor(ctx).slice(0, 2).map((a) => [a.label, a.enabled])).toEqual([
      ["Stop merging", true],
      ["Undo", true],
    ]);
  });

  test("keys act on the zones while they are edited, not on the mesh or the tools", () => {
    const { ctx, controller } = makeGridContext();
    const edits = [{ kind: "hide", at: { x: 0, y: 0 } }];
    ctx.transient.getState().setZoneDraft({ isMerging: false, pickedZone: null, edits } as unknown as ZoneDraftState);
    const press = (key: string, target: unknown = null, extra = {}) =>
      handleEditorKeyDown(
        { key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, target, preventDefault: () => {}, ...extra },
        ctx,
        { fitToView: () => {}, toolController: controller },
      );
    const { project } = ctx.doc.getState();
    const { activeTool } = ctx.ui.getState();

    press("m");
    expect(ctx.transient.getState().zoneDraft!.isMerging).toBe(true);
    press("d");
    expect(ctx.ui.getState().activeTool).toBe(activeTool);
    // Enter on a focused button is for the button.
    expect(press("Enter", { tagName: "BUTTON" })).toBe(false);
    press("y", null, { ctrlKey: true });
    expect(ctx.transient.getState().zoneDraft!.edits).toHaveLength(1);
    expect(ctx.doc.getState().project).toBe(project);
    press("Escape");
    expect(ctx.transient.getState().zoneDraft).toBeNull();
  });

  test("cancel drops the polygon draft", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("polygon");
    click(controller, { x: 400, y: 0 });

    runActionStripAction("cancelDraw", controller);

    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
    expect(stripFor(ctx)).toEqual([]);
  });

  test("quad draw shows no strip", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("quad");
    click(controller, { x: 400, y: 0 });
    expect(stripFor(ctx)).toEqual([]);
  });

  test("Coons staging offers apply and cancel, and apply adds the patch", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    startCoonsStaging(ctx, { preset: "rectangle", rows: 4, cols: 4 });
    expect(stripFor(ctx).map((a) => a.id)).toEqual(["applyCoons", "cancelCoons"]);
    const facesBefore = ctx.doc.getState().project.faces.length;

    runActionStripAction("applyCoons", controller);

    expect(ctx.transient.getState().coonsDraft).toBeNull();
    expect(ctx.doc.getState().project.faces.length).toBeGreaterThan(facesBefore);
  });

  test("Coons cancel leaves the document untouched", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    startCoonsStaging(ctx, { preset: "rectangle", rows: 4, cols: 4 });

    runActionStripAction("cancelCoons", controller);

    expect(ctx.transient.getState().coonsDraft).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("a pinned strand in the select tool can be unpinned", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setPinnedStrandId("s1");
    expect(stripFor(ctx).map((a) => a.id)).toEqual(["unpin"]);

    runActionStripAction("unpin", controller);

    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
  });

  test("selected vertices in the select tool can be deleted or deselected", () => {
    const { ctx, controller } = makeGridContext();
    const { project } = ctx.doc.getState();
    ctx.ui.getState().setPinnedStrandId("s1");
    ctx.transient.getState().setSelectedVertexIds(project.faces[0]!.vertexIds);
    expect(stripFor(ctx).map((a) => a.id)).toEqual(["deleteSelection", "deselect"]);

    runActionStripAction("deleteSelection", controller);
    expect(ctx.doc.getState().project.faces).toHaveLength(project.faces.length - 1);

    ctx.transient.getState().setSelectedVertexIds([project.vertices[0]!.id]);
    runActionStripAction("deselect", controller);
    expect(ctx.transient.getState().selectedVertexIds).toEqual([]);
  });

  test("shows nothing in the 3D view", () => {
    const { ctx } = makeGridContext();
    ctx.ui.getState().setPinnedStrandId("s1");
    ctx.ui.getState().setViewMode("3d");
    expect(stripFor(ctx)).toEqual([]);
  });
});
