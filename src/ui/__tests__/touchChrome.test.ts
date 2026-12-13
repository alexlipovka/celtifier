import { describe, expect, test } from "bun:test";
import { createEditorContext, startCoonsStaging } from "../../editor/index.ts";
import { createInitialProject } from "../../editor/pipeline.ts";
import {
  defaultInspectorOpen,
  defaultToolbarsOpen,
  getModifierFingerHint,
  getToolHint,
  isTouchToolDrag,
  resolveStatusReadout,
} from "../studioHelpers.ts";

describe("input-aware status hints", () => {
  test("3D hint switches to finger gestures after a touch press", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setViewMode("3d");
    ctx.transient.getState().setLastPointerType("touch");
    const readout = resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState());
    expect(readout.hintText).toBe("Drag to orbit · Two fingers to pan/zoom");
  });

  test("2D tool hints name taps and on-screen buttons instead of clicks and keys for touch", () => {
    const base = { drawMode: "quad", breaklineMode: "toggle", pinnedStrandId: null, input: "touch" } as const;
    expect(getToolHint({ ...base, activeTool: "select" })).toBe("Drag vertices · Drag a box to select · Tap strand to pin");
    expect(getToolHint({ ...base, activeTool: "select", pinnedStrandId: "s0" })).toBe(
      "Drag vertices to reshape · Unpin clears the pin",
    );
    expect(getToolHint({ ...base, activeTool: "draw" })).toBe("Press and drag to place 4 corners");
    expect(getToolHint({ ...base, activeTool: "draw", drawMode: "polygon" })).toBe(
      "Press and drag to place 3+ corners · Tap start or Close to finish",
    );
    expect(getToolHint({ ...base, activeTool: "breakline" })).toBe(
      "Tap or brush interior edges to toggle wall/cross",
    );
    expect(getToolHint({ ...base, activeTool: "deleteFace" })).toBe("Tap or brush faces to delete");
    expect(getToolHint({ ...base, activeTool: "extrude" })).toBe("Drag a boundary edge to extrude");
    expect(getToolHint({ ...base, activeTool: "pan" })).toBe(
      "Drag to pan · Pinch to zoom · Two-finger tap undoes, three-finger redoes",
    );
  });

  test("status hint follows the last pointer type and keeps mouse wording for mouse", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("deleteFace");
    expect(resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState()).hintText).toBe(
      "Click or brush faces to delete",
    );
    ctx.transient.getState().setLastPointerType("pen");
    expect(resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState()).hintText).toBe(
      "Tap or brush faces to delete",
    );
  });

  test("a palm or finger press does not replace the pen as the last pointer type in pen mode", () => {
    const { transient } = createEditorContext(createInitialProject());
    transient.getState().notePenPress();
    transient.getState().setLastPointerType("pen");
    transient.getState().setLastPointerType("touch");
    expect(transient.getState().lastPointerType).toBe("pen");
    transient.getState().setFingerDrawing(true);
    transient.getState().setLastPointerType("touch");
    expect(transient.getState().lastPointerType).toBe("touch");
  });

  test("Coons staging hint points at the Apply and Cancel buttons for touch", () => {
    const ctx = createEditorContext(createInitialProject());
    startCoonsStaging(ctx, { rows: 2, cols: 2 });
    ctx.transient.getState().setLastPointerType("touch");
    expect(resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState()).hintText).toBe(
      "Drag handles to shape the patch · Apply or Cancel to finish",
    );
  });

  test("a touch drag with a Shift-aware tool advertises the modifier finger", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.transient.getState().setLastPointerType("touch");
    ctx.transient.getState().setSymmetryGizmoDrag({
      kind: "angle",
      startPointer: { x: 0, y: 0 },
      startOrigin: { x: 0, y: 0 },
      startAngleDeg: 0,
    });
    const hint = (touchToolDrag: boolean) =>
      resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState(), touchToolDrag).hintText;
    expect(hint(true)).toBe("Drag vertices · Drag a box to select · Tap strand to pin · + finger: snap angle");
    expect(hint(false)).toBe("Drag vertices · Drag a box to select · Tap strand to pin");
    expect(resolveStatusReadout(ctx.ui.getState(), ctx.transient.getState()).hintText).toBe(
      "Drag vertices · Drag a box to select · Tap strand to pin",
    );
  });

  test("modifier-finger hint names the Shift behaviour of the active drag", () => {
    const ctx = createEditorContext(createInitialProject());
    const transient = ctx.transient.getState();
    expect(getModifierFingerHint(ctx.ui.getState(), transient)).toBeNull();
    transient.setSymmetryGizmoDrag({
      kind: "origin",
      startPointer: { x: 0, y: 0 },
      startOrigin: { x: 0, y: 0 },
      startAngleDeg: 0,
    });
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBeNull();
    transient.setSymmetryGizmoDrag(null);
    transient.setExtrudeDraft({
      edgeId: "e0",
      v0Id: "v0",
      v1Id: "v1",
      anchor: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      normalLocked: false,
      p0: { x: 0, y: 0 },
      p1: { x: 0, y: 0 },
      weldV0Id: null,
      weldV1Id: null,
      valid: true,
      error: null,
    });
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBe("+ finger: lock to normal");
  });
});

