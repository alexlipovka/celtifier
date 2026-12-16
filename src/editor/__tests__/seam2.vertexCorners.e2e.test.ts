import { describe, expect, test } from "bun:test";
import { DEFAULT_RIBBON_PARAMS, meshToProjectData } from "../../core/index.ts";
import type { CornerJoin, HalfEdgeMesh, RibbonParams } from "../../core/index.ts";
import { assertValidBinaryStl } from "../../core/__tests__/e2eAssertions.ts";
import { shieldMesh } from "../../core/__tests__/referenceKnots.ts";
import {
  EditorToolController,
  applyGenerator,
  createEditorContext,
  createInitialProject,
  exportProjectFabricationSvg,
  exportProjectJson,
  exportProjectStl,
  exportProjectSvg,
  importProjectJson,
} from "../index.ts";
import type { EditorContext } from "../index.ts";
import { click, makeGridContext } from "../tools/__tests__/toolTestFixtures.ts";

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => v.x === x && v.y === y)!.id;
}

/** Curve segments beyond one per strand step: the split (sharp, pike, pinched) vertex corners. */
function splitCorners(ctx: EditorContext): number {
  const { geometry, topology } = ctx.doc.getState().getDerived();
  const segments = geometry.strands.reduce((acc, s) => acc + s.segments.length, 0);
  const steps = topology.strands.reduce((acc, s) => acc + s.steps.length, 0);
  return segments - steps;
}

function linejoins(svg: string): Set<string> {
  return new Set(svg.match(/stroke-linejoin="[a-z]+"/g) ?? []);
}

describe("Seam 2 E2E — Shield Knot built with the Corner and Vertex Corner tools", () => {
  test("symmetric arc and vertex corner strokes, undo/redo, auto-pruning, Catmull-Clark, exports and JSON round-trip", () => {
    const ctx = createEditorContext(
      meshToProjectData(shieldMesh(), { ...DEFAULT_RIBBON_PARAMS, vertexCornerStyle: "sharp" }),
    );
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();
    const doc = () => ctx.doc.getState();
    doc().setRibbonStroke({ cornerJoin: "miter" });
    ui.setSymmetry({ mode: "cn", order: 4, origin: { x: 150, y: 150 } });
    expect(splitCorners(ctx)).toBe(8);

    // One Arc click on the top arm's middle edge bows all four arms.
    ui.setActiveTool("breakline");
    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("arc");
    click(controller, { x: 150, y: 0 });
    expect(doc().project.cornerOverrides).toHaveLength(4);
    expect(doc().project.cornerOverrides.every((o) => o.cornerStyle === "arc")).toBe(true);

    // One Vertex Corner click bevels a corner and its three rotated images.
    ui.setActiveTool("shape");
    ui.setShapeMode("vertex");
    ui.setVertexCornerBrushStyle("bevel");
    click(controller, { x: 100, y: 0 });
    const mesh = doc().getDerived().mesh;
    const bevelled = [vertexAt(mesh, 100, 0), vertexAt(mesh, 300, 100), vertexAt(mesh, 200, 300), vertexAt(mesh, 0, 200)];
    expect(new Set(doc().project.vertexCornerOverrides!.map((o) => o.vertexId))).toEqual(new Set(bevelled));
    expect(splitCorners(ctx)).toBe(4);

    doc().undo();
    expect(doc().project.vertexCornerOverrides ?? []).toHaveLength(0);
    expect(splitCorners(ctx)).toBe(8);
    doc().redo();
    expect(doc().project.vertexCornerOverrides).toHaveLength(4);
    expect(splitCorners(ctx)).toBe(4);

    const svg = exportProjectSvg(ctx);
    expect(linejoins(svg)).toEqual(new Set(['stroke-linejoin="miter"']));
    const fabSvg = exportProjectFabricationSvg(ctx, { appearance: "filled" });
    doc().setRibbonStroke({ cornerJoin: "round" });
    expect(exportProjectFabricationSvg(ctx, { appearance: "filled" })).not.toBe(fabSvg);
    doc().undo();
    expect(exportProjectFabricationSvg(ctx, { appearance: "filled" })).toBe(fabSvg);
    const stl = exportProjectStl(ctx, { targetWidthMm: 90 });
    assertValidBinaryStl(stl, 90);

    const reopened = createEditorContext(createInitialProject());
    expect(importProjectJson(reopened, exportProjectJson(doc().project))).toEqual({ ok: true });
    expect(reopened.doc.getState().project).toEqual(doc().project);
    expect(exportProjectSvg(reopened)).toBe(svg);
    expect(exportProjectFabricationSvg(reopened, { appearance: "filled" })).toBe(fabSvg);
    expect(exportProjectStl(reopened, { targetWidthMm: 90 })).toEqual(stl);

    expect(doc().applyCatmullClarkSubdivision({ boundaryMode: "pinCorners" }).ok).toBe(true);
    expect(doc().project.vertexCornerOverrides).toHaveLength(4);
    expect(splitCorners(ctx)).toBe(4);
    assertValidBinaryStl(exportProjectStl(ctx, { targetWidthMm: 90 }), 90);
    doc().undo();
    expect(doc().project.faces).toHaveLength(5);

    // Filling the four notches leaves no wall->wall corner at the bevelled vertices.
    ui.setActiveTool("draw");
    ui.setDrawMode("quad");
    for (const p of [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) {
      click(controller, p);
    }
    expect(doc().project.faces).toHaveLength(9);
    expect(doc().project.vertexCornerOverrides ?? []).toHaveLength(0);
    expect(doc().project.cornerOverrides).toHaveLength(4);
    expect(splitCorners(ctx)).toBe(4);
    doc().undo();
    expect(doc().project.vertexCornerOverrides).toHaveLength(4);

    doc().resetAllShapeOverrides();
    expect(doc().project.cornerOverrides).toHaveLength(0);
    expect(doc().project.vertexCornerOverrides).toHaveLength(0);
    expect(splitCorners(ctx)).toBe(8);
    doc().undo();
    expect(doc().project.cornerOverrides).toHaveLength(4);
    expect(doc().project.vertexCornerOverrides).toHaveLength(4);
  });
});

describe("Seam 2 E2E — interior breakline corners", () => {
  test("a vertex override on an L-shaped breakline corner is pruned when a leg turns back to a crossing", () => {
    const { ctx, controller } = makeGridContext({ x: 0, y: 0 }, 3, 3);
    const ui = ctx.ui.getState();
    const doc = () => ctx.doc.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, { x: 150, y: 100 });
    click(controller, { x: 200, y: 150 });

    ui.setActiveTool("shape");
    ui.setShapeMode("vertex");
    ui.setVertexCornerBrushStyle("sharp");
    click(controller, { x: 200, y: 100 });
    const lCorner = vertexAt(doc().getDerived().mesh, 200, 100);
    expect(doc().project.vertexCornerOverrides).toEqual([{ vertexId: lCorner, cornerStyle: "sharp" }]);
    expect(splitCorners(ctx)).toBe(1);

    ui.setActiveTool("breakline");
    ui.setBreaklineMode("cross");
    click(controller, { x: 200, y: 150 });
    expect(doc().project.vertexCornerOverrides).toEqual([]);
    expect(doc().getDerived().mesh.getVertexCornerStyle(lCorner)).toBeUndefined();
    expect(splitCorners(ctx)).toBe(0);

    doc().undo();
    expect(doc().project.vertexCornerOverrides).toHaveLength(1);
    expect(splitCorners(ctx)).toBe(1);
  });
});

