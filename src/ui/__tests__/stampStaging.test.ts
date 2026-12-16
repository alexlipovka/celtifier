import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { serializeProject } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { cancelStampStaging, startCoonsStaging, startStampStaging } from "../../editor/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import { makeGridContext } from "../../editor/tools/__tests__/toolTestFixtures.ts";
import { ActionBar, WorkspaceMenu } from "../ActionBar.tsx";
import { Inspector } from "../Inspector.tsx";
import { readActionStripState, resolveActionStrip, runActionStripAction } from "../actionStrip.ts";
import { resolveStatusReadout, stageStampFile } from "../studioHelpers.ts";
import { handleEditorKeyDown } from "../useKeyboardShortcuts.ts";
import type { ShortcutKeyboardEvent } from "../useKeyboardShortcuts.ts";

const stampProject = (): ProjectData => makeGridContext().ctx.doc.getState().project;

/** A 2x2 grid document with an identical ghost clear of it. */
function stage(x = 400, y = 300) {
  const made = makeGridContext();
  startStampStaging(made.ctx, stampProject());
  const transient = made.ctx.transient.getState();
  const draft = transient.stampDraft!;
  transient.setStampDraft({ ...draft, placement: { ...draft.placement, position: { x, y } } });
  return made;
}

const placementOf = (ctx: EditorContext) => ctx.transient.getState().stampDraft!.placement;

function keyEvent(key: string, extra: Partial<ShortcutKeyboardEvent> = {}): ShortcutKeyboardEvent {
  return {
    key,
    code: key === " " ? "Space" : "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    preventDefault: () => {},
    ...extra,
  };
}

describe("keyboard while a stamp is staged", () => {
  function press() {
    const made = stage();
    let fits = 0;
    const actions = { fitToView: () => void (fits += 1), toolController: made.controller };
    const key = (k: string, extra?: Partial<ShortcutKeyboardEvent>) =>
      handleEditorKeyDown(keyEvent(k, extra), made.ctx, actions);
    return { ...made, key, fits: () => fits };
  }

  test("R rotates, F flips instead of fitting the view, and Enter applies", () => {
    const { ctx, key, fits } = press();
    expect(key("r")).toBe(true);
    expect(placementOf(ctx).rotationDeg).toBe(90);
    expect(key("F", { shiftKey: true })).toBe(true);
    expect(placementOf(ctx).mirrored).toBe(true);
    expect(fits()).toBe(0);
    expect(key("Enter")).toBe(true);
    expect(ctx.transient.getState().stampDraft).toBeNull();
    expect(ctx.doc.getState().project.faces).toHaveLength(8);
    key("f");
    expect(fits()).toBe(1);
  });

  test("tool, overlay and undo shortcuts do nothing; Escape cancels", () => {
    const { ctx, key } = press();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 7 });
    const ui = ctx.ui.getState();
    for (const k of ["d", "x", "h", "m", "g"]) {
      key(k);
    }
    expect(key("z", { ctrlKey: true })).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe(ui.activeTool);
    expect(ctx.ui.getState().showMeshOverlay).toBe(ui.showMeshOverlay);
    expect(ctx.ui.getState().showGrid).toBe(ui.showGrid);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(7);
    expect(ctx.transient.getState().stampDraft).not.toBeNull();

    expect(key("Escape")).toBe(true);
    expect(ctx.transient.getState().stampDraft).toBeNull();
  });

  test("Space still pans, and browser shortcuts still reach the browser", () => {
    const { ctx, key } = press();
    expect(key(" ")).toBe(true);
    expect(ctx.transient.getState().spacePanning).toBe(true);
    expect(key("r", { ctrlKey: true })).toBe(false);
    expect(placementOf(ctx).rotationDeg).toBe(0);
  });
});

describe("toolbar undo and redo while staging", () => {
  /** A context with one step to undo and one to redo. */
  function withHistory() {
    const made = makeGridContext();
    const doc = made.ctx.doc.getState();
    doc.setRibbonParams({ ribbonWidth: 7 });
    doc.setRibbonParams({ ribbonWidth: 8 });
    doc.undo();
    return made;
  }

  function disabledButtons(ctx: EditorContext): string[] {
    // Static rendering reads each store's initial state.
    const { temporal } = ctx.doc;
    const live = {
      ...ctx,
      doc: Object.assign(() => {}, ctx.doc, { temporal: { ...temporal, getInitialState: temporal.getState } }),
      transient: { ...ctx.transient, getInitialState: ctx.transient.getState },
    } as unknown as EditorContext;
    const html = renderToStaticMarkup(createElement(ActionBar, { ctx: live, fitToView: () => {} }));
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    return ["Undo", "Redo"].filter((label) =>
      buttons.some((b) => b.includes(`aria-label="${label}"`) && b.includes("disabled")),
    );
  }

  const ribbonWidth = (ctx: EditorContext) => ctx.doc.getState().project.ribbon.ribbonWidth;

  function pressHistoryKey({ ctx, controller }: ReturnType<typeof makeGridContext>, key: string): void {
    handleEditorKeyDown(keyEvent(key, { ctrlKey: true }), ctx, { fitToView: () => {}, toolController: controller });
  }

  test("a staged stamp disables both buttons and both keys until it is cancelled", () => {
    const made = withHistory();
    expect(disabledButtons(made.ctx)).toEqual([]);

    startStampStaging(made.ctx, stampProject());
    expect(disabledButtons(made.ctx)).toEqual(["Undo", "Redo"]);
    pressHistoryKey(made, "z");
    expect(ribbonWidth(made.ctx)).toBe(7);
    pressHistoryKey(made, "y");
    expect(ribbonWidth(made.ctx)).toBe(7);

    cancelStampStaging(made.ctx);
    expect(disabledButtons(made.ctx)).toEqual([]);
  });

  test("a staged Coons Patch leaves buttons and keys working", () => {
    const made = withHistory();
    startCoonsStaging(made.ctx);
    expect(disabledButtons(made.ctx)).toEqual([]);
    pressHistoryKey(made, "y");
    expect(ribbonWidth(made.ctx)).toBe(8);
    pressHistoryKey(made, "z");
    expect(ribbonWidth(made.ctx)).toBe(7);
  });
});

