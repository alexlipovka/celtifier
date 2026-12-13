import { describe, expect, test } from "bun:test";
import { DEFAULT_RIBBON_PARAMS, HalfEdgeMesh, meshToProjectData } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { createEditorContext } from "../../index.ts";
import type { EditorContext } from "../../index.ts";
import { EditorToolController } from "../toolController.ts";
import { click, makeGridContext } from "./toolTestFixtures.ts";

/** A 1x3 grid of 100-unit cells on (0, 0)-(300, 100), with Select active. */
function makeSelectContext() {
  const made = makeGridContext({ x: 0, y: 0 }, 1, 3);
  made.ctx.ui.getState().setActiveTool("select");
  return made;
}

function drag(controller: EditorToolController, from: Vec2, to: Vec2, shiftKey = false): void {
  controller.onPointerDown(from, { shiftKey });
  controller.onPointerMove(to, { shiftKey });
  controller.onPointerUp(to, { shiftKey });
}

const selectedOf = (ctx: EditorContext): string[] => [...ctx.transient.getState().selectedVertexIds].sort();
const positionsOf = (ctx: EditorContext): string[] => ctx.doc.getState().project.vertices.map((v) => `${v.x},${v.y}`).sort();
const idsAt = (ctx: EditorContext, x: number): string[] =>
  ctx.doc.getState().project.vertices.filter((v) => v.x === x).map((v) => v.id).sort();

describe("Select tool: rectangle selection", () => {
  test("a drag over empty space selects the vertices inside, showing the rectangle meanwhile", () => {
    const { ctx, controller } = makeSelectContext();
    controller.onPointerDown({ x: 250, y: -50 });
    controller.onPointerMove({ x: 350, y: 150 });
    expect(ctx.transient.getState().marquee).toEqual({ start: { x: 250, y: -50 }, end: { x: 350, y: 150 } });
    controller.onPointerUp({ x: 350, y: 150 });
    expect(ctx.transient.getState().marquee).toBeNull();
    expect(selectedOf(ctx)).toEqual(idsAt(ctx, 300));
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
  });

  test("Shift adds a rectangle or toggles one vertex; a click on empty space or Escape deselects", () => {
    const { ctx, controller } = makeSelectContext();
    drag(controller, { x: 250, y: -50 }, { x: 350, y: 150 });
    drag(controller, { x: 150, y: -50 }, { x: 240, y: 150 }, true);
    expect(selectedOf(ctx)).toEqual([...idsAt(ctx, 200), ...idsAt(ctx, 300)].sort());

    controller.onPointerDown({ x: 200, y: 0 }, { shiftKey: true });
    controller.onPointerUp({ x: 200, y: 0 }, { shiftKey: true });
    expect(selectedOf(ctx)).toHaveLength(3);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(0);

    click(controller, { x: 500, y: 500 });
    expect(selectedOf(ctx)).toEqual([]);

    drag(controller, { x: 250, y: -50 }, { x: 350, y: 150 });
    controller.onKeyDown("Escape");
    expect(selectedOf(ctx)).toEqual([]);
  });
});

