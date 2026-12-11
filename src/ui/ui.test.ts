import { describe, expect, test } from "bun:test";
import { EditorToolController, createEditorContext } from "../editor/index.ts";
import { createInitialProject } from "../editor/pipeline.ts";
import {
  cycleThemePreference,
  formatStrandCount,
  formatZoomPercent,
  getThemeLabel,
  getToolHint,
} from "./studioHelpers.ts";
import {
  handleEditorKeyDown,
  handleEditorKeyUp,
  isEditableTarget,
  selectEditorTool,
} from "./useKeyboardShortcuts.ts";

function makeKeyEvent(
  key: string,
  extra: Partial<Parameters<typeof handleEditorKeyDown>[0]> = {},
) {
  return {
    key,
    code: key === " " ? "Space" : `Key${key.toUpperCase()}`,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: { tagName: "BODY" },
    preventDefault: () => {},
    ...extra,
  };
}

describe("keyboard shortcuts", () => {
  test("isEditableTarget detects INPUT, TEXTAREA, SELECT, and contentEditable elements", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({ tagName: "DIV" })).toBe(false);
    expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableTarget({ tagName: "textarea" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(
      isEditableTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
      }),
    ).toBe(true);
  });

  test("selectEditorTool clears hoveredStrandId when switching away from select", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.transient.getState().setHover({ hoveredStrandId: "s0" });

    selectEditorTool(ctx, "draw");

    expect(ctx.ui.getState().activeTool).toBe("draw");
    expect(ctx.transient.getState().hoveredStrandId).toBeNull();
  });

  test("handleEditorKeyDown routes single-letter tool, overlay, and fit shortcuts", () => {
    const ctx = createEditorContext(createInitialProject());
    let fitCalls = 0;
    const actions = {
      fitToView: () => {
        fitCalls += 1;
      },
      toolController: null,
    };

    ctx.transient.getState().setHover({ hoveredStrandId: "s0" });
    expect(handleEditorKeyDown(makeKeyEvent("d"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("draw");
    expect(ctx.transient.getState().hoveredStrandId).toBeNull();

    expect(handleEditorKeyDown(makeKeyEvent("B"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("breakline");

    expect(handleEditorKeyDown(makeKeyEvent("x"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("deleteFace");

    expect(handleEditorKeyDown(makeKeyEvent("h"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("pan");

    expect(handleEditorKeyDown(makeKeyEvent("v"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("select");

    const prevMesh = ctx.ui.getState().showMeshOverlay;
    expect(handleEditorKeyDown(makeKeyEvent("m"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().showMeshOverlay).toBe(!prevMesh);

    const prevGrid = ctx.ui.getState().showGrid;
    expect(handleEditorKeyDown(makeKeyEvent("g"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().showGrid).toBe(!prevGrid);

    expect(handleEditorKeyDown(makeKeyEvent("f"), ctx, actions)).toBe(true);
    expect(fitCalls).toBe(1);

    expect(
      handleEditorKeyDown(makeKeyEvent("d", { target: { tagName: "INPUT" } }), ctx, actions),
    ).toBe(false);
    expect(ctx.ui.getState().activeTool).toBe("select");
    expect(handleEditorKeyDown(makeKeyEvent("d", { ctrlKey: true }), ctx, actions)).toBe(false);
    expect(handleEditorKeyDown(makeKeyEvent("d", { metaKey: true }), ctx, actions)).toBe(false);
    expect(handleEditorKeyDown(makeKeyEvent("d", { altKey: true }), ctx, actions)).toBe(false);
  });

  test("handleEditorKeyDown and handleEditorKeyUp handle undo/redo, spacePanning, and tool keys", () => {
    const ctx = createEditorContext(createInitialProject());
    const toolController = new EditorToolController(ctx);
    const actions = { fitToView: () => {}, toolController };

    const originalWidth = ctx.doc.getState().project.ribbon.ribbonWidth;
    ctx.doc.getState().setRibbonParams({ ribbonWidth: originalWidth + 4 });
    expect(ctx.doc.getState().canUndo()).toBe(true);

    // Ctrl+Z undoes
    expect(handleEditorKeyDown(makeKeyEvent("z", { ctrlKey: true }), ctx, actions)).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth);

    // Cmd+Shift+Z redoes
    expect(
      handleEditorKeyDown(makeKeyEvent("Z", { metaKey: true, shiftKey: true }), ctx, actions),
    ).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth + 4);

    // Ctrl+Y redoes after undo
    handleEditorKeyDown(makeKeyEvent("z", { ctrlKey: true }), ctx, actions);
    expect(handleEditorKeyDown(makeKeyEvent("y", { ctrlKey: true }), ctx, actions)).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth + 4);

    // Undo/redo ignored inside textarea
    expect(
      handleEditorKeyDown(
        makeKeyEvent("z", { ctrlKey: true, target: { tagName: "TEXTAREA" } }),
        ctx,
        actions,
      ),
    ).toBe(false);

    // Spacebar toggles transient spacePanning
    expect(handleEditorKeyDown(makeKeyEvent(" ", { code: "Space" }), ctx, actions)).toBe(true);
    expect(ctx.transient.getState().spacePanning).toBe(true);
    expect(handleEditorKeyUp(makeKeyEvent(" ", { code: "Space" }), ctx)).toBe(true);
    expect(ctx.transient.getState().spacePanning).toBe(false);

    // Escape clears pinned strand
    ctx.ui.getState().setPinnedStrandId("s0");
    expect(handleEditorKeyDown(makeKeyEvent("Escape", { code: "Escape" }), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
  });
});

describe("studioHelpers", () => {
  test("cycleThemePreference and getThemeLabel cycle system -> light -> dark -> system", () => {
    expect(cycleThemePreference("system")).toBe("light");
    expect(cycleThemePreference("light")).toBe("dark");
    expect(cycleThemePreference("dark")).toBe("system");

    expect(getThemeLabel("system")).toBe("System");
    expect(getThemeLabel("light")).toBe("Light");
    expect(getThemeLabel("dark")).toBe("Dark");
  });

  test("formatStrandCount and formatZoomPercent format studio status readouts", () => {
    expect(formatStrandCount(0)).toBe("0 strands");
    expect(formatStrandCount(1)).toBe("1 strand");
    expect(formatStrandCount(4)).toBe("4 strands");

    expect(formatZoomPercent(1)).toBe("100%");
    expect(formatZoomPercent(1.246)).toBe("125%");
    expect(formatZoomPercent(0.5)).toBe("50%");
  });

  test("getToolHint returns contextual hint per active tool and sub-mode", () => {
    expect(
      getToolHint({
        activeTool: "select",
        drawMode: "quad",
        breaklineMode: "toggle",
        pinnedStrandId: null,
      }),
    ).toContain("Drag");

    expect(
      getToolHint({
        activeTool: "select",
        drawMode: "quad",
        breaklineMode: "toggle",
        pinnedStrandId: "s0",
      }),
    ).toContain("Esc");

    expect(
      getToolHint({
        activeTool: "draw",
        drawMode: "polygon",
        breaklineMode: "toggle",
        pinnedStrandId: null,
      }),
    ).toContain("Enter");

    expect(
      getToolHint({
        activeTool: "breakline",
        drawMode: "quad",
        breaklineMode: "wall",
        pinnedStrandId: null,
      }),
    ).toContain("wall");

    expect(
      getToolHint({
        activeTool: "deleteFace",
        drawMode: "quad",
        breaklineMode: "toggle",
        pinnedStrandId: null,
      }),
    ).toContain("delete");

    expect(
      getToolHint({
        activeTool: "pan",
        drawMode: "quad",
        breaklineMode: "toggle",
        pinnedStrandId: null,
      }),
    ).toContain("pan");
  });
});
