import { describe, expect, test } from "bun:test";
import {
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
} from "../../core/index.ts";
import type { HalfEdgeMesh, ProjectData, Vec2 } from "../../core/index.ts";
import { ViewportController } from "../../renderers/canvas2d/index.ts";
import { stageStampFile } from "../../ui/studioHelpers.ts";
import { handleEditorKeyDown } from "../../ui/useKeyboardShortcuts.ts";
import { EditorToolController, createEditorContext, getStampFrame } from "../index.ts";

/** A one-strand 2x3 grid of 100-unit cells with one crossing flipped. */
function capsule(): ProjectData {
  const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
  mesh.setEdgeChirality(mesh.findNearestEdge({ x: 50, y: 100 }, 1)!.edge.id, "right");
  return meshToProjectData(mesh);
}

function openEditor(project: ProjectData) {
  const ctx = createEditorContext(project);
  ctx.transient.getState().setViewportSize({ width: 800, height: 600 });
  const tools = new EditorToolController(ctx);
  const listeners = new Map<string, (e: unknown) => void>();
  const canvas = {
    addEventListener: (type: string, listener: (e: unknown) => void) => listeners.set(type, listener),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;
  new ViewportController(canvas, ctx, tools);
  return {
    ctx,
    send: (type: string, p: Vec2, pointerType = "mouse", pointerId = 1) =>
      listeners.get(type)!({ pointerId, pointerType, button: 0, shiftKey: false, clientX: p.x, clientY: p.y }),
    press: (key: string) =>
      handleEditorKeyDown(
        { key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, target: null, preventDefault: () => {} },
        ctx,
        { fitToView: () => {}, toolController: tools },
      ),
  };
}

const strandCount = (project: ProjectData): number => solveKnot(projectDataToMesh(project)).strands.length;

/** State and chirality of every interior edge off the line x = 300, by midpoint. */
function edgesAwayFromSeam(mesh: HalfEdgeMesh): Record<string, string> {
  return Object.fromEntries(
    mesh
      .getEdges()
      .filter((e) => !mesh.isBoundaryEdge(e.id))
      .map((e) => ({ e, mid: mesh.getEdgeMidpoint(e.id) }))
      .filter(({ mid }) => Math.abs(mid.x - 300) > 1)
      .map(({ e, mid }) => [`${Math.round(mid.x)},${Math.round(mid.y)}`, `${e.state}:${mesh.getEdgeChirality(e.id)}`]),
  );
}

describe("stamping a capsule from a file", () => {
  test("drag beside a grid, apply, open doors: one strand, edges off the seam unchanged", async () => {
    const { ctx, send, press } = openEditor(capsule());
    const project = () => ctx.doc.getState().project;
    expect(strandCount(project())).toBe(1);

    await stageStampFile(ctx, new File([serializeProject(capsule())], "capsule.json"));
    send("pointerdown", { x: 400, y: 300 });
    send("pointermove", { x: 420, y: 200 });
    send("pointermove", { x: 455, y: 104 });
    send("pointerup", { x: 455, y: 104 });
    expect(project().faces).toHaveLength(6);

    press("Enter");
    expect(project().faces).toHaveLength(12);
    expect(strandCount(project())).toBe(2);
    const welded = edgesAwayFromSeam(projectDataToMesh(project()));
    expect(welded["50,100"]).toBe("cross:right");
    expect(welded["350,100"]).toBe("cross:right");

    ctx.doc.getState().openSeamDoors();
    expect(strandCount(project())).toBe(1);
    expect(edgesAwayFromSeam(projectDataToMesh(project()))).toEqual(welded);

    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(project().faces).toHaveLength(6);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("on touch a second finger snaps the rotation, and two fingers pinch when no drag runs", async () => {
    const { ctx, send } = openEditor(capsule());
    await stageStampFile(ctx, new File([serializeProject(capsule())], "capsule.json"));
    const draft = () => ctx.transient.getState().stampDraft!;
    const { rotateHandle } = getStampFrame(draft(), ctx.transient.getState().camera);

    send("pointerdown", rotateHandle, "touch");
    send("pointermove", { x: 470, y: 170 }, "touch");
    expect(draft().placement.rotationDeg % 15).not.toBe(0);
    send("pointerdown", { x: 100, y: 500 }, "touch", 2);
    send("pointermove", { x: 472, y: 170 }, "touch");
    expect(draft().placement.rotationDeg).toBe(30);
    send("pointerup", { x: 100, y: 500 }, "touch", 2);
    send("pointerup", { x: 472, y: 170 }, "touch");

    const placed = draft().placement;
    send("pointerdown", { x: 350, y: 300 }, "touch", 3);
    send("pointerdown", { x: 450, y: 300 }, "touch", 4);
    send("pointermove", { x: 500, y: 300 }, "touch", 4);
    expect(ctx.transient.getState().camera.zoom).toBeCloseTo(1.5, 9);
    expect(draft().placement).toEqual(placed);
  });
});