describe("Select tool: moving a selection", () => {
  test("dragging one selected vertex moves them all as one undo step", () => {
    const { ctx, controller } = makeSelectContext();
    const before = ctx.doc.getState().project;
    drag(controller, { x: 150, y: -50 }, { x: 350, y: 150 });
    drag(controller, { x: 300, y: 0 }, { x: 340, y: 30 });
    expect(positionsOf(ctx)).toEqual(
      ["0,0", "0,100", "100,0", "100,100", "240,30", "240,130", "340,30", "340,130"].sort(),
    );
    expect(selectedOf(ctx)).toHaveLength(4);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project).toBe(before);
  });

  test("a move that folds faces over is refused with a warning and keeps the last good place", () => {
    const { ctx, controller } = makeSelectContext();
    drag(controller, { x: 250, y: -50 }, { x: 350, y: 150 });
    controller.onPointerDown({ x: 300, y: 0 });
    controller.onPointerMove({ x: 320, y: 0 });
    controller.onPointerMove({ x: 50, y: 0 });
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
    controller.onPointerUp({ x: 50, y: 0 });
    expect(idsAt(ctx, 320)).toHaveLength(2);
  });

  test("a separate piece cannot be dropped onto other faces", () => {
    const { ctx, controller } = makeSelectContext();
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: 150, y: 50 });
    ctx.ui.getState().setActiveTool("select");
    drag(controller, { x: 190, y: -50 }, { x: 350, y: 150 });
    expect(selectedOf(ctx)).toHaveLength(4);
    controller.onPointerDown({ x: 300, y: 0 });
    controller.onPointerMove({ x: 150, y: 0 });
    expect(ctx.ui.getState().warningMessage).toContain("overlap");
    controller.onPointerMove({ x: 500, y: 200 });
    controller.onPointerUp({ x: 500, y: 200 });
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(idsAt(ctx, 500)).toHaveLength(2);
  });

  test("Escape during the drag puts the vertices back", () => {
    const { ctx, controller } = makeSelectContext();
    const before = ctx.doc.getState().project;
    drag(controller, { x: 250, y: -50 }, { x: 350, y: 150 });
    controller.onPointerDown({ x: 300, y: 0 });
    controller.onPointerMove({ x: 340, y: 0 });
    controller.onKeyDown("Escape");
    controller.onPointerUp({ x: 340, y: 0 });
    expect(ctx.doc.getState().project).toBe(before);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(0);
  });

  test("a plain drag on an unselected vertex moves only it and drops the selection", () => {
    const { ctx, controller } = makeSelectContext();
    drag(controller, { x: 250, y: -50 }, { x: 350, y: 150 });
    drag(controller, { x: 0, y: 0 }, { x: -20, y: -20 });
    expect(selectedOf(ctx)).toEqual([]);
    expect(idsAt(ctx, 300)).toHaveLength(2);
    expect(idsAt(ctx, -20)).toHaveLength(1);
  });
});

describe("Select tool: deleting a selection", () => {
  test("Delete removes the faces with every corner selected, as one undo step", () => {
    const { ctx, controller } = makeSelectContext();
    const before = ctx.doc.getState().project;
    drag(controller, { x: 150, y: -50 }, { x: 350, y: 150 });
    controller.onKeyDown("Delete");
    const after = ctx.doc.getState().project;
    expect(after.faces).toHaveLength(2);
    expect(after.vertices.some((v) => v.x === 300)).toBe(false);
    expect(selectedOf(ctx)).toEqual([]);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project).toBe(before);
  });

  test("a click selects a vertex, and Delete cuts that corner off its face", () => {
    const { ctx, controller } = makeSelectContext();
    click(controller, { x: 300, y: 0 });
    expect(selectedOf(ctx)).toHaveLength(1);
    controller.onKeyDown("Delete");
    const after = ctx.doc.getState().project;
    expect(after.faces.map((f) => f.vertexIds.length).sort()).toEqual([3, 4, 4]);
    expect(after.vertices).toHaveLength(7);
    expect(selectedOf(ctx)).toEqual([]);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
  });

  test("Delete merges the faces around a vertex into one", () => {
    const mesh = new HalfEdgeMesh();
    const center = mesh.addVertex({ x: 0, y: 0 }, 0, "center").id;
    const rim = [0, 1, 2, 3, 4, 5].map((i) => {
      const angle = (i * Math.PI) / 3;
      return mesh.addVertex({ x: Math.round(100 * Math.cos(angle)), y: Math.round(100 * Math.sin(angle)) }, 0, `r${i}`).id;
    });
    rim.forEach((id, i) => mesh.addFace([center, id, rim[(i + 1) % 6]!], `f${i}`));
    mesh.setEdgeState(mesh.findEdgeBetween("center", "r0")!.id, "wall");
    const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));
    const controller = new EditorToolController(ctx);
    ctx.ui.getState().setActiveTool("select");

    click(controller, { x: 0, y: 0 });
    controller.onKeyDown("Delete");

    const after = ctx.doc.getState().project;
    expect(after.faces).toHaveLength(1);
    expect([...after.faces[0]!.vertexIds].sort()).toEqual(rim);
    expect(after.vertices).toHaveLength(6);
    expect(after.edgeStates).toEqual([]);
  });

  test("Delete removes the faces around a vertex when their merged outline is not strictly convex", () => {
    const { ctx, controller } = makeSelectContext();
    click(controller, { x: 100, y: 0 });
    controller.onKeyDown("Backspace");
    const after = ctx.doc.getState().project;
    expect(after.faces).toHaveLength(1);
    expect(after.vertices.map((v) => v.x).sort()).toEqual([200, 200, 300, 300]);
  });
});
