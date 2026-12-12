import { describe, expect, test } from "bun:test";
import type { EditorContext } from "../../index.ts";
import { startCoonsStaging, startStampStaging } from "../index.ts";
import { click, makeGridContext } from "./toolTestFixtures.ts";

/** A grid document with one edit to undo: the edge at (100, 50) toggled. */
function makeEdited() {
  const made = makeGridContext();
  const projectOf = () => made.ctx.doc.getState().project;
  const original = projectOf();
  made.ctx.ui.getState().setActiveTool("breakline");
  click(made.controller, { x: 100, y: 50 });
  const edited = projectOf();
  expect(edited).not.toBe(original);
  return { ...made, projectOf, original, edited };
}

const cornersOf = (ctx: EditorContext) => ctx.transient.getState().drawDraft.points.map((p) => p.position);

describe("undo and redo taps", () => {
  test("step the document back and forward", () => {
    const { controller, projectOf, original, edited } = makeEdited();
    controller.onHistoryTap("undo");
    expect(projectOf()).toEqual(original);
    controller.onHistoryTap("redo");
    expect(projectOf()).toEqual(edited);
  });

  for (const drawMode of ["quad", "polygon"] as const) {
    test(`take back placed ${drawMode} corners before touching the document`, () => {
      const { ctx, controller, projectOf, original, edited } = makeEdited();
      ctx.ui.getState().setActiveTool("draw");
      ctx.ui.getState().setDrawMode(drawMode);
      click(controller, { x: 300, y: 0 });
      click(controller, { x: 400, y: 0 });

      controller.onHistoryTap("redo");
      expect(cornersOf(ctx)).toEqual([{ x: 300, y: 0 }, { x: 400, y: 0 }]);
      controller.onHistoryTap("undo");
      expect(cornersOf(ctx)).toEqual([{ x: 300, y: 0 }]);
      controller.onHistoryTap("undo");
      expect(cornersOf(ctx)).toEqual([]);
      expect(projectOf()).toBe(edited);

      controller.onHistoryTap("undo");
      expect(projectOf()).toEqual(original);
    });
  }

  test("do nothing while a stamp is staged", () => {
    const { ctx, controller, projectOf, original, edited } = makeEdited();
    startStampStaging(ctx, original);
    const { stampDraft } = ctx.transient.getState();
    controller.onHistoryTap("undo");
    expect(projectOf()).toBe(edited);
    expect(ctx.transient.getState().stampDraft).toBe(stampDraft);
  });

  test("step the document while a Coons patch is staged, keeping the patch", () => {
    const { ctx, controller, projectOf, original } = makeEdited();
    startCoonsStaging(ctx, { rows: 2, cols: 2 });
    controller.onHistoryTap("undo");
    expect(projectOf()).toEqual(original);
    expect(ctx.transient.getState().coonsDraft).not.toBeNull();
  });
});
