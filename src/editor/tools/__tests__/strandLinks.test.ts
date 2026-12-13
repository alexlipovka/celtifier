import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, meshToProjectData } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { createEditorContext } from "../../index.ts";
import { EditorToolController } from "../toolController.ts";
import { click } from "./toolTestFixtures.ts";

/** Columns of two 100-unit squares with lower left corners at (`x`, 0), in Link mode; screen == world. */
function makeLinkContext(...xs: number[]) {
  const mesh = new HalfEdgeMesh();
  for (const x of xs) {
    const ids = [0, 100].map((dx) => [0, 100, 200].map((y) => mesh.addVertex({ x: x + dx, y }).id));
    for (const r of [0, 1]) {
      mesh.addFace([ids[0]![r]!, ids[1]![r]!, ids[1]![r + 1]!, ids[0]![r + 1]!]);
    }
  }
  const ctx = createEditorContext(meshToProjectData(mesh));
  ctx.ui.getState().setActiveTool("breakline");
  ctx.ui.getState().setActiveTool("strand");
  ctx.ui.getState().setStrandMode("link");
  const controller = new EditorToolController(ctx);
  const links = () => ctx.doc.getState().project.links ?? [];
  const cutCount = () => ctx.doc.getState().project.edgeStates.filter((e) => e.cut).length;
  return { ctx, controller, links, cutCount };
}

const LOW_LEFT: Vec2 = { x: 100, y: 50 };
const HIGH_LEFT: Vec2 = { x: 100, y: 150 };
const LOW_RIGHT: Vec2 = { x: 400, y: 50 };
const HIGH_RIGHT: Vec2 = { x: 400, y: 150 };

describe("Link mode", () => {
  test("two clicks link two edges in one undo step", () => {
    const { ctx, controller, links, cutCount } = makeLinkContext(0, 400);
    click(controller, LOW_LEFT);
    expect(links()).toHaveLength(0);
    expect(cutCount()).toBe(0);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(1);
    expect(cutCount()).toBe(2);
    expect(ctx.transient.getState().linkStart).toBeNull();

    ctx.doc.getState().undo();
    expect(links()).toHaveLength(0);
    expect(cutCount()).toBe(0);
  });

  test("clicking a linked edge unlinks it and leaves both edges cut", () => {
    const { controller, links, cutCount } = makeLinkContext(0, 400);
    click(controller, LOW_LEFT);
    click(controller, LOW_RIGHT);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(0);
    expect(cutCount()).toBe(2);
  });

  test("Esc or a second click on the same edge drops the first pick", () => {
    const { ctx, controller, links } = makeLinkContext(0, 400);
    click(controller, LOW_LEFT);
    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().linkStart).toBeNull();
    click(controller, LOW_RIGHT);
    click(controller, LOW_RIGHT);
    expect(ctx.transient.getState().linkStart).toBeNull();
    expect(links()).toHaveLength(0);
  });

  test("interior edges and empty canvas are ignored", () => {
    const { ctx, controller } = makeLinkContext(0, 400);
    click(controller, { x: 50, y: 100 });
    click(controller, { x: 250, y: 100 });
    expect(ctx.transient.getState().linkStart).toBeNull();
  });

  test("a link over a face is refused with a message, and the first pick stays for another try", () => {
    const { ctx, controller, links, cutCount } = makeLinkContext(0, 200, 400);
    click(controller, LOW_LEFT);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(0);
    expect(cutCount()).toBe(0);
    expect(ctx.ui.getState().warningMessage).toContain("face");
    expect(ctx.transient.getState().linkStart).not.toBeNull();
    click(controller, { x: 200, y: 50 });
    expect(links()).toHaveLength(1);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("a link across another link is refused", () => {
    const { ctx, controller, links } = makeLinkContext(0, 400);
    click(controller, LOW_LEFT);
    click(controller, HIGH_RIGHT);
    click(controller, HIGH_LEFT);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(1);
    expect(ctx.ui.getState().warningMessage).toContain("link");
  });

  test("with symmetry on, mirrored links are made and removed together", () => {
    const { ctx, controller, links } = makeLinkContext(0, 400);
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 250, y: 100 }, angleDeg: 0 });
    click(controller, LOW_LEFT);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(2);
    click(controller, HIGH_LEFT);
    expect(links()).toHaveLength(0);
  });

  test("a link that is its own mirror image is made once", () => {
    const { ctx, controller, links } = makeLinkContext(0, 400);
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 250, y: 100 }, angleDeg: 90 });
    click(controller, LOW_LEFT);
    click(controller, LOW_RIGHT);
    expect(links()).toHaveLength(1);
  });

  test("a touch pinch between the two taps keeps the first pick and links nothing", () => {
    const { ctx, controller, links } = makeLinkContext(0, 400);
    const touch = { pointerType: "touch" } as const;
    controller.onPointerDown(LOW_LEFT, touch);
    controller.onPointerUp(LOW_LEFT, touch);
    controller.onPointerDown(LOW_RIGHT, touch);
    controller.onPointerCancel(touch);
    expect(links()).toHaveLength(0);
    expect(ctx.transient.getState().linkStart).not.toBeNull();
    controller.onPointerDown(LOW_RIGHT, touch);
    controller.onPointerUp(LOW_RIGHT, touch);
    expect(links()).toHaveLength(1);
  });
});

test("rejoining a linked edge in Cut mode removes the link", () => {
  const { ctx, controller, links, cutCount } = makeLinkContext(0, 400);
  click(controller, LOW_LEFT);
  click(controller, LOW_RIGHT);
  ctx.ui.getState().setActiveTool("strand");
  ctx.ui.getState().setStrandMode("cut");
  click(controller, LOW_LEFT);
  expect(links()).toHaveLength(0);
  expect(cutCount()).toBe(1);
});
