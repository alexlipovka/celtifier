import { expect, test } from "bun:test";
import { HalfEdgeMesh, meshToProjectData, pointInPolygon } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { EditorToolController, createEditorContext, isHistoryLocked, isStaging } from "../../index.ts";
import type { EditorContext } from "../../index.ts";

const OUTER: readonly Vec2[] = [{ x: -300, y: -300 }, { x: 300, y: -300 }, { x: 300, y: 300 }, { x: -300, y: 300 }];
const INNER: readonly Vec2[] = OUTER.map(({ x, y }) => ({ x: x / 3, y: y / 3 }));

function setup() {
  const ctx = createEditorContext(meshToProjectData(new HalfEdgeMesh()));
  ctx.ui.getState().setActiveTool("zone");
  const tools = new EditorToolController(ctx);
  const draw = (ring: readonly Vec2[]): void => {
    for (const p of [...ring, ring[0]!]) {
      tools.onPointerMove(p);
      tools.onPointerDown(p);
      tools.onPointerUp(p);
    }
  };
  return { ctx, tools, draw, outline: () => ctx.transient.getState().zoneOutline };
}

async function settle(ctx: EditorContext): Promise<void> {
  while (ctx.transient.getState().zoneOutline?.isWeaving) {
    await Bun.sleep(5);
  }
}

const faceCenters = (ctx: EditorContext): Vec2[] => {
  const { mesh } = ctx.doc.getState().getDerived();
  return mesh.getFaces().map(({ id }) => mesh.getFaceCentroid(id));
};

test("outlines a zone with a hole, weaves it, and adds it as one undo step", async () => {
  const { ctx, tools, draw, outline } = setup();
  draw(OUTER);
  expect(outline()!.rings).toHaveLength(1);
  draw(INNER);
  await settle(ctx);
  expect(outline()!.problem).toBeNull();
  expect(outline()!.areas[0]!.holes).toHaveLength(1);
  expect(ctx.doc.getState().project.faces).toHaveLength(0);

  const cells = outline()!.preview!.getFaces().length;
  tools.onKeyDown("Enter");
  expect(outline()).toBeNull();
  expect(faceCenters(ctx)).toHaveLength(cells);
  expect(faceCenters(ctx).some((p) => pointInPolygon(p, INNER))).toBe(false);
  ctx.doc.getState().undo();
  expect(ctx.doc.getState().project.faces).toHaveLength(0);
});

test("a second zone keeps clear of the first", async () => {
  const { ctx, tools, draw } = setup();
  draw(INNER);
  await settle(ctx);
  tools.onKeyDown("Enter");
  const first = faceCenters(ctx);
  draw(OUTER);
  await settle(ctx);
  tools.onKeyDown("Enter");
  const all = faceCenters(ctx);
  expect(all.slice(0, first.length)).toEqual(first);
  expect(all.length).toBeGreaterThan(first.length);
  expect(all.slice(first.length).some((p) => pointInPolygon(p, INNER))).toBe(false);
});

test("follows changed options and mirrors rings with symmetry", async () => {
  const { ctx, draw, outline } = setup();
  draw(INNER.map(({ x, y }) => ({ x: x + 200, y })));
  await settle(ctx);
  const before = outline()!.preview!.getFaces().length;
  ctx.ui.getState().setDrawnZoneOptions({ cellSize: 3 });
  expect(outline()!.isWeaving).toBe(true);
  await settle(ctx);
  expect(outline()!.preview!.getFaces().length).toBeGreaterThan(before);
  expect(outline()!.areas).toHaveLength(1);
  ctx.ui.getState().setSymmetry({ mode: "d2" });
  await settle(ctx);
  expect(outline()!.areas).toHaveLength(2);
});

test("undo takes back corners and reopens rings, and leaves the document alone", () => {
  const { tools, ctx, outline } = setup();
  const { project } = ctx.doc.getState();
  for (const p of OUTER.slice(0, 3)) {
    tools.onPointerDown(p);
  }
  expect(isStaging(ctx.transient.getState())).toBe(false);
  expect(isHistoryLocked(ctx.transient.getState())).toBe(true);
  tools.onKeyDown("Enter");
  expect(isStaging(ctx.transient.getState())).toBe(true);
  tools.onHistoryTap("undo");
  expect(outline()).toMatchObject({ rings: [], isWeaving: false });
  expect(outline()!.corners).toHaveLength(3);
  tools.onHistoryTap("undo");
  expect(outline()!.corners).toHaveLength(2);
  tools.onKeyDown("Enter");
  expect(outline()!.rings).toHaveLength(0);
  expect(ctx.doc.getState().project).toBe(project);
});

test("switching tools or a pointer cancel keeps finished rings; Escape drops the open ring, then the zone", async () => {
  const { tools, ctx, draw, outline } = setup();
  draw(OUTER);
  await settle(ctx);
  tools.onPointerDown({ x: 0, y: 0 });
  tools.onPointerCancel({ pointerType: "touch" });
  expect(outline()!.corners).toHaveLength(1);
  tools.onKeyDown("Escape");
  expect(outline()!.corners).toHaveLength(0);
  tools.cancelActiveTool();
  expect(outline()!.rings).toHaveLength(1);
  await settle(ctx);
  expect(outline()!.preview).not.toBeNull();
  tools.onKeyDown("Escape");
  expect(outline()).toBeNull();
});

test("a zone with no room says so and cannot be applied", async () => {
  const { tools, ctx, draw, outline } = setup();
  ctx.ui.getState().setVertexSnapEnabled(false);
  draw(OUTER.map(({ x, y }) => ({ x: x / 15, y: y / 15 })));
  if (outline()!.rings.length === 0) {
    tools.onKeyDown("Enter");
  }
  await settle(ctx);
  expect(outline()!.problem).toContain("too narrow");
  tools.onKeyDown("Enter");
  expect(ctx.doc.getState().project.faces).toHaveLength(0);
});

test("fingers place corners on release", () => {
  const { tools, outline } = setup();
  tools.onPointerDown({ x: 0, y: 0 }, { pointerType: "touch" });
  expect(outline()!.corners).toHaveLength(0);
  tools.onPointerMove({ x: 50, y: 50 }, { pointerType: "touch" });
  tools.onPointerUp({ x: 50, y: 50 }, { pointerType: "touch" });
  expect(outline()!.corners).toEqual([{ x: 50, y: 50 }]);
  expect(outline()!.cursor).toBeNull();
});
