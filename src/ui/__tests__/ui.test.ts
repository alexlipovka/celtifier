import { describe, expect, test } from "bun:test";
import { Fragment, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BRAID_FRIEZE_PRESETS,
  DEFAULT_RIBBON_PARAMS,
  HalfEdgeMesh,
  MAX_BRAID_ROWS,
  MIN_BRAID_BAYS,
  MIN_BRAID_PERIOD,
  MIN_BRAID_ROWS,
  PRIME_KNOT_PRESETS,
  analyzeKnotInvariants,
  generateMatrixMesh,
  generatePrimeKnotMesh,
  meshToProjectData,
} from "../../core/index.ts";
import {
  DEFAULT_GENERATOR_OPTIONS,
  EditorToolController,
  createEditorContext,
  startCoonsStaging,
  withProjectCornerOverride,
  withProjectSeams,
  withProjectVertexCornerOverride,
} from "../../editor/index.ts";
import type { EditorContext, InspectorTab } from "../../editor/index.ts";
import { createInitialProject } from "../../editor/pipeline.ts";
import {
  EXPORT_TABS,
  ExportPopover,
  parseTargetWidthInput,
  resolveFabricationFilename,
  resolveTargetWidthOnUnitChange,
} from "../ExportPopover.tsx";
import { resolveCanvasCursor } from "../CanvasViewport.tsx";
import { GeneratorControls, Inspector, PATTERN_KINDS } from "../Inspector.tsx";
import { AppearanceSection, BendsAndCornersSection, RibbonSection, TopologySection } from "../InspectorSections.tsx";
import {
  JonesPolynomial,
  MINUS_SIGN,
  RolfsenNotation,
  formatRolfsenUnicode,
  formatSignedInteger,
} from "../KnotMath.tsx";
import { StatusPill } from "../StatusPill.tsx";
import { ModeBar, ToolRail } from "../ToolRail.tsx";
import { ViewOptions } from "../ViewBar.tsx";
import {
  formatClassificationLabel,
  formatKnotBadge,
  formatStrandCount,
  formatZoomPercent,
  getThemeLabel,
  getToolHint,
  parseNumberInput,
  resolveStatusReadout,
} from "../studioHelpers.ts";
import {
  handleEditorKeyDown,
  handleEditorKeyUp,
  isEditableTarget,
  selectEditorTool,
} from "../useKeyboardShortcuts.ts";

