import { expect, test } from "bun:test";
import { HalfEdgeMesh, deserializeProject, meshToProjectData, pointInPolygon } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import {
  EditorToolController,
  createEditorContext,
  isHistoryLocked,
  isStaging,
  readProjectZones,
  setZoneOptions,
} from "../../index.ts";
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

async function applyZone({ ctx, tools, draw }: ReturnType<typeof setup>, rings: readonly (readonly Vec2[])[]): Promise<void> {
  rings.forEach(draw);
  await settle(ctx);
  tools.onKeyDown("Enter");
}

function drag(tools: EditorToolController, from: Vec2, to: Vec2): void {
  tools.onPointerDown(from);
  tools.onPointerMove({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  tools.onPointerMove(to);
  tools.onPointerUp(to);
}

const zonesOf = (ctx: EditorContext) => readProjectZones(ctx.doc.getState().project);
/** Inside the ring between `INNER` and `OUTER`, away from mesh vertices on the rim. */
const IN_ZONE: Vec2 = { x: 205, y: 190 };

test("a click with the Zone tool opens a zone, and changed settings replace it as one undo step", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  await applyZone(env, [OUTER, INNER]);
  const before = ctx.doc.getState().project;
  tools.onPointerDown(IN_ZONE);
  expect(outline()!.edited!.zone).toBe(zonesOf(ctx)[0]!);
  expect(outline()).toMatchObject({ isWeaving: false, corners: [] });

  setZoneOptions(ctx, { cellSize: 8, fill: "braids" });
  expect(ctx.ui.getState().drawnZoneOptions.cellSize).toBe(5);
  expect(ctx.doc.getState().project).toBe(before);
  await settle(ctx);
  tools.onKeyDown("Enter");
  expect(zonesOf(ctx)).toHaveLength(1);
  expect(zonesOf(ctx)[0]!.options).toMatchObject({ cellSize: 8, fill: "braids" });
  const { project } = ctx.doc.getState();
  expect(project.faces.length).toBeLessThan(before.faces.length);
  expect(project.faces).toHaveLength(zonesOf(ctx)[0]!.faceIds.size);
  ctx.doc.getState().undo();
  expect(ctx.doc.getState().project).toBe(before);
  expect(zonesOf(ctx)).toHaveLength(1);
});

test("closing an opened zone without a change leaves the knot and its hand edits alone", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  await applyZone(env, [OUTER]);
  const { project } = ctx.doc.getState();
  for (const key of ["Enter", "Escape"]) {
    tools.onPointerDown(IN_ZONE);
    expect(outline()).not.toBeNull();
    tools.onKeyDown(key);
    expect(outline()).toBeNull();
  }
  tools.onPointerDown(IN_ZONE);
  setZoneOptions(ctx, { cellSize: 8 });
  tools.onKeyDown("Escape");
  await Bun.sleep(50);
  expect(ctx.doc.getState().project).toBe(project);
});

test("Select drags a corner of an applied zone and weaves it anew by itself, beside other zones", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  await applyZone(env, [OUTER.map(({ x, y }) => ({ x: x + 700, y }))]);
  await applyZone(env, [OUTER]);
  const [other] = zonesOf(ctx);
  const before = ctx.doc.getState().project;
  ctx.ui.getState().setActiveTool("select");
  drag(tools, OUTER[0]!, { x: -450, y: -420 });
  await settle(ctx);
  expect(outline()).toBeNull();
  expect(zonesOf(ctx).map((z) => z.id).sort()).toEqual(["z1", "z2"]);
  const changed = zonesOf(ctx).find((z) => z.id === "z2")!;
  expect(changed.rings[0]![0]).toEqual({ x: -450, y: -420 });
  expect([...zonesOf(ctx).find((z) => z.id === "z1")!.faceIds]).toEqual([...other!.faceIds]);
  ctx.doc.getState().undo();
  expect(ctx.doc.getState().project).toBe(before);

  tools.onPointerDown(OUTER[0]!);
  tools.onPointerUp(OUTER[0]!);
  expect(outline()).toBeNull();
  expect(ctx.doc.getState().project).toBe(before);
});

