import { describe, expect, test } from "bun:test";
import { dist } from "../../core/index.ts";
import type { Turn, Vec2 } from "../../core/index.ts";
import { distanceToCenterline } from "../../core/__tests__/movedTurnHelpers.ts";
import { sideAt, turnAt } from "../../core/__tests__/turnPositionFixtures.ts";
import { countShapeOverrides } from "../../ui/inspectorActions.ts";
import type { EditorContext } from "../index.ts";
import { getDerivedTurns } from "../pipeline.ts";
import { withProjectEdgeState } from "../projectEdits.ts";
import { click } from "../tools/__tests__/toolTestFixtures.ts";
import { EditorToolController } from "../tools/toolController.ts";
import type { PointerModifiers } from "../tools/toolController.ts";
import { createEditorContext } from "../index.ts";
import { DEFAULT_RIBBON_PARAMS, generateMatrixMesh, meshToProjectData } from "../../core/index.ts";

const shift = { shiftKey: true } as const;

/** A grid of 100-unit cells in Adjust mode, with screen equal to world; `clock.ms` is the time the controller sees. */
function makeAdjustContext(rows = 2, cols = 2) {
  const mesh = generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100 });
  const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));
  const clock = { ms: 0 };
  const controller = new EditorToolController(ctx, () => clock.ms);
  ctx.ui.getState().setActiveTool("shape");
  ctx.ui.getState().setShapeMode("adjust");
  return { ctx, controller, clock };
}

/** The turn at the edge whose middle is `edgeMid`, on the side of the face nearest `towards`. */
function handleAt(ctx: EditorContext, edgeMid: Vec2, towards: Vec2): Turn {
  const derived = ctx.doc.getState().getDerived();
  const side = sideAt(derived.mesh, edgeMid, towards);
  return getDerivedTurns(derived).find((turn) => turn.halfEdgeId === side.id)!;
}

function drag(controller: EditorToolController, from: Vec2, to: Vec2, modifiers: PointerModifiers = {}): void {
  controller.onPointerDown(from, modifiers);
  controller.onPointerMove(to, modifiers);
  controller.onPointerUp(to, modifiers);
}

const TOP = { x: 50, y: 0 };
const TOP_FACE = { x: 50, y: 50 };

