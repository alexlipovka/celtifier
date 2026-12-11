import { describe, expect, test } from "bun:test";
import { generateMatrixMesh, meshToProjectData } from "../../core/index.ts";
import { createEditorContext } from "../../editor/index.ts";
import { createInitialProject } from "../../editor/pipeline.ts";
import {
  canMakeSingleStrand,
  centerSymmetryOnMesh,
  countCornerOverrides,
  findStrandIndex,
  makeSingleStrand,
  subdivideMesh,
} from "../inspectorActions.ts";

function offsetSquareProject() {
  const project = createInitialProject();
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100, margin: 0, origin: { x: 500, y: 0 } });
  return meshToProjectData(mesh, project.ribbon, undefined, project);
}

describe("inspector actions", () => {
  test("findStrandIndex maps a pinned strand id to its palette index", () => {
    const strands = [{ strandId: "strand-0" }, { strandId: "strand-1" }, { strandId: "strand-2" }];
    expect(findStrandIndex(strands, "strand-2")).toBe(2);
    expect(findStrandIndex(strands, "nope")).toBeNull();
    expect(findStrandIndex(strands, null)).toBeNull();
  });

  test("makeSingleStrand joins a multi-strand mesh into one strand as one undo step", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.doc.getState().setProject({
      ...ctx.doc.getState().project,
      edgeStates: ctx.doc.getState().project.edgeStates.map((e) => ({ ...e, state: "wall" as const })),
    });
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBeGreaterThan(1);

    makeSingleStrand(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(1);
    expect(ctx.ui.getState().warningMessage).toBeNull();
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBeGreaterThan(1);
  });

  test("Make Single Strand is unavailable once every component is a single strand", () => {
    const project = createInitialProject();
    const mesh = generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200, margin: 0 });
    for (const face of mesh.getFaces()) {
      const xs = mesh.getFaceVertices(face.id).map((v) => v.x);
      if (Math.min(...xs) === 200) {
        mesh.deleteFace(face.id);
      }
    }
    const islands = meshToProjectData(mesh, project.ribbon, undefined, project);
    const ctx = createEditorContext(createInitialProject());
    ctx.doc.getState().setProject({
      ...islands,
      edgeStates: islands.edgeStates.map((e) => ({ ...e, state: "wall" as const })),
    });
    expect(canMakeSingleStrand(ctx.doc.getState().getDerived())).toBe(true);

    makeSingleStrand(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(2);
    expect(canMakeSingleStrand(ctx.doc.getState().getDerived())).toBe(false);
    expect(canMakeSingleStrand(createEditorContext(createInitialProject()).doc.getState().getDerived())).toBe(false);
  });

  test("subdivideMesh shows the cap error as a warning and leaves the document alone", () => {
    const ctx = createEditorContext(createInitialProject());
    const before = ctx.doc.getState().project;
    subdivideMesh(ctx, "smooth", 10);
    expect(ctx.doc.getState().project).toBe(before);
    expect(ctx.ui.getState().warningMessage).toContain("above the cap of 10");

    subdivideMesh(ctx, "pinCorners");
    expect(ctx.doc.getState().project.faces.length).toBe(before.faces.length * 4);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("centerSymmetryOnMesh moves the symmetry origin to the centre of the knot bounds", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.doc.getState().setProject(offsetSquareProject());
    centerSymmetryOnMesh(ctx);
    const { origin } = ctx.ui.getState().symmetry;
    expect(origin.x).toBeCloseTo(550, 6);
    expect(origin.y).toBeCloseTo(50, 6);
  });

  test("countCornerOverrides counts edge and vertex corner overrides together", () => {
    const project = createInitialProject();
    expect(countCornerOverrides(project)).toBe(0);
    const [a, b, c] = project.vertices;
    const styled = {
      ...project,
      cornerOverrides: [{ vertices: [a!.id, b!.id] as const, cornerStyle: "sharp" as const }],
      vertexCornerOverrides: [
        { vertexId: a!.id, cornerStyle: "bevel" as const },
        { vertexId: c!.id, cornerStyle: "pike" as const },
      ],
    };
    expect(countCornerOverrides(styled)).toBe(3);
    expect(countCornerOverrides({ ...styled, vertexCornerOverrides: undefined })).toBe(1);
  });
});