/** Server rendering reads zustand's initial state; point it at the live state so tests see their updates. */
function renderWithLiveState(ctx: ReturnType<typeof createEditorContext>, element: Parameters<typeof renderToStaticMarkup>[0]): string {
  for (const store of [ctx.doc, ctx.ui, ctx.transient]) {
    (store as { getInitialState: () => unknown }).getInitialState = store.getState;
  }
  return renderToStaticMarkup(element);
}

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

  test("isEditableTarget allows non-text input types while blocking text-entry input types", () => {
    for (const nonTextType of [
      "range",
      "checkbox",
      "radio",
      "color",
      "button",
      "submit",
      "reset",
      "file",
    ]) {
      expect(isEditableTarget({ tagName: "INPUT", type: nonTextType })).toBe(false);
      expect(
        isEditableTarget({
          tagName: "INPUT",
          getAttribute: (name: string) => (name === "type" ? nonTextType : null),
        }),
      ).toBe(false);
    }

    for (const textType of [
      "text",
      "search",
      "number",
      "email",
      "url",
      "password",
      "tel",
      "date",
    ]) {
      expect(isEditableTarget({ tagName: "INPUT", type: textType })).toBe(true);
    }

    const ctx = createEditorContext(createInitialProject());
    let fitCalls = 0;
    const actions = {
      fitToView: () => {
        fitCalls += 1;
      },
      toolController: null,
    };

    const rangeTarget = { tagName: "INPUT", type: "range" };
    const colorTarget = { tagName: "INPUT", type: "color" };
    const checkboxTarget = { tagName: "INPUT", type: "checkbox" };

    expect(handleEditorKeyDown(makeKeyEvent("d", { target: rangeTarget }), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("draw");

    expect(handleEditorKeyDown(makeKeyEvent("m", { target: colorTarget }), ctx, actions)).toBe(true);
    expect(handleEditorKeyDown(makeKeyEvent("f", { target: checkboxTarget }), ctx, actions)).toBe(
      true,
    );
    expect(fitCalls).toBe(1);

    expect(
      handleEditorKeyDown(makeKeyEvent(" ", { code: "Space", target: rangeTarget }), ctx, actions),
    ).toBe(true);
    expect(ctx.transient.getState().spacePanning).toBe(true);

    ctx.doc.getState().setRibbonParams({ ribbonWidth: 18 });
    expect(
      handleEditorKeyDown(
        makeKeyEvent("z", { ctrlKey: true, target: rangeTarget }),
        ctx,
        actions,
      ),
    ).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).not.toBe(18);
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

    expect(handleEditorKeyDown(makeKeyEvent("e"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("extrude");

    expect(handleEditorKeyDown(makeKeyEvent("h"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("pan");

    expect(handleEditorKeyDown(makeKeyEvent("c"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("shape");

    expect(handleEditorKeyDown(makeKeyEvent("t"), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().activeTool).toBe("strand");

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

  test("Enter applies a staged Coons Patch outside the Draw tool", () => {
    const ctx = createEditorContext(createInitialProject());
    const toolController = new EditorToolController(ctx);
    const actions = { fitToView: () => {}, toolController };
    expect(handleEditorKeyDown(makeKeyEvent("Enter"), ctx, actions)).toBe(false);

    startCoonsStaging(ctx, { rows: 2, cols: 2 });
    expect(handleEditorKeyDown(makeKeyEvent("Enter"), ctx, actions)).toBe(true);
    expect(ctx.transient.getState().coonsDraft).toBeNull();
    expect(ctx.doc.getState().project.generator?.kind).toBe("coonsPatch");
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

    // Escape clears pinned strand, unless already handled/defaultPrevented (e.g. popover close)
    ctx.ui.getState().setPinnedStrandId("s0");
    expect(
      handleEditorKeyDown(
        makeKeyEvent("Escape", { code: "Escape", defaultPrevented: true }),
        ctx,
        actions,
      ),
    ).toBe(false);
    expect(ctx.ui.getState().pinnedStrandId).toBe("s0");

    expect(handleEditorKeyDown(makeKeyEvent("Escape", { code: "Escape" }), ctx, actions)).toBe(true);
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
  });

  test("in 3D viewMode, Fit [F] and Undo/Redo stay active while 2D-only shortcuts no-op", () => {
    const ctx = createEditorContext(createInitialProject());
    let fitCalls = 0;
    let toolKeyCalls = 0;
    const actions = {
      fitToView: () => {
        fitCalls += 1;
      },
      toolController: {
        onKeyDown: () => {
          toolKeyCalls += 1;
        },
        cancelActiveTool: () => {},
      },
    };

    const originalWidth = ctx.doc.getState().project.ribbon.ribbonWidth;
    ctx.doc.getState().setRibbonParams({ ribbonWidth: originalWidth + 6 });
    ctx.ui.getState().setActiveTool("select");
    ctx.ui.getState().setPinnedStrandId("s0");
    ctx.ui.getState().setViewMode("3d");

    // Fit [F] works in 3D
    expect(handleEditorKeyDown(makeKeyEvent("f"), ctx, actions)).toBe(true);
    expect(fitCalls).toBe(1);

    // Undo / Redo stay active in 3D
    expect(handleEditorKeyDown(makeKeyEvent("z", { ctrlKey: true }), ctx, actions)).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth);
    expect(handleEditorKeyDown(makeKeyEvent("Z", { metaKey: true, shiftKey: true }), ctx, actions)).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth + 6);
    expect(handleEditorKeyDown(makeKeyEvent("z", { ctrlKey: true }), ctx, actions)).toBe(true);
    expect(handleEditorKeyDown(makeKeyEvent("y", { ctrlKey: true }), ctx, actions)).toBe(true);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(originalWidth + 6);

    // 2D-only tool & overlay shortcuts no-op cleanly in 3D
    const prevMesh = ctx.ui.getState().showMeshOverlay;
    const prevGrid = ctx.ui.getState().showGrid;
    for (const key of ["v", "d", "b", "x", "e", "h", "m", "g"]) {
      expect(handleEditorKeyDown(makeKeyEvent(key), ctx, actions)).toBe(false);
    }
    expect(handleEditorKeyDown(makeKeyEvent(" ", { code: "Space" }), ctx, actions)).toBe(false);
    expect(handleEditorKeyDown(makeKeyEvent("Escape", { code: "Escape" }), ctx, actions)).toBe(false);
    expect(handleEditorKeyDown(makeKeyEvent("Backspace", { code: "Backspace" }), ctx, actions)).toBe(false);
    expect(handleEditorKeyDown(makeKeyEvent("Enter", { code: "Enter" }), ctx, actions)).toBe(false);

    expect(ctx.ui.getState().activeTool).toBe("select");
    expect(ctx.ui.getState().showMeshOverlay).toBe(prevMesh);
    expect(ctx.ui.getState().showGrid).toBe(prevGrid);
    expect(ctx.transient.getState().spacePanning).toBe(false);
    expect(ctx.ui.getState().pinnedStrandId).toBe("s0");
    expect(toolKeyCalls).toBe(0);
  });
});

describe("studioHelpers", () => {
  test("parseNumberInput ignores empty or partial number input instead of reading it as 0", () => {
    expect(parseNumberInput("90")).toBe(90);
    expect(parseNumberInput("-12.5")).toBe(-12.5);
    expect(parseNumberInput("0")).toBe(0);
    expect(parseNumberInput("")).toBeNull();
    expect(parseNumberInput("  ")).toBeNull();
    expect(parseNumberInput("abc")).toBeNull();
  });

  test("getThemeLabel names each theme preference", () => {
    expect(getThemeLabel("system")).toBe("Auto");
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
        activeTool: "breakline",
        drawMode: "quad",
        breaklineMode: "flip",
        pinnedStrandId: null,
      }),
    ).toBe("Click or brush crossings to flip over/under");

    expect(
      getToolHint({
        activeTool: "breakline",
        drawMode: "quad",
        breaklineMode: "flip",
        pinnedStrandId: null,
        input: "touch",
      }),
    ).toBe("Tap or brush crossings to flip over/under");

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

  test("formatRolfsenUnicode and formatSignedInteger format math typography", () => {
    expect(formatRolfsenUnicode("0_1")).toBe("0\u2081");
    expect(formatRolfsenUnicode("3_1")).toBe("3\u2081");
    expect(formatRolfsenUnicode("4^2_1")).toBe("4\u00b2\u2081");
    expect(formatRolfsenUnicode("10^3_12")).toBe("10\u00b3\u2081\u2082");
    expect(formatSignedInteger(-3)).toBe(`${MINUS_SIGN}3`);
    expect(formatSignedInteger(0)).toBe("0");
    expect(formatSignedInteger(5)).toBe("5");
  });

  test("RolfsenNotation and JonesPolynomial typeset subscripts, stacked link scripts, real minus signs, and exponents", () => {
    const knotHtml = renderToStaticMarkup(createElement(RolfsenNotation, { rolfsen: "3_1" }));
    expect(knotHtml).toContain("3<sub>1</sub>");

    const linkHtml = renderToStaticMarkup(createElement(RolfsenNotation, { rolfsen: "4^2_1" }));
    expect(linkHtml).toContain("studio-rolfsen-scripts");
    expect(linkHtml).toContain("<sup>2</sup><sub>1</sub>");

    const jonesTrefoil = renderToStaticMarkup(
      createElement(JonesPolynomial, {
        poly: new Map([
          [-8, -1],
          [-6, 1],
          [-2, 1],
        ]),
      }),
    );
    expect(jonesTrefoil).toContain(`${MINUS_SIGN}<var>t</var><sup>${MINUS_SIGN}4</sup>`);
    expect(jonesTrefoil).toContain(` + <var>t</var><sup>${MINUS_SIGN}3</sup>`);
    expect(jonesTrefoil).toContain(` + <var>t</var><sup>${MINUS_SIGN}1</sup>`);

    const jonesHalf = renderToStaticMarkup(
      createElement(JonesPolynomial, {
        poly: new Map([
          [1, -1],
          [2, 2],
          [5, -1],
        ]),
      }),
    );
    expect(jonesHalf).toContain(`${MINUS_SIGN}<var>t</var><sup>1/2</sup>`);
    expect(jonesHalf).toContain(" + 2<var>t</var>");
    expect(jonesHalf).not.toContain("<var>t</var><sup>1</sup>");
    expect(jonesHalf).toContain(` ${MINUS_SIGN} <var>t</var><sup>5/2</sup>`);
  });

  test("formatClassificationLabel formats named vs rolfsen-only classifications", () => {
    expect(
      formatClassificationLabel({
        rolfsen: "3_1",
        name: "Trefoil",
        components: 1,
        isMirror: false,
        amphichiral: false,
      }),
    ).toBe("Trefoil (3\u2081)");
    expect(
      formatClassificationLabel({
        rolfsen: "6_2",
        name: "6_2",
        components: 1,
        isMirror: false,
        amphichiral: false,
      }),
    ).toBe("6\u2082");
  });

  test("formatKnotBadge does not name a knot whose links overlap", () => {
    const trefoil = analyzeKnotInvariants(generatePrimeKnotMesh({ knot: "3_1" }));
    expect(formatKnotBadge(trefoil, true)).toBe("1 strand · links overlap");
    expect(formatKnotBadge(trefoil, false)).toBe("Trefoil (3\u2081)");
  });

  test("the Link mode hint asks for a second edge once the first is picked", () => {
    const link = {
      activeTool: "strand",
      drawMode: "quad",
      breaklineMode: "toggle",
      strandMode: "link",
      pinnedStrandId: null,
    } as const;
    expect(getToolHint(link)).toBe("Click two boundary edges to link them, or a linked one to unlink");
    expect(getToolHint({ ...link, linkPicked: true })).toBe("Click a second boundary edge to link · Esc cancels");
    expect(getToolHint({ ...link, linkPicked: true, input: "touch" })).toBe(
      "Tap a second boundary edge to link · Tap the first again to cancel",
    );
  });

  test("formatKnotBadge formats empty, classified, same-name, and unclassified knot/link badges", () => {
    const emptyInv = analyzeKnotInvariants(new HalfEdgeMesh());
    expect(formatKnotBadge(emptyInv)).toBeNull();

    const trefoilMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const tInt = trefoilMesh.getEdges().filter((e) => !trefoilMesh.isBoundaryEdge(e.id));
    trefoilMesh.setEdgeState(tInt[0]!.id, "straight");
    expect(formatKnotBadge(analyzeKnotInvariants(trefoilMesh))).toBe("Trefoil (3\u2081)");

    // Same name and rolfsen (e.g. "6_2") returns just "6₂"
    const baseInv = analyzeKnotInvariants(trefoilMesh);
    expect(
      formatKnotBadge({
        ...baseInv,
        classification: { rolfsen: "6_2", name: "6_2", components: 1, isMirror: false, amphichiral: false },
      }),
    ).toBe("6\u2082");

    // Unclassified 1-strand (3x4 matrix over budget) and multi-strand link
    const matrix3x4 = analyzeKnotInvariants(generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 }));
    expect(formatKnotBadge(matrix3x4)).toBe("Knot · 17 crossings");
    expect(
      formatKnotBadge({
        ...baseInv,
        strandCount: 3,
        reducedCrossingCount: 1,
        classification: null,
      }),
    ).toBe("3-link · 1 crossing");
  });

  test("resolveStatusReadout gates strand readout to select tool and surfaces live draw preview errors", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setPinnedStrandId("s0");
    ctx.transient.getState().setHover({ hoveredStrandId: "s1" });

    // Select mode: pinned takes precedence over hovered
    const selectPinned = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(selectPinned.strandText).toBe("Pinned: s0");
    expect(selectPinned.isHintError).toBe(false);

    // Select mode without pin: shows hovered strand
    ctx.ui.getState().setPinnedStrandId(null);
    const selectHovered = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(selectHovered.strandText).toBe("Strand: s1");

    // Non-select modes hide both pinned and hovered strand readouts
    ctx.ui.getState().setPinnedStrandId("s0");
    for (const tool of ["draw", "breakline", "deleteFace", "pan"] as const) {
      ctx.ui.getState().setActiveTool(tool);
      const readout = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
      expect(readout.strandText).toBeNull();
    }

    // Draw mode surfaces previewError when !previewValid, and clears back to normal hint when valid/cleared
    ctx.ui.getState().setActiveTool("draw");
    ctx.transient.getState().setDrawDraft({
      points: [
        { position: { x: 0, y: 0 }, snappedVertexId: null },
        { position: { x: 100, y: 0 }, snappedVertexId: null },
      ],
      cursorPos: { x: 50, y: 20 },
      snapTargetVertexId: null,
      snappedToGrid: false,
      previewValid: false,
      previewError: "Polygon must be convex",
    });
    const drawInvalid = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(drawInvalid.hintText).toBe("Polygon must be convex");
    expect(drawInvalid.isHintError).toBe(true);

    ctx.transient.getState().setDrawDraft({
      ...ctx.transient.getState().drawDraft,
      previewValid: true,
      previewError: null,
    });
    const drawValid = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(drawValid.isHintError).toBe(false);
    expect(drawValid.hintText).toContain("quad");
  });

  test("the status hint explains Coons staging controls whatever the active tool", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("breakline");
    startCoonsStaging(ctx, { rows: 2, cols: 2 });
    const readout = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(readout.hintText).toBe("Drag handles to shape the patch · Enter applies · Esc cancels");
    expect(readout.isHintError).toBe(false);
  });

  test("resolveStatusReadout returns 3D orbit readout when viewMode is 3d", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setPinnedStrandId("s0");
    ctx.ui.getState().setViewMode("3d");
    const readout = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(readout.strandText).toBeNull();
    expect(readout.isHintError).toBe(false);
    expect(readout.hintText).toContain("orbit");
  });
});

describe("ExportPopover helpers", () => {
  test("exposes Visual SVG, Fabrication SVG, and 3D Mesh tabs and validates targetWidth + unit transitions", async () => {
    expect(EXPORT_TABS.map((t) => t.id)).toEqual(["visual", "fabrication", "mesh3d"]);
    expect(EXPORT_TABS.find((t) => t.id === "mesh3d")?.label).toBe("3D Mesh (STL / GLB)");

    const popoverSource = await Bun.file(new URL("../ExportPopover.tsx", import.meta.url)).text();
    expect(popoverSource).not.toMatch(/from\s+["']three/);
    expect(popoverSource).not.toMatch(/from\s+["'].*three3d/);

    expect(parseTargetWidthInput("")).toEqual({ valid: true, value: undefined });
    expect(parseTargetWidthInput("  ")).toEqual({ valid: true, value: undefined });
    expect(parseTargetWidthInput("120.5")).toEqual({ valid: true, value: 120.5 });
    expect(parseTargetWidthInput("0")).toEqual({ valid: false });
    expect(parseTargetWidthInput("-10")).toEqual({ valid: false });
    expect(parseTargetWidthInput("abc")).toEqual({ valid: false });

    expect(resolveTargetWidthOnUnitChange("", "px", "mm")).toBe("100");
    expect(resolveTargetWidthOnUnitChange("100", "mm", "in")).toBe("4");
    expect(resolveTargetWidthOnUnitChange("4", "in", "px")).toBe("");
    expect(resolveTargetWidthOnUnitChange("250", "mm", "in")).toBe("250");

    expect(resolveFabricationFilename("hairline")).toBe("celtifier-fabrication-hairline.svg");
    expect(resolveFabricationFilename("filled")).toBe("celtifier-fabrication-filled.svg");
  });

  test("ExportPopover reads and persists exportOptions in ctx.ui instead of ephemeral component state", async () => {
    const ctx = createEditorContext(createInitialProject());
    const initialHtml = renderToStaticMarkup(
      createElement(ExportPopover, { ctx, onClose: () => {} }),
    );
    expect(initialHtml).toContain("Export");
    expect(initialHtml).toContain("Visual SVG");
    expect(initialHtml).toContain('value="16"');

    // Simulate user updating export options while popover is open, closing, and reopening
    ctx.ui.getState().setExportOptions({
      activeTab: "fabrication",
      appearance: "filled",
      cornerJoin: "miter",
      mergeSilhouette: true,
      transparentBackground: true,
      padding: 8,
      unit: "mm",
      targetWidthText: "150",
      meshWidthText: "225",
    });

    // Store state survives across unmount/remount and stays outside localStorage UiPreferences
    expect(ctx.ui.getState().exportOptions).toEqual({
      activeTab: "fabrication",
      padding: 8,
      transparentBackground: true,
      appearance: "filled",
      cornerJoin: "miter",
      mergeSilhouette: true,
      unit: "mm",
      targetWidthText: "150",
      meshWidthText: "225",
    });
    expect(ctx.ui.getState().extractUiPreferences()).not.toHaveProperty("exportOptions");

    const popoverSource = await Bun.file(new URL("../ExportPopover.tsx", import.meta.url)).text();
    expect(popoverSource).toContain("s.exportOptions");
    expect(popoverSource).toContain("setExportOptions");
    expect(popoverSource).not.toMatch(/useState\s*<\s*ExportTabId/);
    expect(popoverSource).not.toMatch(/useState\s*<\s*FabricationSvgAppearance/);
    expect(popoverSource).not.toMatch(/useState\s*<\s*CornerJoin/);
    expect(popoverSource).not.toMatch(/useState\s*<\s*FabricationSvgUnit/);
  });
});

describe("ExportPopover fabrication corner join", () => {
  function renderCornerJoin(ctx: ReturnType<typeof createEditorContext>): string {
    const html = renderWithLiveState(ctx, createElement(ExportPopover, { ctx, onClose: () => {} }));
    const start = html.indexOf('role="group" aria-label="Line Join"');
    expect(start).toBeGreaterThanOrEqual(0);
    return html.slice(start, html.indexOf("</div>", start));
  }

  test("follows the project's ribbon corner join until the user picks one, and can go back to following it", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setExportOptions({ activeTab: "fabrication" });
    expect(renderCornerJoin(ctx)).toContain('aria-pressed="true">Project (Round)</button>');

    ctx.doc.getState().setRibbonStroke({ cornerJoin: "miter" });
    expect(renderCornerJoin(ctx)).toContain('aria-pressed="true">Project (Miter)</button>');

    ctx.ui.getState().setExportOptions({ cornerJoin: "round" });
    expect(renderCornerJoin(ctx)).toContain('aria-pressed="true">Round</button>');
    expect(renderCornerJoin(ctx)).toContain('aria-pressed="false">Project (Miter)</button>');

    ctx.ui.getState().setExportOptions({ cornerJoin: null });
    expect(renderCornerJoin(ctx)).toContain('aria-pressed="true">Project (Miter)</button>');
  });
});

describe("canvas cursor", () => {
  test("editing tools, Strand and Shape included, use a crosshair; panning grabs", () => {
    expect(resolveCanvasCursor("shape", false)).toBe("crosshair");
    expect(resolveCanvasCursor("strand", false)).toBe("crosshair");
    expect(resolveCanvasCursor("breakline", false)).toBe("crosshair");
    expect(resolveCanvasCursor("sketch", false)).toBe("crosshair");
    expect(resolveCanvasCursor("shape", true)).toBe("grab");
    expect(resolveCanvasCursor("select", false)).toBe("default");
  });
});

describe("ToolRail", () => {
  function renderToolRail(ctx: ReturnType<typeof createEditorContext>): string {
    const rail = createElement(ToolRail, { ctx, getToolController: () => null });
    return renderWithLiveState(ctx, createElement(Fragment, null, rail, createElement(ModeBar, { ctx })));
  }

  test("the phone dock drops Pan and offers brush styles as a menu", () => {
    const ctx = createEditorContext(createInitialProject());
    const rail = { ctx, getToolController: () => null };
    expect(renderWithLiveState(ctx, createElement(ToolRail, rail))).toContain('aria-label="Pan"');
    expect(renderWithLiveState(ctx, createElement(ToolRail, { ...rail, withPan: false }))).not.toContain('aria-label="Pan"');

    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setCornerBrushStyle("pike");
    const html = renderWithLiveState(ctx, createElement(ModeBar, { ctx, compact: true }));
    expect(html).toMatch(/<select[^>]*aria-label="Bend brush style"/);
    expect(html).toContain('<option value="pike" selected="">Pike</option>');
  });

  test("offers the Strand and Shape tools with their T and C shortcuts", () => {
    const html = renderToolRail(createEditorContext(createInitialProject()));
    expect(html).toContain('title="Strand: Strand widths, cuts and links [T]"');
    expect(html).toContain('title="Shape: Bend and corner styles, moving turns [C]"');
    expect(html).not.toContain("Vertex Corner");
  });

  test("the Strand tool offers Width, Cut and Link, and Breakline no longer does", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("breakline");
    const breakline = renderToolRail(ctx);
    for (const label of ["Width", "Cut", "Link", "Corner"]) {
      expect(breakline).not.toContain(`>${label}</button>`);
    }
    ctx.ui.getState().setActiveTool("strand");
    const html = renderToolRail(ctx);
    const pill = html.slice(html.indexOf('aria-label="Strand mode"'));
    expect(pill).toMatch(/aria-pressed="true"[^>]*>Width</);
    expect(pill).toContain(">Cut</button>");
    expect(pill).toContain(">Link</button>");
  });

  test("the Shape tool offers Bend, Corner and Adjust, and Adjust has no brush styles", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("shape");
    const painting = renderToolRail(ctx);
    const pill = painting.slice(painting.indexOf('aria-label="Shape mode"'));
    expect(pill).toMatch(/aria-pressed="true"[^>]*>Bend</);
    expect(pill).toContain(">Corner</button>");
    expect(pill).toContain(">Adjust</button>");
    expect(painting).toContain('aria-label="Bend brush style"');

    ctx.ui.getState().setShapeMode("adjust");
    const adjusting = renderToolRail(ctx);
    expect(adjusting).toMatch(/aria-pressed="true"[^>]*>Adjust</);
    expect(adjusting).not.toContain("brush style");
  });

  test("offers Finger drawing only after a pen has been used", () => {
    const ctx = createEditorContext(createInitialProject());
    expect(renderToolRail(ctx)).not.toContain("Finger drawing");
    ctx.transient.getState().notePenPress();
    expect(renderToolRail(ctx)).toMatch(/aria-pressed="false"[^>]*>Finger drawing</);
    ctx.transient.getState().setFingerDrawing(true);
    expect(renderToolRail(ctx)).toMatch(/aria-pressed="true"[^>]*>Finger drawing</);
  });

  test("the Sketch tool has an S shortcut and Freehand, Line and Erase modes", () => {
    const ctx = createEditorContext(createInitialProject());
    expect(renderToolRail(ctx)).toContain('title="Sketch: Draw strokes that become crossings [S]"');
    ctx.ui.getState().setActiveTool("sketch");
    const html = renderToolRail(ctx);
    const pill = html.slice(html.indexOf('aria-label="Sketch mode"'));
    expect(pill).toContain('aria-pressed="true">Freehand</button>');
    expect(pill).toContain(">Line</button>");
    expect(pill).toContain(">Erase</button>");
  });

  test("the Shape tool's Corner mode shows its own style pill including Bevel but not Arc", () => {
    const ctx = createEditorContext(createInitialProject());
    expect(renderToolRail(ctx)).not.toContain("Corner brush style");

    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("vertex");
    ctx.ui.getState().setVertexCornerBrushStyle("bevel");
    const html = renderToolRail(ctx);
    const pill = html.slice(html.indexOf('aria-label="Corner brush style"'));
    for (const label of ["Default", "Round", "Sharp", "Pike", "Pinched", "Bevel"]) {
      expect(pill).toContain(`>${label}</button>`);
    }
    expect(pill).not.toContain(">Arc</button>");
    expect(pill).toContain('aria-pressed="true">Bevel</button>');
  });

  test("the Shape tool's Bend mode offers Arc", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("edge");
    const html = renderToolRail(ctx);
    const pill = html.slice(html.indexOf('aria-label="Bend brush style"'));
    expect(pill).toContain(">Arc</button>");
    expect(pill).not.toContain(">Bevel</button>");
  });

  test("the Breakline tool offers the Flip sub-mode", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("flip");
    const html = renderToolRail(ctx);
    const pill = html.slice(html.indexOf('aria-label="Breakline mode"'));
    expect(pill).toMatch(/aria-pressed="true"[^>]*>Flip</);
  });
});

describe("Inspector Ribbon, Bends & Corners and Appearance sections", () => {
  function segmentedGroup(html: string, label: string): string {
    const start = html.indexOf(`role="group" aria-label="${label}"`);
    expect(start).toBeGreaterThanOrEqual(0);
    return html.slice(start, html.indexOf("</div>", start));
  }

  test("offers a global Corner Style that defaults to following the Bend Style", () => {
    const ctx = createEditorContext(createInitialProject());
    let group = segmentedGroup(renderWithLiveState(ctx, createElement(BendsAndCornersSection, { ctx })), "Corner Style");
    for (const label of ["As Bend", "Round", "Sharp", "Pike", "Pinched", "Bevel"]) {
      expect(group).toContain(`>${label}</button>`);
    }
    expect(group).toContain('aria-pressed="true">As Bend</button>');

    ctx.doc.getState().setRibbonParams({ vertexCornerStyle: "bevel" });
    group = segmentedGroup(renderWithLiveState(ctx, createElement(BendsAndCornersSection, { ctx })), "Corner Style");
    expect(group).toContain('aria-pressed="true">Bevel</button>');
  });

  test("shows Ear Reach only while the project or one of its vertices has a Cat's Ear", () => {
    const ctx = createEditorContext(createInitialProject());
    const render = (): string => renderWithLiveState(ctx, createElement(BendsAndCornersSection, { ctx }));
    expect(segmentedGroup(render(), "Corner Style")).toContain(">Cat&#x27;s Ear</button>");
    expect(render()).not.toContain("Ear Reach");

    ctx.doc.getState().setRibbonParams({ vertexCornerStyle: "catsEar" });
    expect(render()).toContain("Ear Reach");

    ctx.doc.getState().setRibbonParams({ vertexCornerStyle: "inherit" });
    const { project, setProject } = ctx.doc.getState();
    setProject({ ...project, vertexCornerOverrides: [{ vertexId: project.vertices[0]!.id, cornerStyle: "catsEar" }] });
    expect(render()).toContain("Ear Reach");
  });

  test("offers Fit Width, disabled while there is no knot to fit", () => {
    const fitButton = (ctx: EditorContext): string => {
      const html = renderWithLiveState(ctx, createElement(RibbonSection, { ctx }));
      const end = html.indexOf(">Fit Width</button>");
      expect(end).toBeGreaterThanOrEqual(0);
      return html.slice(html.lastIndexOf("<button", end), end);
    };
    const project = createInitialProject();
    expect(fitButton(createEditorContext(project))).not.toContain("disabled");
    expect(fitButton(createEditorContext(meshToProjectData(new HalfEdgeMesh(), project.ribbon)))).toContain("disabled");
  });

  test("offers a Smoothing slider bound to the ribbon, off by default", () => {
    const ctx = createEditorContext(createInitialProject());
    const smoothingRow = (): string => {
      const html = renderWithLiveState(ctx, createElement(RibbonSection, { ctx }));
      const start = html.indexOf("<span>Smoothing</span>");
      expect(start).toBeGreaterThanOrEqual(0);
      return html.slice(start, html.indexOf("</label>", start));
    };
    expect(smoothingRow()).toContain('min="0" max="1" step="0.05" value="0"');

    ctx.doc.getState().setRibbonParams({ smoothing: 0.4 });
    expect(smoothingRow()).toContain('value="0.4"');
  });

  test("offers a Strand Style choice bound to the ribbon, curved by default", () => {
    const ctx = createEditorContext(createInitialProject());
    const strandStyleGroup = (): string => {
      const html = renderWithLiveState(ctx, createElement(RibbonSection, { ctx }));
      const start = html.indexOf('aria-label="Strand Style"');
      expect(start).toBeGreaterThanOrEqual(0);
      return html.slice(start, html.indexOf("</div>", start));
    };
    expect(strandStyleGroup()).toContain('aria-pressed="true">Curved</button>');
    expect(strandStyleGroup()).toContain('aria-pressed="false">Straight</button>');

    ctx.doc.getState().setRibbonParams({ strandStyle: "straight" });
    expect(strandStyleGroup()).toContain('aria-pressed="true">Straight</button>');
  });

  test("offers Crossing Angle for straight strands only, and Smoothing only where it applies", () => {
    const ctx = createEditorContext(createInitialProject());
    const render = (): string => renderWithLiveState(ctx, createElement(RibbonSection, { ctx }));
    const shown = (html: string): boolean[] =>
      ['aria-label="Crossing Angle"', "<span>Smoothing</span>", "<span>Weave Angle</span>"].map((part) => html.includes(part));

    expect(shown(render())).toEqual([false, true, true]);

    ctx.doc.getState().setRibbonParams({ strandStyle: "straight" });
    expect(shown(render())).toEqual([true, false, true]);
    expect(segmentedGroup(render(), "Crossing Angle")).toContain('aria-pressed="true">Auto</button>');

    ctx.doc.getState().setRibbonParams({ crossingAngleMode: "manual" });
    expect(shown(render())).toEqual([true, true, true]);
    expect(segmentedGroup(render(), "Crossing Angle")).toContain('aria-pressed="true">Manual</button>');
  });

  test("the global Bend Style offers Arc and shows it selected", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.doc.getState().setRibbonParams({ cornerStyle: "arc" });
    const group = segmentedGroup(renderWithLiveState(ctx, createElement(BendsAndCornersSection, { ctx })), "Bend Style");
    expect(group).toContain('aria-pressed="true">Arc</button>');
    expect(group).not.toContain(">Bevel</button>");
  });

  test("offers a Line Join control bound to the ribbon stroke", () => {
    const ctx = createEditorContext(createInitialProject());
    let group = segmentedGroup(renderWithLiveState(ctx, createElement(AppearanceSection, { ctx })), "Line Join");
    expect(group).toContain('aria-pressed="true">Round</button>');
    expect(group).toContain('aria-pressed="false">Miter</button>');

    ctx.doc.getState().setRibbonStroke({ cornerJoin: "miter" });
    group = segmentedGroup(renderWithLiveState(ctx, createElement(AppearanceSection, { ctx })), "Line Join");
    expect(group).toContain('aria-pressed="true">Miter</button>');
  });

  test("offers Interlaced in a 2-column Ribbon Style control and reveals Inner Gap Ratio", () => {
    const ctx = createEditorContext(createInitialProject());
    const initialHtml = renderWithLiveState(ctx, createElement(AppearanceSection, { ctx }));
    expect(initialHtml).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^>]*aria-label="Ribbon Style"/);
    let group = segmentedGroup(initialHtml, "Ribbon Style");
    for (const label of ["Solid", "Outlined", "Double", "Interlaced"]) {
      expect(group).toContain(`>${label}</button>`);
    }
    expect(group).toContain('aria-pressed="true">Solid</button>');
    expect(initialHtml).not.toContain("Inner Gap Ratio");

    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "interlaced", doubleGapRatio: 0.35 });
    const interlacedHtml = renderWithLiveState(ctx, createElement(AppearanceSection, { ctx }));
    group = segmentedGroup(interlacedHtml, "Ribbon Style");
    expect(group).toContain('aria-pressed="true">Interlaced</button>');
    expect(interlacedHtml).toContain("Inner Gap Ratio");
    expect(interlacedHtml).toContain('value="0.35"');
  });

  test("Reset shapes counts edge and vertex overrides", () => {
    const initial = createInitialProject();
    const corner = initial.vertices.find((v) => v.x === -200 && v.y === -150)!.id;
    const boundary: [string, string] = [initial.faces[0]!.vertexIds[0]!, initial.faces[0]!.vertexIds[1]!];

    const vertexOnly = createEditorContext(withProjectVertexCornerOverride(initial, corner, "bevel"));
    expect(renderWithLiveState(vertexOnly, createElement(BendsAndCornersSection, { ctx: vertexOnly }))).toContain(
      "Reset shapes (1)",
    );

    const both = createEditorContext(
      withProjectCornerOverride(withProjectVertexCornerOverride(initial, corner, "sharp"), boundary, "round"),
    );
    expect(renderWithLiveState(both, createElement(BendsAndCornersSection, { ctx: both }))).toContain(
      "Reset shapes (2)",
    );
  });

  test("Reset shapes is offered when moved turns are all there is to clear", () => {
    const initial = createInitialProject();
    const [a, b] = initial.faces[0]!.vertexIds;
    const moved = createEditorContext({
      ...initial,
      turnPositions: [{ vertices: [a!, b!], side: "left", along: 0.1, inward: 0.2 }],
    });
    expect(renderWithLiveState(moved, createElement(BendsAndCornersSection, { ctx: moved }))).toContain("Reset shapes (1)");
    const plain = createEditorContext(initial);
    expect(renderWithLiveState(plain, createElement(BendsAndCornersSection, { ctx: plain }))).not.toContain("Reset shapes");
  });
});