describe("Shape tool, Adjust mode: dragging a turn", () => {
  test("a drag moves the turn, the strand follows, and it is one undo step", () => {
    const { ctx, controller } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    const rest = handleAt(ctx, TOP, TOP_FACE);
    expect(rest.isMoved).toBe(false);
    const target = { x: 62, y: -30 };
    expect(distanceToCenterline(doc().getDerived().geometry, target)).toBeGreaterThan(10);

    drag(controller, rest.point, target, shift);

    const moved = handleAt(ctx, TOP, TOP_FACE);
    expect(moved.isMoved).toBe(true);
    expect(dist(moved.point, target)).toBeLessThan(1e-9);
    expect(distanceToCenterline(doc().getDerived().geometry, target)).toBeLessThan(1e-6);
    expect(doc().project.turnPositions).toHaveLength(1);
    expect(doc().inTransaction).toBe(false);

    doc().undo();
    expect(doc().project.turnPositions).toBeUndefined();
    expect(doc().canUndo()).toBe(false);
    doc().redo();
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, target)).toBeLessThan(1e-9);
    expect(turnAt(doc().project, TOP, TOP_FACE)).toBeDefined();
  });

  test("without Shift the handle snaps to the line straight out from the middle of the edge", () => {
    const { ctx, controller } = makeAdjustContext();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;

    drag(controller, rest, { x: 55, y: -30 });
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: 50, y: -30 })).toBeLessThan(1e-9);

    drag(controller, { x: 50, y: -30 }, { x: 55, y: -30 }, shift);
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: 55, y: -30 })).toBeLessThan(1e-9);

    drag(controller, { x: 55, y: -30 }, { x: 70, y: -30 });
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: 70, y: -30 })).toBeLessThan(1e-9);
  });

  test("a drag that ends snapped to the rest position leaves no stored position", () => {
    const { ctx, controller } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;
    drag(controller, rest, { x: 62, y: -30 }, shift);
    expect(doc().project.turnPositions).toHaveLength(1);

    drag(controller, { x: 62, y: -30 }, { x: rest.x + 3, y: rest.y - 4 });
    expect(doc().project.turnPositions).toBeUndefined();
    const back = handleAt(ctx, TOP, TOP_FACE);
    expect(back.isMoved).toBe(false);
    expect(back.point).toEqual(rest);

    doc().undo();
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: 62, y: -30 })).toBeLessThan(1e-9);
  });

  test("with Shift a turn can be placed right beside its rest position", () => {
    const { ctx, controller } = makeAdjustContext();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;
    const near = { x: rest.x + 3, y: rest.y - 4 };
    drag(controller, rest, near, shift);
    const moved = handleAt(ctx, TOP, TOP_FACE);
    expect(moved.isMoved).toBe(true);
    expect(dist(moved.point, near)).toBeLessThan(1e-9);
  });

  test("a drag out and back to rest, or a press that barely moves, leaves no undo step", () => {
    const { ctx, controller } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;

    controller.onPointerDown(rest);
    controller.onPointerMove({ x: 62, y: -30 });
    expect(doc().project.turnPositions).toHaveLength(1);
    controller.onPointerMove(rest);
    controller.onPointerUp(rest);
    expect(doc().project.turnPositions).toBeUndefined();
    expect(doc().inTransaction).toBe(false);
    expect(doc().canUndo()).toBe(false);

    drag(controller, rest, { x: rest.x + 2, y: rest.y + 2 }, shift);
    expect(doc().project.turnPositions).toBeUndefined();
    expect(doc().canUndo()).toBe(false);
  });

  test("the ribbon follows during the drag and Esc puts everything back", () => {
    const { ctx, controller } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    const before = doc().project;
    const rest = handleAt(ctx, TOP, TOP_FACE).point;

    controller.onPointerDown(rest, shift);
    controller.onPointerMove({ x: 62, y: -30 }, shift);
    expect(doc().inTransaction).toBe(true);
    expect(ctx.transient.getState().turnDrag?.halfEdgeId).toBe(handleAt(ctx, TOP, TOP_FACE).halfEdgeId);
    expect(distanceToCenterline(doc().getDerived().geometry, { x: 62, y: -30 })).toBeLessThan(1e-6);

    controller.onKeyDown("Escape");
    expect(doc().project).toBe(before);
    expect(doc().inTransaction).toBe(false);
    expect(ctx.transient.getState().turnDrag).toBeNull();

    controller.onPointerMove({ x: 80, y: -60 }, shift);
    controller.onPointerUp({ x: 80, y: -60 }, shift);
    expect(doc().project).toBe(before);
    expect(doc().canUndo()).toBe(false);
  });

  test("a drag keeps the handle under the pointer where it was grabbed", () => {
    const { ctx, controller } = makeAdjustContext();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;
    drag(controller, { x: rest.x + 6, y: rest.y + 4 }, { x: rest.x + 26, y: rest.y - 36 }, shift);
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: rest.x + 20, y: rest.y - 40 })).toBeLessThan(1e-9);
  });

  test("a drag does not solve the knot again", () => {
    const { ctx, controller } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    const { topology, topologyVersion, geometryVersion } = doc().getDerived();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;
    controller.onPointerDown(rest, shift);
    controller.onPointerMove({ x: 62, y: -30 }, shift);
    expect(doc().getDerived().topology).toBe(topology);
    expect(doc().getDerived().geometryVersion).toBeGreaterThan(geometryVersion);
    controller.onPointerUp({ x: 62, y: -30 }, shift);
    expect(doc().getDerived().topology).toBe(topology);
    expect(doc().getDerived().topologyVersion).toBe(topologyVersion);
  });
});

describe("Shape tool, Adjust mode: limits", () => {
  const MID = { x: 150, y: 0 };
  const MID_FACE = { x: 150, y: 50 };

  test("a boundary turn goes out by one edge length and no further, and follows the pointer along the limit", () => {
    const { ctx, controller } = makeAdjustContext(3, 3);
    const rest = handleAt(ctx, MID, MID_FACE).point;
    controller.onPointerDown(rest, shift);
    controller.onPointerMove({ x: 160, y: -300 }, shift);
    expect(dist(handleAt(ctx, MID, MID_FACE).point, { x: 160, y: -100 })).toBeLessThan(1e-9);
    controller.onPointerMove({ x: 185, y: -250 }, shift);
    expect(dist(handleAt(ctx, MID, MID_FACE).point, { x: 185, y: -100 })).toBeLessThan(1e-9);
    controller.onPointerUp({ x: 185, y: -250 }, shift);
    expect(dist(handleAt(ctx, MID, MID_FACE).point, { x: 185, y: -100 })).toBeLessThan(1e-9);
  });

  test("pushed inward or sideways, a turn stops at the edge of its own face", () => {
    const { ctx, controller } = makeAdjustContext(3, 3);
    drag(controller, handleAt(ctx, MID, MID_FACE).point, { x: 160, y: 400 }, shift);
    expect(dist(handleAt(ctx, MID, MID_FACE).point, { x: 160, y: 100 })).toBeLessThan(1e-9);
    drag(controller, { x: 160, y: 100 }, { x: 500, y: 60 }, shift);
    expect(dist(handleAt(ctx, MID, MID_FACE).point, { x: 200, y: 60 })).toBeLessThan(1e-9);
  });
});

