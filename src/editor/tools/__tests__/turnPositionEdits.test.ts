import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, meshToProjectData, projectDataToMesh } from "../../../core/index.ts";
import type { ProjectData, Vec2 } from "../../../core/index.ts";
import { turnAt, withTurnAt } from "../../../core/__tests__/turnPositionFixtures.ts";
import { withProjectCornerOverride, withProjectEdgeState, withProjectSeams } from "../../index.ts";
import type { EditorContext } from "../../index.ts";
import { applyGenerator } from "../generators.ts";
import type { EditorToolController } from "../toolController.ts";
import { click, makeGridContext } from "./toolTestFixtures.ts";

const INTERIOR_MIDS: readonly Vec2[] = [
  { x: 100, y: 50 },
  { x: 100, y: 150 },
  { x: 50, y: 100 },
  { x: 150, y: 100 },
];
const TOP_WALL = INTERIOR_MIDS[0]!;
const TOP_LEFT = { x: 50, y: 50 };
const TOP_RIGHT = { x: 150, y: 50 };
const BOTTOM_LEFT = { x: 50, y: 150 };
const TOP_EDGE = { x: 50, y: 0 };
const LEFT_EDGE = { x: 0, y: 50 };
const BOTTOM_EDGE = { x: 50, y: 200 };

function pairAt(project: ProjectData, mid: Vec2): [string, string] {
  const mesh = projectDataToMesh(project);
  const [a, b] = mesh.getEdgeEndpoints(mesh.findNearestEdge(mid, 1e-6)!.edge.id);
  return [a.id, b.id];
}

/**
 * A 2x2 grid of 100-unit cells whose interior edges are walls. Moved turns: both sides of the wall between the
 * top cells, and the top-left cell's top and left edges and the bottom-left cell's bottom edge.
 */
function makeMovedContext() {
  const made = makeGridContext();
  let project = made.ctx.doc.getState().project;
  for (const mid of INTERIOR_MIDS) {
    project = withProjectEdgeState(project, pairAt(project, mid), "wall");
  }
  project = withTurnAt(project, TOP_WALL, TOP_LEFT, { along: 0.1, inward: 0.2 });
  project = withTurnAt(project, TOP_WALL, TOP_RIGHT, { along: -0.1, inward: 0.3 });
  project = withTurnAt(project, TOP_EDGE, TOP_LEFT, { along: 0.05, inward: -0.1 });
  project = withTurnAt(project, LEFT_EDGE, TOP_LEFT, { along: 0.2, inward: -0.4 });
  project = withTurnAt(project, BOTTOM_EDGE, BOTTOM_LEFT, { along: -0.15, inward: -0.25 });
  made.ctx.doc.getState().setProject(project);
  return made;
}

const projectOf = (ctx: EditorContext): ProjectData => ctx.doc.getState().project;
const movedCount = (ctx: EditorContext): number => projectOf(ctx).turnPositions?.length ?? 0;

function drag(controller: EditorToolController, ...points: [number, number][]): void {
  const at = points.map(([x, y]): Vec2 => ({ x, y }));
  controller.onPointerDown(at[0]!);
  at.slice(1).forEach((p) => controller.onPointerMove(p));
  controller.onPointerUp(at.at(-1)!);
}

describe("moved turns through edits that keep them", () => {
  test("changing the ribbon width or the bend style keeps every moved turn", () => {
    const { ctx } = makeMovedContext();
    const before = projectOf(ctx).turnPositions;
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 9 });
    ctx.doc.getState().setProject(withProjectCornerOverride(projectOf(ctx), pairAt(projectOf(ctx), TOP_WALL), "pike"));
    expect(projectOf(ctx).turnPositions).toEqual(before);
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });

  test("dragging a vertex keeps the moved turns of its edges", () => {
    const { ctx, controller } = makeMovedContext();
    ctx.ui.getState().setActiveTool("select");
    drag(controller, [0, 0], [-20, -10], [-30, -20]);

    expect(projectOf(ctx).vertices.some((v) => v.x === -30 && v.y === -20)).toBe(true);
    expect(movedCount(ctx)).toBe(5);
    expect(turnAt(projectOf(ctx), { x: -15, y: 40 }, TOP_LEFT)).toEqual({ along: 0.2, inward: -0.4 });
  });

  test("marking a wall as a seam keeps its moved turns", () => {
    const { ctx } = makeMovedContext();
    const seamed = withProjectSeams(projectOf(ctx), [pairAt(projectOf(ctx), TOP_WALL)]);
    expect(turnAt(seamed, TOP_WALL, TOP_LEFT)).toEqual({ along: 0.1, inward: 0.2 });
    expect(turnAt(seamed, TOP_WALL, TOP_RIGHT)).toEqual({ along: -0.1, inward: 0.3 });
    expect(seamed.turnPositions).toHaveLength(5);
  });

  test("a saved motif holds the moved turns of the design", () => {
    const { ctx } = makeMovedContext();
    const saved = new Map<string, string>();
    ctx.motifs.getState().open({
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => void saved.set(key, value),
      removeItem: (key) => void saved.delete(key),
    });
    expect(ctx.motifs.getState().save("Motif", projectOf(ctx))).toEqual({ ok: true });
    expect(ctx.motifs.getState().motifs[0]!.project.turnPositions).toEqual(projectOf(ctx).turnPositions);
  });
});