describe("StatusPill", () => {
  test("renders compact knot badge when non-empty and omits it when empty", () => {
    const defaultCtx = createEditorContext(createInitialProject());
    const defaultHtml = renderWithLiveState(defaultCtx, createElement(StatusPill, { ctx: defaultCtx }));
    expect(defaultHtml).toContain('data-testid="status-knot-badge"');
    expect(defaultHtml).toContain("Knot · 17 crossings");

    const trefoilMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const tInt = trefoilMesh.getEdges().filter((e) => !trefoilMesh.isBoundaryEdge(e.id));
    trefoilMesh.setEdgeState(tInt[0]!.id, "straight");
    const trefoilCtx = createEditorContext(meshToProjectData(trefoilMesh, DEFAULT_RIBBON_PARAMS));
    const trefoilHtml = renderWithLiveState(trefoilCtx, createElement(StatusPill, { ctx: trefoilCtx }));
    expect(trefoilHtml).toContain("Trefoil (");
    expect(trefoilHtml).toContain("3<sub>1</sub>");

    const emptyCtx = createEditorContext(meshToProjectData(new HalfEdgeMesh(), DEFAULT_RIBBON_PARAMS));
    const emptyHtml = renderWithLiveState(emptyCtx, createElement(StatusPill, { ctx: emptyCtx }));
    expect(emptyHtml).not.toContain('data-testid="status-knot-badge"');
  });
});