test("a dragged corner that leaves no room keeps the zone open and the knot as it was", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  const triangle = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 200, y: 300 }];
  await applyZone(env, [triangle]);
  const before = ctx.doc.getState().project;
  ctx.ui.getState().setActiveTool("select");
  drag(tools, triangle[2]!, { x: 200, y: 16 });
  await settle(ctx);
  expect(outline()!.problem).not.toBeNull();
  expect(ctx.ui.getState().warningMessage).not.toBeNull();
  expect(ctx.doc.getState().project).toBe(before);
  tools.onHistoryTap("undo");
  expect(outline()!.rings).toBe(zonesOf(ctx)[0]!.rings);
  expect(outline()!.problem).toBeNull();
  tools.onKeyDown("Escape");
  expect(outline()).toBeNull();
});

test("Select moves corners of a zone that is not applied yet, and undo moves them back", async () => {
  const { ctx, tools, draw, outline } = setup();
  draw(OUTER);
  ctx.ui.getState().setActiveTool("select");
  drag(tools, OUTER[2]!, { x: 420, y: 380 });
  expect(outline()!.rings[0]![2]).toEqual({ x: 420, y: 380 });
  tools.onHistoryTap("undo");
  expect(outline()!.rings[0]).toEqual([...OUTER]);

  tools.onPointerDown(OUTER[2]!);
  tools.onPointerMove({ x: 500, y: 500 });
  tools.onKeyDown("Escape");
  expect(outline()!.rings[0]).toEqual([...OUTER]);
  await settle(ctx);
  expect(ctx.doc.getState().project.faces).toHaveLength(0);
});

test("zones survive saving and other edits, until their own faces change", async () => {
  const env = setup();
  const { ctx } = env;
  ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
  await applyZone(env, [OUTER]);
  const [zone] = zonesOf(ctx);
  const loaded = deserializeProject(JSON.parse(JSON.stringify(ctx.doc.getState().project)));
  expect(readProjectZones(loaded)).toEqual([zone!]);
  expect(zone!.symmetry).toMatchObject({ mode: "d1", angleDeg: 90 });

  ctx.doc.getState().setRibbonParams({ tension: 0.4 });
  expect(zonesOf(ctx)[0]).toBe(zone!);
  ctx.doc.getState().applyCatmullClarkSubdivision();
  expect(zonesOf(ctx)).toHaveLength(0);
});

test("an opened zone keeps its own symmetry until another is set", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  await applyZone(env, [OUTER]);
  ctx.ui.getState().setSymmetry({ mode: "d2" });
  tools.onPointerDown(IN_ZONE);
  expect(outline()!.edited!.symmetry.mode).toBe("off");
  ctx.ui.getState().setSymmetry({ mode: "cn", order: 3 });
  expect(outline()!.edited!.symmetry.mode).toBe("cn");
  expect(outline()!.isWeaving).toBe(true);
});

test("a small drag bends the weave of an applied zone instead of shuffling it", async () => {
  const env = setup();
  const { ctx, tools, outline } = env;
  await applyZone(env, [OUTER, INNER]);
  const before = ctx.doc.getState().project;
  ctx.ui.getState().setActiveTool("select");
  tools.onPointerDown(OUTER[0]!);
  for (let k = 1; k <= 8; k++) {
    tools.onPointerMove({ x: -300 - 5 * k, y: -300 - 3 * k });
    expect(outline()!.isWeaving).toBe(false);
    expect(outline()!.preview!.getFaces()).toHaveLength(before.faces.length);
    await Bun.sleep(0);
  }
  tools.onPointerUp({ x: -340, y: -324 });
  await settle(ctx);
  const { project } = ctx.doc.getState();
  expect(outline()).toBeNull();
  expect(project.faces).toHaveLength(before.faces.length);
  expect(project.vertices).not.toEqual(before.vertices);
  expect(zonesOf(ctx)[0]!.rings[0]![0]).toEqual({ x: -340, y: -324 });
});
