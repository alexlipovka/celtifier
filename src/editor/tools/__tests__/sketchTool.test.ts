import { describe, expect, test } from "bun:test";
import { deserializeProject, serializeProject } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { clearCanvas, readProjectSketch } from "../../index.ts";
import type { EditorContext } from "../../index.ts";
import type { EditorToolController } from "../toolController.ts";
import { click, makeGridContext } from "./toolTestFixtures.ts";

/** An empty canvas, or with `grid` a 2x2 grid over (0, 0)-(200, 200). */
function makeSketchContext({ grid = false }: { readonly grid?: boolean } = {}) {
  const made = makeGridContext();
  if (!grid) {
    clearCanvas(made.ctx);
  }
  made.ctx.ui.getState().setActiveTool("sketch");
  made.ctx.ui.getState().setSketchMode("line");
  return made;
}

function drag(controller: EditorToolController, ...points: [number, number][]): void {
  const at = points.map(([x, y]): Vec2 => ({ x, y }));
  controller.onPointerDown(at[0]!);
  at.slice(1).forEach((p) => controller.onPointerMove(p));
  controller.onPointerUp(at.at(-1)!);
}

function drawTriangle(controller: EditorToolController): void {
  drag(controller, [0, -100], [87, 50]);
  drag(controller, [87, 50], [-87, 50]);
  drag(controller, [-87, 50], [0, -100]);
}

const strokesOf = (ctx: EditorContext) => readProjectSketch(ctx.doc.getState().project);
const crossingsOf = (ctx: EditorContext): number => ctx.doc.getState().getDerived().topology.crossings.length;
const undoSteps = (ctx: EditorContext): number => ctx.doc.temporal.getState().pastStates.length;

/** Middle of the interior mesh edge nearest to `p`. */
function crossingNear(ctx: EditorContext, p: Vec2): Vec2 {
  const { mesh } = ctx.doc.getState().getDerived();
  const mids = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id)).map((e) => mesh.getEdgeMidpoint(e.id));
  return mids.reduce((a, b) => (Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b));
}

describe("Sketch tool", () => {
  test("three lines make a one-strand knot with 3 crossings, rebuilt after each stroke in one undo step", () => {
    const { ctx, controller } = makeSketchContext();
    const before = undoSteps(ctx);
    drag(controller, [0, -100], [87, 50]);
    expect(crossingsOf(ctx)).toBe(1);
    drag(controller, [87, 50], [-87, 50]);
    expect(crossingsOf(ctx)).toBe(2);
    drag(controller, [-87, 50], [0, -100]);
    expect(crossingsOf(ctx)).toBe(3);
    expect(ctx.doc.getState().getDerived().topology.strands).toHaveLength(1);
    expect(undoSteps(ctx)).toBe(before + 3);
  });

  test("strokes add to a mesh that was not sketched, and erasing them leaves it as it was", () => {
    const { ctx, controller } = makeSketchContext({ grid: true });
    const original = ctx.doc.getState().project;
    drag(controller, [400, 0], [500, 0]);
    drag(controller, [500, 0], [500, 100]);
    const { project } = ctx.doc.getState();
    expect(strokesOf(ctx)).toHaveLength(2);
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(project.vertices.slice(0, original.vertices.length)).toEqual([...original.vertices]);
    expect(project.faces.slice(0, original.faces.length)).toEqual([...original.faces]);
    expect(crossingsOf(ctx)).toBe(4 + 2);

    ctx.ui.getState().setSketchMode("erase");
    click(controller, { x: 450, y: 0 });
    click(controller, { x: 500, y: 50 });
    expect(strokesOf(ctx)).toBeNull();
    expect(ctx.doc.getState().project.faces).toEqual(original.faces);
    expect(ctx.doc.getState().project.edgeStates).toEqual(original.edgeStates);
  });

  test("edits to the rest of the mesh keep the sketch open for more strokes", () => {
    const { ctx, controller } = makeSketchContext({ grid: true });
    drag(controller, [400, 0], [500, 0]);
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: 50, y: 50 });
    expect(strokesOf(ctx)).toHaveLength(1);
    ctx.ui.getState().setActiveTool("sketch");
    drag(controller, [500, 0], [500, 100]);
    expect(strokesOf(ctx)).toHaveLength(2);
  });

  test("a stroke over the mesh that is already there is refused with a warning", () => {
    const { ctx, controller } = makeSketchContext({ grid: true });
    const original = ctx.doc.getState().project;
    drag(controller, [50, 50], [150, 150]);
    expect(ctx.doc.getState().project).toBe(original);
    expect(ctx.ui.getState().warningMessage).toContain("overlaps");
  });

  test("freehand keeps the drawn curve, line mode only its ends", () => {
    const { ctx, controller } = makeSketchContext();
    const arc = Array.from({ length: 31 }, (_, i): [number, number] => [
      -100 * Math.cos((i * Math.PI) / 30),
      100 * Math.sin((i * Math.PI) / 30),
    ]);
    ctx.ui.getState().setSketchMode("freehand");
    drag(controller, ...arc);
    expect(strokesOf(ctx)![0]!.points.length).toBeGreaterThan(2);
    ctx.doc.getState().undo();
    ctx.ui.getState().setSketchMode("line");
    drag(controller, ...arc);
    expect(strokesOf(ctx)![0]!.points).toHaveLength(2);
  });

  test("a click draws nothing and keeps the open mesh", () => {
    const { ctx, controller } = makeSketchContext();
    const original = ctx.doc.getState().project;
    click(controller, { x: 10, y: 10 });
    expect(ctx.doc.getState().project).toBe(original);
  });

  test("Escape drops the stroke being drawn", () => {
    const { ctx, controller } = makeSketchContext();
    const original = ctx.doc.getState().project;
    controller.onPointerDown({ x: 0, y: 0 });
    controller.onPointerMove({ x: 100, y: 0 });
    controller.onKeyDown("Escape");
    controller.onPointerUp({ x: 100, y: 0 });
    expect(ctx.doc.getState().project).toBe(original);
    expect(ctx.transient.getState().sketchDraft).toBeNull();
  });

  test("grid snap puts stroke ends on the grid", () => {
    const { ctx, controller } = makeSketchContext();
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(50);
    drag(controller, [4, -3], [108, 6]);
    expect(strokesOf(ctx)![0]!.points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  });

  test("symmetry repeats a stroke, and erasing one copy erases them all", () => {
    const { ctx, controller } = makeSketchContext();
    ctx.ui.getState().setSymmetry({ mode: "cn", order: 5 });
    drag(controller, [0, 0], [150, 0]);
    expect(strokesOf(ctx)).toHaveLength(5);
    drag(controller, [150, 0], [150 * Math.cos((2 * Math.PI) / 5), 150 * Math.sin((2 * Math.PI) / 5)]);
    expect(strokesOf(ctx)).toHaveLength(10);

    ctx.ui.getState().setSketchMode("erase");
    click(controller, { x: 75, y: 0 });
    expect(strokesOf(ctx)).toHaveLength(5);
    expect(crossingsOf(ctx)).toBe(5);
  });

  test("a stroke on a mirror axis is drawn once", () => {
    const { ctx, controller } = makeSketchContext();
    ctx.ui.getState().setSymmetry({ mode: "d1" });
    drag(controller, [0, 0], [150, 0]);
    expect(strokesOf(ctx)).toHaveLength(1);
  });

  test("one erase drag removes every stroke it touches in one undo step", () => {
    const { ctx, controller } = makeSketchContext();
    drawTriangle(controller);
    const before = undoSteps(ctx);
    ctx.ui.getState().setSketchMode("erase");
    drag(controller, [43, -25], [0, 0], [-43, -25]);
    expect(strokesOf(ctx)).toHaveLength(1);
    expect(undoSteps(ctx)).toBe(before + 1);
    drag(controller, [0, 50], [0, 60]);
    expect(strokesOf(ctx)).toEqual([]);
    expect(ctx.doc.getState().project.faces).toHaveLength(0);
  });

  test("erasing on a mesh that was not sketched changes nothing and explains why", () => {
    const { ctx, controller } = makeSketchContext();
    const original = ctx.doc.getState().project;
    ctx.ui.getState().setSketchMode("erase");
    click(controller, { x: 100, y: 50 });
    expect(ctx.doc.getState().project).toBe(original);
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
  });

  test("a stroke that cannot be placed leaves the sketch alone and warns", () => {
    const { ctx, controller } = makeSketchContext();
    ctx.ui.getState().setVertexSnapEnabled(false);
    drag(controller, [0, 0], [400, 0.01]);
    drag(controller, [0, 0], [400, -0.01]);
    const kept = ctx.doc.getState().project;
    drag(controller, [0, 0], [400, 0]);
    expect(ctx.doc.getState().project).toBe(kept);
    expect(ctx.ui.getState().warningMessage).toContain("close");
  });
});