describe("Inspector TopologySection", () => {
  test("renders knot classification, strands/alternating, crossings/reduced, writhe, Jones polynomial, and overlay toggles", () => {
    // 1. Trefoil (3_1)
    const trefoilMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const tInt = trefoilMesh.getEdges().filter((e) => !trefoilMesh.isBoundaryEdge(e.id));
    trefoilMesh.setEdgeState(tInt[0]!.id, "straight");
    const trefoilCtx = createEditorContext(meshToProjectData(trefoilMesh, DEFAULT_RIBBON_PARAMS));
    trefoilCtx.ui.getState().setShowTaitGraph(true);

    const trefoilHtml = renderWithLiveState(trefoilCtx, createElement(TopologySection, { ctx: trefoilCtx }));
    const trefoilInv = trefoilCtx.doc.getState().getDerived().invariants;
    expect(trefoilHtml).toContain('data-testid="topology-readout"');
    expect(trefoilHtml).toContain("Trefoil (");
    expect(trefoilHtml).toContain("3<sub>1</sub>");
    expect(trefoilHtml).toContain("(mirror)");
    expect(trefoilHtml).toContain("1 · Alternating");
    expect(trefoilHtml).toContain(`>${formatSignedInteger(trefoilInv.writhe)}<`);
    expect(trefoilHtml).toContain("<var>V</var>(<var>t</var>)");
    expect(trefoilHtml).toContain(`${MINUS_SIGN}<var>t</var><sup>${MINUS_SIGN}4</sup>`);
    expect(trefoilHtml).toContain("studio-math");
    expect(trefoilHtml).toContain("Tait Graph");
    expect(trefoilHtml).toContain("Highlight Redundant Crossings");

    // 2. Reduced crossings + non-alternating + Unknot (0_1) + V(t)=1 + redundant crossing count
    const unknotMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const uInt = unknotMesh.getEdges().filter((e) => !unknotMesh.isBoundaryEdge(e.id));
    unknotMesh.setEdgeState(uInt[0]!.id, "straight");
    unknotMesh.setEdgeChirality(uInt[1]!.id, "right");
    const unknotCtx = createEditorContext(meshToProjectData(unknotMesh, DEFAULT_RIBBON_PARAMS));
    unknotCtx.ui.getState().setShowRedundantCrossings(true);

    const unknotHtml = renderWithLiveState(unknotCtx, createElement(TopologySection, { ctx: unknotCtx }));
    expect(unknotHtml).toContain("Unknot (");
    expect(unknotHtml).toContain("0<sub>1</sub>");
    expect(unknotHtml).not.toContain("(mirror)");
    expect(unknotHtml).toContain("1 · Non-alternating");
    expect(unknotHtml).toContain("3 (0 reduced)");
    expect(unknotHtml).toContain('<span class="studio-math studio-topology-poly"><span class="studio-math-term">1</span></span>');
    expect(unknotHtml).toContain("Highlight Redundant Crossings (");

    // 3. Budget-skipped 3x4 Matrix (> 16 reduced crossings)
    const matrixCtx = createEditorContext(createInitialProject());
    const matrixHtml = renderWithLiveState(matrixCtx, createElement(TopologySection, { ctx: matrixCtx }));
    expect(matrixHtml).toContain("Skipped (&gt; 16 reduced)");
    expect(matrixHtml).toContain("Skipped (&gt; 16 reduced crossings)");

    // 4. Unidentified knot within budget (3x3 all-cross matrix -> 12 crossings)
    const grid3x3 = createEditorContext(
      meshToProjectData(generateMatrixMesh({ rows: 3, cols: 3, width: 150, height: 150 }), DEFAULT_RIBBON_PARAMS),
    );
    const grid3x3Html = renderWithLiveState(grid3x3, createElement(TopologySection, { ctx: grid3x3 }));
    expect(grid3x3Html).toContain("Unidentified");

    // 5. Empty mesh
    const emptyCtx = createEditorContext(meshToProjectData(new HalfEdgeMesh(), DEFAULT_RIBBON_PARAMS));
    const emptyHtml = renderWithLiveState(emptyCtx, createElement(TopologySection, { ctx: emptyCtx }));
    expect(emptyHtml).toContain("Empty");

    // 6. Open tangle (cut boundary edge)
    const cutMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const cutEdge = cutMesh.getEdges().find((e) => cutMesh.isBoundaryEdge(e.id))!;
    cutMesh.setEdgeCut(cutEdge.id, true);
    const openCtx = createEditorContext(meshToProjectData(cutMesh, DEFAULT_RIBBON_PARAMS));
    const openHtml = renderWithLiveState(openCtx, createElement(TopologySection, { ctx: openCtx }));
    expect(openHtml).toContain("Open tangle");
    expect(openHtml).toContain("2 (1 open, 1 closed) · Alternating");
    expect(openHtml).toContain("N/A (open tangle)");
    const openStatus = renderWithLiveState(openCtx, createElement(StatusPill, { ctx: openCtx }));
    expect(openStatus).toContain("1 open, 1 loop · 4 crossings");

    const ribbonHtml = renderWithLiveState(openCtx, createElement(AppearanceSection, { ctx: openCtx }));
    expect(ribbonHtml).toContain("End Cap");
  });
});