interface GridKnot {
  readonly name: string;
  readonly rows: number;
  readonly cols: number;
  readonly ribbon: Partial<RibbonParams>;
  readonly cornerJoin: CornerJoin;
  readonly splitCorners: number;
}

const GRID_KNOTS: readonly GridKnot[] = [
  { name: "Celtic Love Knot", rows: 2, cols: 3, ribbon: { cornerStyle: "sharp", vertexCornerStyle: "round" }, cornerJoin: "miter", splitCorners: 0 },
  { name: "Solomon's Cross", rows: 2, cols: 2, ribbon: { cornerStyle: "round", vertexCornerStyle: "round" }, cornerJoin: "round", splitCorners: 0 },
  { name: "Sailor's Celtic Knot", rows: 2, cols: 5, ribbon: { cornerStyle: "round", vertexCornerStyle: "sharp" }, cornerJoin: "round", splitCorners: 4 },
];

describe("Seam 2 E2E — grid reference knots from the generator and Studio controls", () => {
  for (const knot of GRID_KNOTS) {
    test(`${knot.name}: generator, global corner controls and exports`, () => {
      const ctx = createEditorContext(createInitialProject());
      applyGenerator(ctx, "matrix", { rows: knot.rows, cols: knot.cols, width: knot.cols * 100, height: knot.rows * 100 });
      ctx.doc.getState().setRibbonParams(knot.ribbon);
      ctx.doc.getState().setRibbonStroke({ cornerJoin: knot.cornerJoin });
      expect(splitCorners(ctx)).toBe(knot.splitCorners);
      expect(linejoins(exportProjectSvg(ctx))).toEqual(new Set([`stroke-linejoin="${knot.cornerJoin}"`]));
      assertValidBinaryStl(exportProjectStl(ctx, { targetWidthMm: 120 }), 120);

      // "inherit" follows the global corner style.
      ctx.doc.getState().setRibbonParams({ cornerStyle: "pike", vertexCornerStyle: "inherit" });
      expect(splitCorners(ctx)).toBe(4);
      ctx.doc.getState().undo();
      expect(splitCorners(ctx)).toBe(knot.splitCorners);
    });
  }
});
