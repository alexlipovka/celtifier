import { describe, expect, test } from "bun:test";
import { deserializeProject, serializeProject, widthScaleAt } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { clearCanvas } from "../../persistence.ts";
import { KnotPipeline } from "../../pipeline.ts";
import { withProjectEdgeState } from "../../projectEdits.ts";
import type { EditorContext } from "../../index.ts";
import { click, edgeAt, makeGridContext } from "./toolTestFixtures.ts";

function makeWidthContext(rows = 3, cols = 3, origin: Vec2 = { x: 0, y: 0 }) {
  const made = makeGridContext(origin, rows, cols);
  const ui = made.ctx.ui.getState();
  ui.setActiveTool("breakline");
  ui.setActiveTool("strand");
  ui.setStrandMode("width");
  ui.setWidthBrushScale(2);
  return made;
}

/** Width scale of the strand that passes nearest to `p`. */
function scaleNear(ctx: EditorContext, p: Vec2): number {
  let best = { distance: Infinity, scale: 1 };
  for (const { segments } of ctx.doc.getState().getDerived().geometry.strands) {
    for (const segment of segments) {
      for (const [t, q] of [[0, segment.p0], [1, segment.p3]] as const) {
        const distance = Math.hypot(q.x - p.x, q.y - p.y);
        if (distance < best.distance) best = { distance, scale: widthScaleAt(segment, t) };
      }
    }
  }
  return best.scale;
}

/** Scales of the two strands at the crossing at `p`, smaller first. */
function scalesAt(ctx: EditorContext, p: Vec2): number[] {
  const { geometry } = ctx.doc.getState().getDerived();
  return geometry.strands
    .flatMap((s) => s.segments)
    .filter(({ p3 }) => Math.hypot(p3.x - p.x, p3.y - p.y) < 1e-6)
    .map((s) => widthScaleAt(s, 1))
    .sort((a, b) => a - b);
}

