import { describe, expect, test } from "bun:test";
import { generateMatrixMesh, meshToProjectData, projectDataToMesh, serializeProject } from "../../../core/index.ts";
import type { ProjectData, Vec2 } from "../../../core/index.ts";
import type { EditorContext } from "../../index.ts";
import type { PointerKind } from "../../transientStore.ts";
import {
  applyStampStaging,
  cancelStampStaging,
  getStampError,
  getStampFrame,
  getStampSeams,
  setStampRotation,
  setStampScale,
  stageGenerator,
  startCoonsStaging,
  startStampStaging,
  startStampStagingFromJson,
} from "../index.ts";
import type { EditorToolController } from "../toolController.ts";
import { makeGridContext } from "./toolTestFixtures.ts";

/** `rows` x `cols` grid of 100-unit cells. */
function grid(rows: number, cols: number): ProjectData {
  return meshToProjectData(generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100 }));
}

/** A 2x2 grid document on (0, 0)-(200, 200) with a stamp staged at (400, 300). */
function stage(stamp: ProjectData = grid(2, 2), rows = 2, cols = 2) {
  const made = makeGridContext({ x: 0, y: 0 }, rows, cols);
  made.ctx.transient.getState().setViewportSize({ width: 800, height: 600 });
  expect(startStampStaging(made.ctx, stamp)).toEqual({ ok: true });
  return made;
}

const draftOf = (ctx: EditorContext) => ctx.transient.getState().stampDraft!;
const placementOf = (ctx: EditorContext) => draftOf(ctx).placement;
const projectOf = (ctx: EditorContext) => ctx.doc.getState().project;
const errorOf = (ctx: EditorContext) => getStampError(draftOf(ctx), projectOf(ctx));
const frameOf = (ctx: EditorContext) => getStampFrame(draftOf(ctx), ctx.transient.getState().camera);

function drag(controller: EditorToolController, from: Vec2, to: Vec2, pointerType: PointerKind = "mouse", shiftKey = false) {
  controller.onPointerDown(from, { pointerType });
  controller.onPointerMove(to, { pointerType, shiftKey });
  controller.onPointerUp(to, { pointerType });
}

describe("starting stamp staging", () => {
  test("centres the ghost in the viewport at the current pan and zoom", () => {
    const { ctx } = makeGridContext();
    ctx.transient.getState().setViewportSize({ width: 800, height: 600 });
    ctx.transient.getState().setCamera({ x: 100, y: 50, zoom: 2 });
    const before = projectOf(ctx);
    startStampStaging(ctx, grid(2, 2));

    expect(placementOf(ctx)).toEqual({ position: { x: 150, y: 125 }, rotationDeg: 0, scale: 1, mirrored: false });
    expect(projectOf(ctx)).toBe(before);
  });

  test("only one staging mode runs at a time", () => {
    const { ctx } = stage();
    startCoonsStaging(ctx, { rows: 2, cols: 2 });
    expect(ctx.transient.getState().stampDraft).toBeNull();

    startStampStaging(ctx, grid(1, 1));
    expect(ctx.transient.getState().coonsDraft).toBeNull();
    expect(draftOf(ctx)).not.toBeNull();
  });

  test("returns to the 2D view, where the ghost can be moved", () => {
    const { ctx } = makeGridContext();
    ctx.ui.getState().setViewMode("3d");
    startStampStaging(ctx, grid(1, 1));
    expect(ctx.ui.getState().viewMode).toBe("2d");
  });

  test("reads a project file", () => {
    const { ctx } = makeGridContext();
    expect(startStampStagingFromJson(ctx, serializeProject(grid(1, 3)))).toEqual({ ok: true });
    expect(draftOf(ctx).source.faces).toHaveLength(3);
  });

  test("a bad or empty file warns and starts nothing", () => {
    const empty: ProjectData = { ...grid(1, 1), vertices: [], faces: [], edgeStates: [] };
    for (const raw of ["{not-json", serializeProject(empty)]) {
      const { ctx } = makeGridContext();
      startCoonsStaging(ctx, { rows: 2, cols: 2 });
      expect(startStampStagingFromJson(ctx, raw).ok).toBe(false);
      expect(ctx.ui.getState().warningMessage).not.toBeNull();
      expect(ctx.transient.getState().stampDraft).toBeNull();
      expect(ctx.transient.getState().coonsDraft).not.toBeNull();
    }
  });
});