describe("Inspector tabs", () => {
  const sectionsOf = (tab: InspectorTab, viewMode: "2d" | "3d" = "2d"): string[] => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setInspectorTab(tab);
    ctx.ui.getState().setViewMode(viewMode);
    const html = renderWithLiveState(ctx, createElement(Inspector, { ctx, fitToView: () => {} }));
    expect(html).toContain(`aria-labelledby="studio-inspector-tab-${tab}"`);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    return [...html.matchAll(/data-section="(\w+)"/g)].map((m) => m[1]!);
  };

  test("each tab shows only its own sections", () => {
    expect(sectionsOf("design")).toEqual(["layers", "generate", "motifs", "symmetry", "mesh"]);
    expect(sectionsOf("style")).toEqual(["ribbon", "shape", "appearance"]);
    expect(sectionsOf("info")).toEqual(["topology"]);
  });

  test("the 3D view adds extrusion to Style and drops the 2D-only sections", () => {
    expect(sectionsOf("style", "3d")).toEqual(["extrusion3d", "ribbon", "shape", "appearance"]);
    expect(sectionsOf("design", "3d")).toEqual(["layers", "generate", "motifs", "mesh"]);
  });
});

describe("View options", () => {
  test("offer snapping and overlays in 2D, and only the theme in 3D", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setGridSnapEnabled(true);
    const flat = renderWithLiveState(ctx, createElement(ViewOptions, { ctx }));
    for (const label of ["Vertex Snap", "Grid Spacing", "Mesh Overlay", "Fabrication Outlines", "Theme"]) {
      expect(flat).toContain(label);
    }
    ctx.ui.getState().setViewMode("3d");
    const solid = renderWithLiveState(ctx, createElement(ViewOptions, { ctx }));
    expect(solid).not.toContain("Vertex Snap");
    expect(solid).toMatch(/aria-pressed="true"[^>]*>Auto</);
  });
});