describe("Sketch and edits to its mesh", () => {
  test("wall, straight and flip edits on sketched edges survive later strokes", () => {
    const { ctx, controller } = makeSketchContext();
    drawTriangle(controller);
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, crossingNear(ctx, { x: 0, y: 50 }));
    ui.setBreaklineMode("flip");
    click(controller, crossingNear(ctx, { x: 43, y: -25 }));
    expect(crossingsOf(ctx)).toBe(2);

    ui.setActiveTool("sketch");
    drag(controller, [0, -100], [0, -220]);
    expect(crossingsOf(ctx)).toBe(3);
    const strokes = strokesOf(ctx)!;
    expect(strokes.map((s) => s.state ?? "cross").sort()).toEqual(["cross", "cross", "cross", "wall"]);
    expect(strokes.filter((s) => s.chirality === "right")).toHaveLength(1);
  });

  test("an edit that changes the mesh itself disconnects the sketch until it is undone", () => {
    const { ctx, controller } = makeSketchContext();
    drawTriangle(controller);
    ctx.doc.getState().applyCatmullClarkSubdivision();
    expect(strokesOf(ctx)).toBeNull();
    drag(controller, [300, 0], [400, 0]);
    expect(strokesOf(ctx)).toHaveLength(1);
    expect(crossingsOf(ctx)).toBeGreaterThan(3 + 1);
    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(strokesOf(ctx)).toHaveLength(3);
  });

  test("a saved and reopened sketch can be drawn on", () => {
    const { ctx, controller } = makeSketchContext();
    drawTriangle(controller);
    ctx.doc.getState().setProject(deserializeProject(serializeProject(ctx.doc.getState().project)));
    drag(controller, [0, -100], [0, -220]);
    expect(strokesOf(ctx)).toHaveLength(4);
  });

  test("damaged sketch data in a file counts as no sketch", () => {
    const { ctx, controller } = makeSketchContext();
    drawTriangle(controller);
    const { project } = ctx.doc.getState();
    const options = { ...project.generator!.options, strokes: [{ points: [[0, "x"]] }] };
    expect(readProjectSketch({ ...project, generator: { kind: "sketch", options } })).toBeNull();
  });
});