describe("dragging the ghost", () => {
  for (const pointerType of ["mouse", "touch"] as const) {
    test(`the body moves it with ${pointerType}, without touching the document`, () => {
      const { ctx, controller } = stage();
      const before = projectOf(ctx);
      drag(controller, { x: 420, y: 310 }, { x: 520, y: 350 }, pointerType);
      expect(placementOf(ctx).position).toEqual({ x: 500, y: 340 });
      expect(draftOf(ctx).drag).toBeNull();
      expect(projectOf(ctx)).toBe(before);
    });
  }

  test("a press outside the frame moves nothing", () => {
    const { ctx, controller } = stage();
    drag(controller, { x: 250, y: 300 }, { x: 350, y: 300 });
    expect(placementOf(ctx).position).toEqual({ x: 400, y: 300 });
  });

  test("works whatever tool is active, but leaves panning alone", () => {
    const { ctx, controller } = stage();
    ctx.ui.getState().setActiveTool("draw");
    drag(controller, { x: 400, y: 300 }, { x: 410, y: 300 });
    expect(placementOf(ctx).position).toEqual({ x: 410, y: 300 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);

    ctx.transient.getState().setSpacePanning(true);
    drag(controller, { x: 410, y: 300 }, { x: 500, y: 300 });
    expect(placementOf(ctx).position).toEqual({ x: 410, y: 300 });
  });

  test("moving near a matching edge snaps onto it and shows the seams", () => {
    const { ctx, controller } = stage();
    drag(controller, { x: 400, y: 300 }, { x: 307, y: 105 });
    expect(placementOf(ctx).position.x).toBeCloseTo(300, 9);
    expect(placementOf(ctx).position.y).toBeCloseTo(100, 9);
    const mids = getStampSeams(draftOf(ctx), projectOf(ctx)).map(({ a, b }) => [(a.x + b.x) / 2, (a.y + b.y) / 2]);
    expect(mids.sort((p, q) => p[1]! - q[1]!)).toEqual([[200, 50], [200, 150]]);
  });

  test("the snap reach is a screen distance: the same offset no longer snaps when zoomed in", () => {
    const { ctx, controller } = stage();
    ctx.transient.getState().setCamera({ x: 0, y: 0, zoom: 4 });
    drag(controller, { x: 1600, y: 1200 }, { x: 1228, y: 420 });
    expect(placementOf(ctx).position).toEqual({ x: 307, y: 105 });
    drag(controller, { x: 1228, y: 420 }, { x: 1208, y: 404 });
    expect(placementOf(ctx).position.x).toBeCloseTo(300, 9);
  });

  test("with vertex snap off it follows the pointer, or the grid when grid snap is on", () => {
    const { ctx, controller } = stage();
    ctx.ui.getState().setVertexSnapEnabled(false);
    drag(controller, { x: 400, y: 300 }, { x: 307, y: 105 });
    expect(placementOf(ctx).position).toEqual({ x: 307, y: 105 });

    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(40);
    drag(controller, { x: 307, y: 105 }, { x: 508, y: 305 });
    // The ghost's corner, 100 units up and left of its centre, lands on the grid.
    expect(placementOf(ctx).position).toEqual({ x: 500, y: 300 });
  });

  test("dragging off a snapped edge gives back the turn the snap made", () => {
    const { ctx, controller } = stage();
    setStampRotation(ctx, 5);
    controller.onPointerDown({ x: 400, y: 300 });
    controller.onPointerMove({ x: 303, y: 102 });
    expect(placementOf(ctx).rotationDeg).toBeCloseTo(0, 9);
    controller.onPointerMove({ x: 500, y: 300 });
    expect(placementOf(ctx)).toEqual({ position: { x: 500, y: 300 }, rotationDeg: 5, scale: 1, mirrored: false });
  });

  test("a system cancel puts the ghost back and keeps it staged", () => {
    const { ctx, controller } = stage();
    controller.onPointerDown({ x: 400, y: 300 }, { pointerType: "touch" });
    controller.onPointerMove({ x: 500, y: 300 }, { pointerType: "touch" });
    controller.onPointerCancel({ pointerType: "touch" });
    expect(placementOf(ctx).position).toEqual({ x: 400, y: 300 });
    expect(draftOf(ctx).drag).toBeNull();
  });
});

describe("rotate and scale handles", () => {
  test("the rotate handle turns the ghost about its centre, in 15 degree steps with Shift", () => {
    const { ctx, controller } = stage();
    const handle = frameOf(ctx).rotateHandle;
    expect(handle.x).toBeCloseTo(400, 9);
    expect(handle.y).toBeLessThan(200);
    const at = (deg: number): Vec2 => ({
      x: 400 + 150 * Math.sin((deg * Math.PI) / 180),
      y: 300 - 150 * Math.cos((deg * Math.PI) / 180),
    });
    drag(controller, handle, at(37));
    expect(placementOf(ctx).rotationDeg).toBeCloseTo(37, 6);
    expect(placementOf(ctx).position).toEqual({ x: 400, y: 300 });

    drag(controller, frameOf(ctx).rotateHandle, at(50), "touch", true);
    expect(placementOf(ctx).rotationDeg).toBe(45);
  });

  test("the scale handle resizes the ghost about its centre", () => {
    const { ctx, controller } = stage();
    const { scaleHandle } = frameOf(ctx);
    const to = { x: 400 + (scaleHandle.x - 400) * 1.5, y: 300 + (scaleHandle.y - 300) * 1.5 };
    drag(controller, scaleHandle, to);
    expect(placementOf(ctx).scale).toBeCloseTo(1.5, 9);
    expect(placementOf(ctx).position).toEqual({ x: 400, y: 300 });
  });

  test("the scale stays within sane limits", () => {
    const { ctx, controller } = stage();
    drag(controller, frameOf(ctx).scaleHandle, { x: 400, y: 300 });
    expect(placementOf(ctx).scale).toBe(0.05);
    expect(setStampScale(ctx, 1000)).toEqual({ ok: true });
    expect(placementOf(ctx).scale).toBe(20);
    expect(setStampScale(ctx, Number.NaN).ok).toBe(false);
    expect(placementOf(ctx).scale).toBe(20);
  });

  test("a finger picks handles from farther away than a mouse", () => {
    const near = (p: Vec2): Vec2 => ({ x: p.x + 18, y: p.y });
    const { ctx, controller } = stage();
    controller.onPointerDown(near(frameOf(ctx).scaleHandle), { pointerType: "mouse" });
    expect(draftOf(ctx).drag).toBeNull();
    controller.onPointerDown(near(frameOf(ctx).scaleHandle), { pointerType: "touch" });
    expect(draftOf(ctx).drag?.kind).toBe("scale");
  });
});

describe("staging keys", () => {
  test("R turns by 90 degrees and F flips left to right as seen on screen", () => {
    const { ctx, controller } = stage();
    controller.onKeyDown("r");
    expect(placementOf(ctx).rotationDeg).toBe(90);
    setStampRotation(ctx, 30);
    controller.onKeyDown("f");
    expect(placementOf(ctx)).toMatchObject({ mirrored: true, rotationDeg: 330 });
    controller.onKeyDown("f");
    expect(placementOf(ctx)).toMatchObject({ mirrored: false, rotationDeg: 30 });
  });

  test("a turn made while dragging survives the rest of the drag", () => {
    const { ctx, controller } = stage();
    controller.onPointerDown({ x: 400, y: 300 });
    controller.onPointerMove({ x: 450, y: 300 });
    controller.onKeyDown("r");
    expect(placementOf(ctx)).toMatchObject({ position: { x: 450, y: 300 }, rotationDeg: 90 });
    controller.onPointerMove({ x: 500, y: 300 });
    expect(placementOf(ctx)).toMatchObject({ position: { x: 500, y: 300 }, rotationDeg: 90 });
  });

  test("Enter welds as one undo step and marks walled seams", () => {
    const { ctx, controller } = stage();
    const before = projectOf(ctx);
    drag(controller, { x: 400, y: 300 }, { x: 307, y: 105 });
    controller.onKeyDown("Enter");

    expect(ctx.transient.getState().stampDraft).toBeNull();
    expect(projectOf(ctx).faces).toHaveLength(8);
    const mesh = projectDataToMesh(projectOf(ctx));
    const seams = mesh.getEdges().filter((e) => e.seam);
    expect(seams.map((e) => mesh.getEdgeMidpoint(e.id)).sort((p, q) => p.y - q.y)).toEqual([
      { x: 200, y: 50 },
      { x: 200, y: 150 },
    ]);
    expect(seams.every((e) => e.state === "wall")).toBe(true);

    ctx.doc.getState().undo();
    expect(projectOf(ctx)).toBe(before);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("Escape and cancel leave the document and its history untouched", () => {
    const { ctx, controller } = stage();
    const before = projectOf(ctx);
    drag(controller, { x: 400, y: 300 }, { x: 307, y: 105 });
    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().stampDraft).toBeNull();

    startStampStaging(ctx, grid(1, 1));
    cancelStampStaging(ctx);
    expect(ctx.transient.getState().stampDraft).toBeNull();
    expect(projectOf(ctx)).toBe(before);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });
});

describe("placement validity", () => {
  test("an overlapping ghost is invalid and stays staged with a warning", () => {
    const { ctx, controller } = stage();
    expect(errorOf(ctx)).toBeNull();
    controller.onPointerDown({ x: 400, y: 300 });
    controller.onPointerMove({ x: 150, y: 150 });
    expect(errorOf(ctx)).toContain("overlaps");
    controller.onPointerUp({ x: 150, y: 150 });

    const before = projectOf(ctx);
    expect(applyStampStaging(ctx).ok).toBe(false);
    expect(ctx.ui.getState().warningMessage).toContain("overlaps");
    expect(draftOf(ctx)).not.toBeNull();
    expect(projectOf(ctx)).toBe(before);
  });

  test("a large stamp is checked when the drag ends, not on every move", () => {
    const { ctx, controller } = stage(grid(20, 20), 4, 4);
    setStampScale(ctx, 0.1);
    controller.onPointerDown({ x: 400, y: 300 });
    controller.onPointerMove({ x: 150, y: 130 });
    expect(errorOf(ctx)).toBeNull();
    controller.onPointerUp({ x: 150, y: 130 });
    expect(errorOf(ctx)).toContain("overlaps");
  });

  test("validity follows the document when it changes under the ghost", () => {
    const { ctx, controller } = stage();
    drag(controller, { x: 400, y: 300 }, { x: 150, y: 150 });
    expect(errorOf(ctx)).not.toBeNull();
    ctx.doc.getState().setProject({ ...grid(1, 1), vertices: grid(1, 1).vertices.map((v) => ({ ...v, x: v.x + 900 })) });
    expect(errorOf(ctx)).toBeNull();
  });

  test("apply keeps edits made to the document while staging", () => {
    const { ctx, controller } = stage();
    drag(controller, { x: 400, y: 300 }, { x: 307, y: 105 });
    expect(errorOf(ctx)).toBeNull();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 7 });
    controller.onKeyDown("Enter");
    expect(projectOf(ctx).ribbon.ribbonWidth).toBe(7);
    expect(projectOf(ctx).faces).toHaveLength(8);
  });
});

describe("a generator staged as a stamp", () => {
  test("lands in the middle of the view and is added to the mesh on Apply", () => {
    const { ctx } = makeGridContext();
    const before = ctx.doc.getState().project;
    ctx.transient.getState().setViewportSize({ width: 800, height: 600 });
    expect(stageGenerator(ctx, "matrix", { rows: 1, cols: 3, width: 300, height: 100 })).toEqual({ ok: true });
    const draft = ctx.transient.getState().stampDraft!;
    expect(draft.placement.position).toEqual({ x: 400, y: 300 });
    expect(ctx.doc.getState().project).toBe(before);

    expect(applyStampStaging(ctx)).toEqual({ ok: true });
    const after = ctx.doc.getState().project;
    expect(after.faces).toHaveLength(before.faces.length + 3);
    expect(after.vertices.filter((v) => v.y === 250).map((v) => v.x).sort((a, b) => a - b)).toEqual([250, 350, 450, 550]);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
  });

  test("bad options leave a warning and stage nothing", () => {
    const { ctx } = makeGridContext();
    expect(stageGenerator(ctx, "matrix", { rows: 0, cols: 3 }).ok).toBe(false);
    expect(ctx.transient.getState().stampDraft).toBeNull();
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
  });
});