describe("stamp action strip", () => {
  const strip = (ctx: EditorContext) =>
    resolveActionStrip(readActionStripState(ctx.ui.getState(), ctx.transient.getState()));

  test("offers rotate, flip, apply and cancel", () => {
    const { ctx, controller } = stage();
    expect(strip(ctx).map((a) => a.label)).toEqual(["Rotate", "Flip", "Apply", "Cancel"]);
    runActionStripAction("rotateStamp", controller);
    runActionStripAction("flipStamp", controller);
    expect(placementOf(ctx)).toMatchObject({ rotationDeg: 270, mirrored: true });
    runActionStripAction("applyStamp", controller);
    expect(ctx.doc.getState().project.faces).toHaveLength(8);
    expect(strip(ctx)).toEqual([]);
  });

  test("cancel leaves the document untouched", () => {
    const { ctx, controller } = stage();
    runActionStripAction("cancelStamp", controller);
    expect(ctx.transient.getState().stampDraft).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });
});

describe("stamp status hint", () => {
  const readout = (ctx: EditorContext, touchToolDrag = false) =>
    resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState(), touchToolDrag, ctx.doc.getState().project);

  test("names keys for a mouse and buttons for a finger", () => {
    const { ctx } = stage();
    expect(readout(ctx).hintText).toBe("Drag to place the stamp · R rotates · F flips · Enter applies · Esc cancels");
    ctx.transient.getState().setLastPointerType("touch");
    expect(readout(ctx).hintText).toBe("Drag to place the stamp · Apply or Cancel to finish");
  });

  test("says why the stamp cannot be applied", () => {
    const { ctx } = stage(150, 150);
    expect(readout(ctx)).toMatchObject({ hintText: "The stamp overlaps existing faces", isHintError: true });
  });

  test("a touch rotation advertises the modifier finger", () => {
    const { ctx } = stage();
    ctx.transient.getState().setLastPointerType("touch");
    const transient = ctx.transient.getState();
    const draft = transient.stampDraft!;
    const drag = { startPointer: { x: 0, y: 0 }, start: draft.placement };
    transient.setStampDraft({ ...draft, drag: { ...drag, kind: "rotate" } });
    expect(readout(ctx, true).hintText).toEndWith("· + finger: snap angle");
    transient.setStampDraft({ ...draft, drag: { ...drag, kind: "move" } });
    expect(readout(ctx, true).hintText).not.toContain("finger");
  });
});

describe("stamp controls", () => {
  test("the inspector shows rotation and scale only while staging", () => {
    const { ctx } = stage();
    const transient = ctx.transient.getState();
    const draft = transient.stampDraft!;
    transient.setStampDraft({ ...draft, placement: { ...draft.placement, rotationDeg: 37.456, scale: 1.23456 } });
    // Static rendering reads each store's initial state.
    const live = { ...ctx, transient: { ...ctx.transient, getInitialState: ctx.transient.getState } };
    const html = renderToStaticMarkup(createElement(Inspector, { ctx: live, fitToView: () => {} }));
    expect(html).toContain('aria-label="Stamp"');
    expect(html).toContain('value="37.46"');
    expect(html).toContain('value="1.235"');

    const idle = renderToStaticMarkup(createElement(Inspector, { ctx: makeGridContext().ctx, fitToView: () => {} }));
    expect(idle).not.toContain('aria-label="Stamp"');
  });

  test("the workspace menu offers stamping from a file", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(WorkspaceMenu, {
        theme: "system",
        onTheme: noop,
        onSave: noop,
        onLoad: noop,
        onStamp: noop,
        onClear: noop,
        onReset: noop,
        onClose: noop,
      }),
    );
    expect(html).toContain("<span>Stamp from file…</span>");
  });

  test("a file is staged, and an unreadable one only warns", async () => {
    const { ctx } = makeGridContext();
    await stageStampFile(ctx, new File(["nope"], "bad.json"));
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
    expect(ctx.transient.getState().stampDraft).toBeNull();

    const unreadable = { text: () => Promise.reject(new Error("gone")) };
    await stageStampFile(ctx, unreadable);
    expect(ctx.ui.getState().warningMessage).toBe("gone");

    await stageStampFile(ctx, new File([serializeProject(stampProject())], "grid.json"));
    expect(ctx.transient.getState().stampDraft?.source.faces).toHaveLength(4);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });
});