describe("Shape tool, Adjust mode: picking", () => {
  const WALL = { x: 100, y: 50 };
  const LEFT_FACE = { x: 50, y: 50 };
  const RIGHT_FACE = { x: 150, y: 50 };

  function makeWallContext() {
    const made = makeAdjustContext();
    const doc = made.ctx.doc.getState();
    const mesh = doc.getDerived().mesh;
    const [a, b] = mesh.getEdgeEndpoints(sideAt(mesh, WALL, LEFT_FACE).edge);
    doc.replaceProjectAndClearHistory(withProjectEdgeState(doc.project, [a.id, b.id], "wall"));
    return made;
  }

  test("each side of an interior wall has its own handle", () => {
    const { ctx, controller } = makeWallContext();
    const doc = () => ctx.doc.getState();
    const left = handleAt(ctx, WALL, LEFT_FACE);
    const right = handleAt(ctx, WALL, RIGHT_FACE);
    expect(left.point.x).toBeLessThan(100);
    expect(right.point.x).toBeGreaterThan(100);

    drag(controller, left.point, { x: 60, y: 40 }, shift);
    expect(turnAt(doc().project, WALL, LEFT_FACE)).toBeDefined();
    expect(turnAt(doc().project, WALL, RIGHT_FACE)).toBeUndefined();
    expect(handleAt(ctx, WALL, RIGHT_FACE).point).toEqual(right.point);

    drag(controller, right.point, { x: 140, y: 60 }, shift);
    expect(dist(handleAt(ctx, WALL, LEFT_FACE).point, { x: 60, y: 40 })).toBeLessThan(1e-9);
    expect(dist(handleAt(ctx, WALL, RIGHT_FACE).point, { x: 140, y: 60 })).toBeLessThan(1e-9);
  });

  test("an interior turn cannot cross its wall", () => {
    const { ctx, controller } = makeWallContext();
    drag(controller, handleAt(ctx, WALL, LEFT_FACE).point, { x: 130, y: 40 }, shift);
    expect(dist(handleAt(ctx, WALL, LEFT_FACE).point, { x: 100, y: 40 })).toBeLessThan(1e-9);
  });

  test("when both handles of a wall are equally near, the one on the pointer's side is grabbed", () => {
    for (const side of ["left", "right"] as const) {
      const { ctx, controller } = makeWallContext();
      drag(controller, handleAt(ctx, WALL, LEFT_FACE).point, { x: 100, y: 30 }, shift);
      drag(controller, handleAt(ctx, WALL, RIGHT_FACE).point, { x: 100, y: 30 }, shift);
      expect(handleAt(ctx, WALL, LEFT_FACE).point).toEqual(handleAt(ctx, WALL, RIGHT_FACE).point);

      const press = { x: side === "left" ? 99.6 : 100.4, y: 30 };
      const to = { x: side === "left" ? 70 : 130, y: 60 };
      drag(controller, press, to, shift);
      const [grabbed, other] = side === "left" ? [LEFT_FACE, RIGHT_FACE] : [RIGHT_FACE, LEFT_FACE];
      expect(Math.abs(handleAt(ctx, WALL, grabbed).point.x - to.x)).toBeLessThan(1);
      expect(dist(handleAt(ctx, WALL, other).point, { x: 100, y: 30 })).toBeLessThan(1e-9);
    }
  });

  test("the handle under the pointer is highlighted, and a finger reaches further than a mouse or pen", () => {
    const { ctx, controller } = makeAdjustContext();
    const turn = handleAt(ctx, TOP, TOP_FACE);
    const hovered = () => ctx.transient.getState().hoveredTurnHalfEdgeId;
    controller.onPointerMove({ x: turn.point.x + 5, y: turn.point.y });
    expect(hovered()).toBe(turn.halfEdgeId);
    controller.onPointerMove({ x: turn.point.x + 20, y: turn.point.y });
    expect(hovered()).toBeNull();

    const off = { x: turn.point.x + 20, y: turn.point.y };
    const to = { x: off.x + 10, y: off.y - 40 };
    drag(controller, off, to, { ...shift, pointerType: "pen" });
    expect(ctx.doc.getState().project.turnPositions).toBeUndefined();
    drag(controller, off, to, { ...shift, pointerType: "touch" });
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: turn.point.x + 10, y: turn.point.y - 40 })).toBeLessThan(1e-9);
    expect(hovered()).toBeNull();
  });
});

