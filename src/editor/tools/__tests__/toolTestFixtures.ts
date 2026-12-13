import { DEFAULT_RIBBON_PARAMS, generateMatrixMesh, meshToProjectData } from "../../../core/index.ts";
import type { HalfEdgeMesh, Vec2 } from "../../../core/index.ts";
import { createEditorContext } from "../../index.ts";
import type { EditorContext } from "../../index.ts";
import { EditorToolController } from "../toolController.ts";
import type { PointerModifiers } from "../toolController.ts";

/** Grid of 100-unit cells starting at `origin`; the camera is at zoom 1, so screen == world. */
export function makeGridContext(origin: Vec2 = { x: 0, y: 0 }, rows = 2, cols = 2) {
  const mesh = generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100, origin });
  const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));
  const controller = new EditorToolController(ctx);
  return { ctx, controller };
}

export function edgeAt(mesh: HalfEdgeMesh, a: Vec2, b: Vec2): string {
  const find = (p: Vec2) => mesh.getVertices().find((v) => v.x === p.x && v.y === p.y)!.id;
  return mesh.findEdgeBetween(find(a), find(b))!.id;
}

export function hasVertex(ctx: EditorContext, p: Vec2): boolean {
  return ctx.doc.getState().project.vertices.some((v) => v.x === p.x && v.y === p.y);
}

export function click(controller: EditorToolController, p: Vec2, modifiers: PointerModifiers = {}): void {
  controller.onPointerDown(p, modifiers);
  controller.onPointerUp(p, modifiers);
}