describe("status hints in the Shape tool's Adjust mode", () => {
  test("explain dragging, Shift and resetting for a mouse, and dragging and double-tap for touch", () => {
    const base = { activeTool: "shape", shapeMode: "adjust", drawMode: "quad", breaklineMode: "toggle", pinnedStrandId: null } as const;
    expect(getToolHint(base)).toBe(
      "Drag a turn's handle · Shift: no snapping · Double-click resets · Esc cancels",
    );
    expect(getToolHint({ ...base, input: "touch" })).toBe("Drag a turn's handle · Second finger: no snapping · Double-tap resets");
    expect(getToolHint({ ...base, shapeMode: "edge" })).toBe("Click or brush wall edges to paint bend styles");
  });

  test("a second finger turns snapping off while a turn is dragged", () => {
    const ctx = createEditorContext(createInitialProject());
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBeNull();
    ctx.transient.getState().setTurnDrag({ halfEdgeId: "h0", snap: null });
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBe("+ finger: no snapping");
  });
});

describe("modifier-finger hint with toggles on", () => {
  test("names the inverse of an enabled toggle", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setSnapAngle(true);
    ctx.ui.getState().setLockToNormal(true);
    ctx.transient.getState().setSymmetryGizmoDrag({
      kind: "angle",
      startPointer: { x: 0, y: 0 },
      startOrigin: { x: 0, y: 0 },
      startAngleDeg: 0,
    });
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBe("+ finger: free angle");
    ctx.transient.getState().setSymmetryGizmoDrag(null);
    ctx.transient.getState().setExtrudeDraft({
      edgeId: "e0",
      v0Id: "v0",
      v1Id: "v1",
      anchor: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      normalLocked: true,
      p0: { x: 0, y: 0 },
      p1: { x: 0, y: 0 },
      weldV0Id: null,
      weldV1Id: null,
      valid: true,
      error: null,
    });
    expect(getModifierFingerHint(ctx.ui.getState(), ctx.transient.getState())).toBe("+ finger: free offset");
  });
});

describe("touch tool drag", () => {
  test("counts touch drags only, since a finger does not modify a pen drag", () => {
    expect(isTouchToolDrag({ pointerType: "touch" })).toBe(true);
    expect(isTouchToolDrag({ pointerType: "pen" })).toBe(false);
    expect(isTouchToolDrag({ pointerType: "mouse" })).toBe(false);
    expect(isTouchToolDrag(null)).toBe(false);
  });
});

describe("inspector default", () => {
  test("starts collapsed only on a coarse pointer narrower than 1100px", () => {
    expect(defaultInspectorOpen({ coarsePointer: true, viewportWidth: 1024 })).toBe(false);
    expect(defaultInspectorOpen({ coarsePointer: true, viewportWidth: 1099 })).toBe(false);
    expect(defaultInspectorOpen({ coarsePointer: true, viewportWidth: 1100 })).toBe(true);
    expect(defaultInspectorOpen({ coarsePointer: true, viewportWidth: 1366 })).toBe(true);
    expect(defaultInspectorOpen({ coarsePointer: false, viewportWidth: 800 })).toBe(true);
  });
});

describe("toolbars default", () => {
  test("start collapsed only on a coarse pointer at phone width", () => {
    expect(defaultToolbarsOpen({ coarsePointer: true, viewportWidth: 390 })).toBe(false);
    expect(defaultToolbarsOpen({ coarsePointer: true, viewportWidth: 640 })).toBe(false);
    expect(defaultToolbarsOpen({ coarsePointer: true, viewportWidth: 641 })).toBe(true);
    expect(defaultToolbarsOpen({ coarsePointer: false, viewportWidth: 390 })).toBe(true);
  });
});