describe("Inspector seam door controls", () => {
  test("appear beside Make Single Strand only when the project has seams", () => {
    const render = (project: ReturnType<typeof createInitialProject>) => {
      const ctx = createEditorContext(project);
      return renderWithLiveState(ctx, createElement(TopologySection, { ctx }));
    };
    const plain = createInitialProject();
    const plainHtml = render(plain);
    expect(plainHtml).toContain("Make Single Strand");
    expect(plainHtml).not.toContain("Open doors");
    expect(plainHtml).not.toContain("Close doors");

    const seamHtml = render(withProjectSeams(plain, [plain.edgeStates[0]!.vertices]));
    expect(seamHtml).toContain("Make Single Strand");
    expect(seamHtml).toContain("Open doors");
    expect(seamHtml).toContain("Close doors");
  });
});

describe("Inspector GeneratorControls", () => {
  test("exposes Prime Knot, Braid Frieze, and Triangular pattern options", () => {
    expect(PATTERN_KINDS.map((k) => [k.id, k.label])).toContainEqual(["primeKnot", "Prime Knot"]);
    expect(PATTERN_KINDS.map((k) => [k.id, k.label])).toContainEqual(["braidFrieze", "Braid Frieze"]);
    expect(PATTERN_KINDS.map((k) => [k.id, k.label])).toContainEqual(["triangular", "Triangular"]);

    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setInspectorSectionOpen("generate", true);
    const html = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(html).toContain('<option value="primeKnot">Prime Knot</option>');
    expect(html).toContain('<option value="braidFrieze">Braid Frieze</option>');
    expect(html).toContain('<option value="triangular">Triangular</option>');
  });

  test("renders all 15 Rolfsen-formatted prime knot presets and Size control when primeKnot is selected", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setInspectorSectionOpen("generate", true);
    ctx.ui.getState().setGeneratorSettings({ pattern: "primeKnot" });
    const html = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(html).toContain('<span class="studio-field-label">Knot</span>');
    expect(html).toContain("Hopf link (2²₁)");
    expect(html).toContain("Trefoil (3₁)");
    expect(html).toContain("Figure-eight (4₁)");
    expect(html).toContain(">6₂</option>");
    expect(html).toContain(">7₇</option>");
    for (const p of PRIME_KNOT_PRESETS) {
      expect(html).toContain(`value="${p.id}"`);
      expect(html).toContain(formatRolfsenUnicode(p.id));
    }
    expect(html).toContain("Size");
    expect(html).toContain('min="80" max="800" step="20"');
  });

  test("renders braidFrieze presets and conditional Period/Offset controls", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setInspectorSectionOpen("generate", true);

    ctx.ui.getState().setGeneratorSettings({ pattern: "braidFrieze" });
    const mercatHtml = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(mercatHtml).toContain('<span class="studio-field-label">Preset</span>');
    for (const p of BRAID_FRIEZE_PRESETS) {
      expect(mercatHtml).toContain(`<option value="${p.id}"`);
      expect(mercatHtml).toContain(p.label);
    }
    expect(mercatHtml).toContain(`min="${MIN_BRAID_ROWS}" max="${MAX_BRAID_ROWS}"`);
    expect(mercatHtml).toContain(`min="${MIN_BRAID_BAYS}" max="32"`);
    expect(mercatHtml).toContain("Cell R");
    expect(mercatHtml).toContain('min="12" step="4"');
    expect(mercatHtml).toContain(">Offset<");
    expect(mercatHtml).not.toContain(">Period<");

    ctx.ui.getState().setGeneratorSettings({
      options: {
        ...DEFAULT_GENERATOR_OPTIONS,
        braidFrieze: { ...DEFAULT_GENERATOR_OPTIONS.braidFrieze, preset: "periodic" },
      },
    });
    const periodicHtml = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(periodicHtml).toContain(">Period<");
    expect(periodicHtml).toContain(`min="${MIN_BRAID_PERIOD}" max="12"`);
    expect(periodicHtml).toContain(">Offset<");

    ctx.ui.getState().setGeneratorSettings({
      options: {
        ...DEFAULT_GENERATOR_OPTIONS,
        braidFrieze: { ...DEFAULT_GENERATOR_OPTIONS.braidFrieze, preset: "full" },
      },
    });
    const fullHtml = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(fullHtml).not.toContain(">Period<");
    expect(fullHtml).not.toContain(">Offset<");
  });

  test("renders triangular Rows, Cols, and Side controls", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setInspectorSectionOpen("generate", true);
    ctx.ui.getState().setGeneratorSettings({ pattern: "triangular" });
    const html = renderWithLiveState(ctx, createElement(GeneratorControls, { ctx }));
    expect(html).toContain("Rows");
    expect(html).toContain("Cols");
    expect(html).toContain('min="1" max="16"');
    expect(html).toContain("Side");
    expect(html).toContain('min="12" step="4"');
  });
});