describe("Width brush", () => {
  test("a click widens only the strand under the pointer, in one undo step", () => {
    const { ctx, controller } = makeWidthContext();
    click(controller, { x: 106, y: 156 });
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([1, 2]);
    ctx.ui.getState().setWidthBrushScale(0.5);
    click(controller, { x: 106, y: 144 });
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([0.5, 2]);

    ctx.doc.getState().undo();
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([1, 2]);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.widthOverrides ?? []).toEqual([]);
  });

  test("painting 1x clears the override", () => {
    const { ctx, controller } = makeWidthContext();
    click(controller, { x: 106, y: 156 });
    ctx.ui.getState().setWidthBrushScale(1);
    click(controller, { x: 106, y: 156 });
    expect("widthOverrides" in ctx.doc.getState().project).toBe(false);
  });

  test("a drag along a strand paints each pass it goes through", () => {
    const { ctx, controller } = makeWidthContext();
    controller.onPointerDown({ x: 104, y: 154 });
    for (let d = 10; d <= 50; d += 5) controller.onPointerMove({ x: 100 + d, y: 150 + d });
    controller.onPointerUp({ x: 150, y: 200 });
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([1, 2]);
    expect(scalesAt(ctx, { x: 150, y: 200 })).toEqual([1, 2]);
    expect(scalesAt(ctx, { x: 200, y: 150 })).toEqual([1, 1]);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
  });

  test.each([1, -1])("a drag straight through a crossing leaves the other strand alone (slope %d)", (slope) => {
    const { ctx, controller } = makeWidthContext();
    controller.onPointerDown({ x: 130, y: 150 + 30 * slope });
    for (let d = 30; d >= -30; d--) controller.onPointerMove({ x: 100 + d, y: 150 + d * slope });
    controller.onPointerUp({ x: 70, y: 150 - 30 * slope });
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([1, 2]);
  });

  test("Shift paints the whole strand", () => {
    const { ctx, controller } = makeWidthContext(2, 2);
    const { strands } = ctx.doc.getState().getDerived().topology;
    expect(strands).toHaveLength(2);
    controller.onPointerDown({ x: 106, y: 56 }, { shiftKey: true });
    controller.onPointerUp({ x: 106, y: 56 });
    const uniform = ctx.doc.getState().getDerived().geometry.strands.map((s) =>
      s.segments.every((seg) => widthScaleAt(seg, 0) === 2 && widthScaleAt(seg, 0.5) === 2),
    );
    expect(uniform.sort()).toEqual([false, true]);
  });

  test("a wall can be painted too, also on the boundary", () => {
    const { ctx, controller } = makeWidthContext();
    click(controller, { x: 150, y: 8 });
    expect(scaleNear(ctx, { x: 150, y: 8 })).toBe(2);
  });

  test("a press away from every strand paints nothing", () => {
    const { ctx, controller } = makeWidthContext();
    const before = ctx.doc.getState().project;
    click(controller, { x: 100, y: 100 });
    expect(ctx.doc.getState().project).toBe(before);
  });

  test("symmetry paints the mirrored strand, not the other one at the mirrored crossing", () => {
    const { ctx, controller } = makeWidthContext(3, 4, { x: -200, y: -150 });
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 0, y: 0 }, angleDeg: 90 });
    click(controller, { x: -94, y: 6 });
    expect(scalesAt(ctx, { x: -100, y: 0 })).toEqual([1, 2]);
    expect(scalesAt(ctx, { x: 100, y: 0 })).toEqual([1, 2]);

    ctx.ui.getState().setSymmetry({ mode: "off" });
    const painted = ctx.doc.getState().project;
    // The mirrored strand runs through (94, 6), so clearing it there undoes the copy alone.
    ctx.ui.getState().setWidthBrushScale(1);
    click(controller, { x: 94, y: 6 });
    expect(ctx.doc.getState().project).not.toBe(painted);
    expect(scalesAt(ctx, { x: 100, y: 0 })).toEqual([1, 1]);
    expect(scalesAt(ctx, { x: -100, y: 0 })).toEqual([1, 2]);
  });

  test("hovering reports the pass that a click would paint", () => {
    const { ctx, controller } = makeWidthContext();
    controller.onPointerMove({ x: 106, y: 156 });
    const first = ctx.transient.getState().hoveredPassId;
    controller.onPointerMove({ x: 106, y: 144 });
    const second = ctx.transient.getState().hoveredPassId;
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    controller.onPointerMove({ x: 100, y: 100 });
    expect(ctx.transient.getState().hoveredPassId).toBeNull();
  });

  test("widths survive toggling the crossing to a wall and back, and the incremental result matches a fresh one", () => {
    const { ctx, controller } = makeWidthContext();
    click(controller, { x: 106, y: 156 });
    const painted = ctx.doc.getState().project;
    const { mesh } = ctx.doc.getState().getDerived();
    const [a, b] = mesh.getEdgeEndpoints(edgeAt(mesh, { x: 100, y: 100 }, { x: 100, y: 200 }));
    const walled = withProjectEdgeState(painted, [a.id, b.id], "wall");
    ctx.doc.getState().setProject(walled);
    ctx.doc.getState().setProject(withProjectEdgeState(walled, [a.id, b.id], "cross"));
    expect(scalesAt(ctx, { x: 100, y: 150 })).toEqual([1, 2]);

    const fresh = new KnotPipeline().evaluate(deserializeProject(serializeProject(ctx.doc.getState().project)));
    expect(ctx.doc.getState().getDerived().geometry).toEqual(fresh.geometry);
  });

  test("painting leaves the solved knot alone", () => {
    const { ctx, controller } = makeWidthContext();
    const before = ctx.doc.getState().getDerived();
    click(controller, { x: 106, y: 156 });
    const after = ctx.doc.getState().getDerived();
    expect(after.topology).toBe(before.topology);
    expect(after.geometryVersion).toBe(before.geometryVersion + 1);
  });

  test("Reset widths clears them all in one undo step", () => {
    const { ctx, controller } = makeWidthContext();
    click(controller, { x: 106, y: 156 });
    const painted = ctx.doc.getState().project;
    ctx.doc.getState().resetAllWidthOverrides();
    expect("widthOverrides" in ctx.doc.getState().project).toBe(false);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project).toBe(painted);
  });
});

describe("widths on a sketch", () => {
  test("survive the next stroke", () => {
    const { ctx, controller } = makeGridContext();
    clearCanvas(ctx);
    const ui = ctx.ui.getState();
    const draw = (a: Vec2, b: Vec2): void => {
      ui.setActiveTool("sketch");
      ui.setSketchMode("line");
      controller.onPointerDown(a);
      controller.onPointerMove(b);
      controller.onPointerUp(b);
    };
    draw({ x: 0, y: -100 }, { x: 87, y: 50 });
    draw({ x: 87, y: 50 }, { x: -87, y: 50 });
    const crossing = (): Vec2 =>
      ctx.doc
        .getState()
        .getDerived()
        .topology.crossings.map((c) => c.midpoint)
        .reduce((a, b) => (Math.hypot(a.x, a.y - 50) < Math.hypot(b.x, b.y - 50) ? a : b));
    ui.setActiveTool("breakline");
    ui.setActiveTool("strand");
    ui.setStrandMode("width");
    ui.setWidthBrushScale(2);
    click(controller, { x: crossing().x + 5, y: crossing().y + 5 });
    expect(scalesAt(ctx, crossing())).toEqual([1, 2]);
    draw({ x: -87, y: 50 }, { x: 0, y: -100 });
    expect(ctx.doc.getState().getDerived().topology.crossings).toHaveLength(3);
    expect(scalesAt(ctx, crossing())).toEqual([1, 2]);
  });
});