describe("Shape tool, Adjust mode: reset", () => {
  const MOVED = { x: 62, y: -30 };

  function makeMovedContext() {
    const made = makeAdjustContext();
    drag(made.controller, handleAt(made.ctx, TOP, TOP_FACE).point, MOVED, shift);
    made.clock.ms += 5000;
    return made;
  }

  test("two presses on a moved handle put it back as one undo step, for mouse, finger and pen", () => {
    for (const pointerType of ["mouse", "touch", "pen"] as const) {
      const { ctx, controller, clock } = makeMovedContext();
      const doc = () => ctx.doc.getState();
      click(controller, MOVED, { pointerType });
      expect(doc().project.turnPositions).toHaveLength(1);
      clock.ms += 250;
      click(controller, { x: MOVED.x + 2, y: MOVED.y + 1 }, { pointerType });
      expect(doc().project.turnPositions).toBeUndefined();
      expect(handleAt(ctx, TOP, TOP_FACE).isMoved).toBe(false);

      doc().undo();
      expect(dist(handleAt(ctx, TOP, TOP_FACE).point, MOVED)).toBeLessThan(1e-9);
      doc().undo();
      expect(doc().project.turnPositions).toBeUndefined();
      expect(doc().canUndo()).toBe(false);
    }
  });

  test("two slow presses, or a drag between two presses, do not reset", () => {
    const { ctx, controller, clock } = makeMovedContext();
    const doc = () => ctx.doc.getState();
    click(controller, MOVED);
    clock.ms += 900;
    click(controller, MOVED);
    expect(doc().project.turnPositions).toHaveLength(1);

    clock.ms += 5000;
    drag(controller, MOVED, { x: 70, y: -40 }, shift);
    clock.ms += 100;
    click(controller, { x: 70, y: -40 });
    expect(doc().project.turnPositions).toHaveLength(1);
    expect(dist(handleAt(ctx, TOP, TOP_FACE).point, { x: 70, y: -40 })).toBeLessThan(1e-9);
  });

  test("the movement after the second press does not drag the turn it has just reset", () => {
    const { ctx, controller, clock } = makeMovedContext();
    click(controller, MOVED);
    clock.ms += 100;
    drag(controller, MOVED, { x: 80, y: -50 }, shift);
    expect(ctx.doc.getState().project.turnPositions).toBeUndefined();
    expect(ctx.doc.getState().inTransaction).toBe(false);
  });

  test("two presses on an unmoved handle do nothing", () => {
    const { ctx, controller, clock } = makeAdjustContext();
    const rest = handleAt(ctx, TOP, TOP_FACE).point;
    click(controller, rest);
    clock.ms += 100;
    click(controller, rest);
    expect(ctx.doc.getState().project.turnPositions).toBeUndefined();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("the inspector's reset clears moved turns with the painted styles, also when they are all there is", () => {
    const { ctx } = makeMovedContext();
    const doc = () => ctx.doc.getState();
    expect(countShapeOverrides(doc().project)).toBe(1);
    doc().resetAllShapeOverrides();
    expect(doc().project.turnPositions).toBeUndefined();
    expect(countShapeOverrides(doc().project)).toBe(0);
    doc().undo();
    expect(doc().project.turnPositions).toHaveLength(1);

    ctx.ui.getState().setShapeMode("edge");
    ctx.ui.getState().setCornerBrushStyle("sharp");
    click(new EditorToolController(ctx), { x: 150, y: 0 });
    expect(countShapeOverrides(doc().project)).toBe(2);
    doc().resetAllShapeOverrides();
    expect(doc().project.cornerOverrides).toEqual([]);
    expect(doc().project.turnPositions).toBeUndefined();
    doc().undo();
    expect(countShapeOverrides(doc().project)).toBe(2);
  });
});

describe("Shape tool, Adjust mode: symmetry", () => {
  test("matching turns move together and are reset together", () => {
    const { ctx, controller, clock } = makeAdjustContext();
    const doc = () => ctx.doc.getState();
    ctx.ui.getState().setSymmetry({ mode: "cn", order: 4, origin: { x: 100, y: 100 } });
    drag(controller, handleAt(ctx, TOP, TOP_FACE).point, { x: 62, y: -30 }, shift);

    expect(doc().project.turnPositions).toHaveLength(4);
    const images = [{ x: 62, y: -30 }, { x: 230, y: 62 }, { x: 138, y: 230 }, { x: -30, y: 138 }];
    const moved = getDerivedTurns(doc().getDerived()).filter((turn) => turn.isMoved);
    for (const image of images) {
      expect(Math.min(...moved.map((turn) => dist(turn.point, image)))).toBeLessThan(1e-9);
    }
    doc().undo();
    expect(doc().project.turnPositions).toBeUndefined();
    doc().redo();

    clock.ms += 5000;
    click(controller, { x: 230, y: 62 });
    clock.ms += 100;
    click(controller, { x: 230, y: 62 });
    expect(doc().project.turnPositions).toBeUndefined();
  });

  test("a mirrored turn leans the other way", () => {
    const { ctx, controller } = makeAdjustContext();
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 100, y: 100 }, angleDeg: 90 });
    drag(controller, handleAt(ctx, TOP, TOP_FACE).point, { x: 62, y: -30 }, shift);
    const moved = getDerivedTurns(ctx.doc.getState().getDerived()).filter((turn) => turn.isMoved);
    expect(moved).toHaveLength(2);
    expect(Math.min(...moved.map((turn) => dist(turn.point, { x: 138, y: -30 })))).toBeLessThan(1e-9);
  });

  test("a turn that mirrors onto itself stays on the axis", () => {
    const { ctx, controller } = makeAdjustContext(3, 3);
    ctx.ui.getState().setSymmetry({ mode: "d1", origin: { x: 150, y: 150 }, angleDeg: 90 });
    const mid = { x: 150, y: 0 };
    const face = { x: 150, y: 50 };
    drag(controller, handleAt(ctx, mid, face).point, { x: 180, y: -40 }, shift);
    expect(ctx.doc.getState().project.turnPositions).toHaveLength(1);
    expect(dist(handleAt(ctx, mid, face).point, { x: 150, y: -40 })).toBeLessThan(1e-9);
  });
});