describe("moved turns through edits that clear them", () => {
  test("subdividing clears every moved turn and undo brings them back", () => {
    const { ctx } = makeMovedContext();
    expect(ctx.doc.getState().applyCatmullClarkSubdivision().ok).toBe(true);
    expect("turnPositions" in projectOf(ctx)).toBe(false);
    ctx.doc.getState().undo();
    expect(movedCount(ctx)).toBe(5);
  });

  test("generating a new mesh clears every moved turn", () => {
    const { ctx } = makeMovedContext();
    expect(applyGenerator(ctx, "matrix", { rows: 2, cols: 2, width: 200, height: 200 }).ok).toBe(true);
    expect("turnPositions" in projectOf(ctx)).toBe(false);
  });

  test("the next sketch stroke clears the moved turns of a sketched mesh", () => {
    const { ctx, controller } = makeGridContext();
    ctx.doc.getState().setProject(meshToProjectData(new HalfEdgeMesh()));
    ctx.ui.getState().setActiveTool("sketch");
    ctx.ui.getState().setSketchMode("line");
    drag(controller, [0, -100], [87, 50]);
    drag(controller, [87, 50], [-87, 50]);

    const sketched = projectOf(ctx);
    const mesh = projectDataToMesh(sketched);
    const side = mesh.getHalfEdges().find((he) => he.face !== null && mesh.isBoundaryEdge(he.edge) && !mesh.isEdgeCut(he.edge))!;
    const twin = mesh.requireHalfEdge(side.twin);
    ctx.doc.getState().setProject({
      ...sketched,
      turnPositions: [{ vertices: [side.origin, twin.origin], side: "left", along: 0.1, inward: -0.2 }],
    });
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();

    drag(controller, [-87, 50], [0, -100]);
    expect("turnPositions" in projectOf(ctx)).toBe(false);
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });

  test("deleting a face clears the moved turns on its side only", () => {
    const { ctx, controller } = makeMovedContext();
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, TOP_LEFT);

    const project = projectOf(ctx);
    expect(project.faces).toHaveLength(3);
    expect(turnAt(project, TOP_WALL, TOP_RIGHT)).toEqual({ along: -0.1, inward: 0.3 });
    expect(turnAt(project, BOTTOM_EDGE, BOTTOM_LEFT)).toEqual({ along: -0.15, inward: -0.25 });
    expect(project.turnPositions).toHaveLength(2);
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });

  test("extruding a boundary edge into a crossing clears its moved turn only", () => {
    const { ctx, controller } = makeMovedContext();
    ctx.ui.getState().setActiveTool("extrude");
    drag(controller, [50, 0], [50, -60]);

    const project = projectOf(ctx);
    expect(project.faces).toHaveLength(5);
    expect(turnAt(project, TOP_EDGE, TOP_LEFT)).toBeUndefined();
    expect(turnAt(project, LEFT_EDGE, TOP_LEFT)).toEqual({ along: 0.2, inward: -0.4 });
    expect(project.turnPositions).toHaveLength(4);
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });

  test("Make Single Strand clears moved turns only on the walls it opens", () => {
    const { ctx } = makeMovedContext();
    const before = projectDataToMesh(projectOf(ctx));
    const result = ctx.doc.getState().applySingleStrandSolver();
    expect(result.flips.length).toBeGreaterThan(0);

    const opened = result.flips.map((flip) => before.getEdgeMidpoint(flip.edgeId));
    const isOpened = (mid: Vec2): boolean => opened.some((p) => p.x === mid.x && p.y === mid.y);
    const project = projectOf(ctx);
    const kept = { along: 0.1, inward: 0.2 };
    expect(turnAt(project, TOP_WALL, TOP_LEFT)).toEqual(isOpened(TOP_WALL) ? undefined : kept);
    expect(project.turnPositions).toHaveLength(isOpened(TOP_WALL) ? 3 : 5);
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });

  test("opening a seam door clears the moved turns of that seam, and closing it does not bring them back", () => {
    const { ctx } = makeMovedContext();
    ctx.doc.getState().setProject(withProjectSeams(projectOf(ctx), [pairAt(projectOf(ctx), TOP_WALL)]));
    expect(movedCount(ctx)).toBe(5);

    expect(ctx.doc.getState().openSeamDoors().flips).toHaveLength(1);
    expect(turnAt(projectOf(ctx), TOP_WALL, TOP_LEFT)).toBeUndefined();
    expect(turnAt(projectOf(ctx), TOP_WALL, TOP_RIGHT)).toBeUndefined();
    expect(movedCount(ctx)).toBe(3);

    ctx.doc.getState().closeSeamDoors();
    expect(movedCount(ctx)).toBe(3);
    expect(turnAt(projectOf(ctx), LEFT_EDGE, TOP_LEFT)).toEqual({ along: 0.2, inward: -0.4 });
    expect(() => ctx.doc.getState().getDerived()).not.toThrow();
  });
});