describe("Shape tool, Adjust mode: beside the Bend and Corner modes", () => {
  test("pressing and dragging in Adjust never paints", () => {
    const { ctx, controller } = makeAdjustContext();
    const ui = ctx.ui.getState();
    ui.setCornerBrushStyle("sharp");
    ui.setVertexCornerBrushStyle("bevel");
    click(controller, TOP);
    click(controller, { x: 0, y: 0 });
    drag(controller, TOP, { x: 150, y: 0 });
    drag(controller, handleAt(ctx, TOP, TOP_FACE).point, { x: 150, y: 0 }, shift);
    const { project } = ctx.doc.getState();
    expect(project.cornerOverrides).toEqual([]);
    expect(project.vertexCornerOverrides ?? []).toEqual([]);
    expect(ctx.transient.getState().brushStroke).toBeNull();
  });

  test("painting a Bend style, or Default, keeps the turn where it was put", () => {
    const { ctx, controller } = makeAdjustContext();
    const ui = ctx.ui.getState();
    const doc = () => ctx.doc.getState();
    const target = { x: 62, y: -30 };
    drag(controller, handleAt(ctx, TOP, TOP_FACE).point, target, shift);
    const stored = turnAt(doc().project, TOP, TOP_FACE);

    ui.setShapeMode("edge");
    for (const style of ["sharp", "pike", "pinched", "arc", "round"] as const) {
      ui.setCornerBrushStyle(style);
      click(controller, TOP);
      expect(doc().project.cornerOverrides.map((o) => o.cornerStyle)).toEqual([style]);
      const turn = handleAt(ctx, TOP, TOP_FACE);
      expect(turn.bendStyle).toBe(style);
      expect(dist(turn.point, target)).toBeLessThan(1e-9);
      expect(distanceToCenterline(doc().getDerived().geometry, target)).toBeLessThan(1e-6);
    }
    ui.setCornerBrushStyle("default");
    click(controller, TOP);
    expect(doc().project.cornerOverrides).toEqual([]);
    expect(turnAt(doc().project, TOP, TOP_FACE)).toEqual(stored!);

    ui.setShapeMode("vertex");
    ui.setVertexCornerBrushStyle("bevel");
    click(controller, { x: 0, y: 0 });
    expect(doc().project.vertexCornerOverrides).toHaveLength(1);
    expect(turnAt(doc().project, TOP, TOP_FACE)).toEqual(stored!);
  });
});
