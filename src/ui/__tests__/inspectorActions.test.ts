import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, generateMatrixMesh, meshToProjectData } from "../../core/index.ts";
import { EditorToolController, createEditorContext, getVisibleWidthPinch, withProjectSeams } from "../../editor/index.ts";
import { createInitialProject } from "../../editor/pipeline.ts";
import {
  canMakeSingleStrand,
  centerSymmetryOnMesh,
  closeSeamDoors,
  countCornerOverrides,
  findStrandIndex,
  fitRibbonWidthToMesh,
  hasSeams,
  makeSingleStrand,
  openSeamDoors,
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

describe("seam doors", () => {
  function allWalls(project = createInitialProject()) {
    return { ...project, edgeStates: project.edgeStates.map((e) => ({ ...e, state: "wall" as const })) };
  }

  test("seam controls apply only to a project with seams", () => {
    const project = createInitialProject();
    expect(hasSeams(project)).toBe(false);
    expect(hasSeams(withProjectSeams(project, [project.edgeStates[0]!.vertices]))).toBe(true);
  });

  test("opening enough doors leaves one strand and no warning; closing restores the walls", () => {
    const project = allWalls();
    const ctx = createEditorContext(withProjectSeams(project, project.edgeStates.map((e) => e.vertices)));
    openSeamDoors(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(1);
    expect(ctx.ui.getState().warningMessage).toBeNull();

    closeSeamDoors(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(12);
  });

  test("says how many strands remain when the seams cannot join them all, even if nothing flips", () => {
    const project = allWalls();
    const ctx = createEditorContext(withProjectSeams(project, [project.edgeStates[0]!.vertices]));
    openSeamDoors(ctx);
    expect(ctx.ui.getState().warningMessage).toContain("11 strands");

    ctx.ui.getState().clearWarning();
    openSeamDoors(ctx);
    expect(ctx.ui.getState().warningMessage).toContain("11 strands");
    closeSeamDoors(ctx);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("blames disconnected parts when every part is already one strand", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 5, width: 500, height: 100, margin: 0 });
    mesh.deleteFace(mesh.getFaces().find((f) => mesh.getFaceCentroid(f.id).x === 250)!.id);
    const project = allWalls(meshToProjectData(mesh));
    const ctx = createEditorContext(withProjectSeams(project, project.edgeStates.map((e) => e.vertices)));
    openSeamDoors(ctx);
    expect(ctx.ui.getState().warningMessage).toContain("2 disconnected parts");
  });
});

describe("Fit Width", () => {
  function matrixContext(cell: number) {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 4 * cell, height: 3 * cell, margin: 0 });
    const ctx = createEditorContext(createInitialProject());
    ctx.doc.getState().replaceProjectAndClearHistory(meshToProjectData(mesh, createInitialProject().ribbon));
    const width = () => ctx.doc.getState().project.ribbon.ribbonWidth;
    const steps = () => ctx.doc.temporal.getState().pastStates.length;
    const visiblePinch = () => getVisibleWidthPinch(ctx.transient.getState(), ctx.doc.getState().getDerived());
    return { ctx, width, steps, visiblePinch };
  }

  test("widens the ribbon as one undo step and marks the pinch until the knot changes", () => {
    const { ctx, width, steps, visiblePinch } = matrixContext(40);
    fitRibbonWidthToMesh(ctx);

    expect(width()).toBeGreaterThan(20);
    expect(width()).toBeLessThan(36);
    expect(steps()).toBe(1);
    expect(visiblePinch()).not.toBeNull();

    ctx.doc.getState().setProjectStyle({ inkColor: "#112233" });
    expect(visiblePinch()).not.toBeNull();
    ctx.doc.getState().undo();

    ctx.doc.getState().undo();
    expect(width()).toBe(10);
    expect(visiblePinch()).toBeNull();
  });

  test("Escape dismisses the mark and keeps the width", () => {
    const { ctx, width, visiblePinch } = matrixContext(40);
    fitRibbonWidthToMesh(ctx);
    const fitted = width();
    new EditorToolController(ctx).onKeyDown("Escape");
    expect(visiblePinch()).toBeNull();
    expect(width()).toBe(fitted);
  });

  test("fitting a ribbon that already fits adds no undo step", () => {
    const { ctx, steps, visiblePinch } = matrixContext(40);
    fitRibbonWidthToMesh(ctx);
    fitRibbonWidthToMesh(ctx);
    expect(steps()).toBe(1);
    expect(visiblePinch()).not.toBeNull();
  });

  test("a roomy mesh goes to the widest ribbon with no pinch", () => {
    const { ctx, width, visiblePinch } = matrixContext(400);
    fitRibbonWidthToMesh(ctx);
    expect(width()).toBe(36);
    expect(visiblePinch()).toBeNull();
  });

  test("a mesh too small for any ribbon keeps its width, with a warning and the pinch", () => {
    const { ctx, width, steps, visiblePinch } = matrixContext(0.5);
    fitRibbonWidthToMesh(ctx);
    expect(width()).toBe(10);
    expect(steps()).toBe(0);
    expect(ctx.ui.getState().warningMessage).toContain("narrowest");
    expect(visiblePinch()).not.toBeNull();
  });

  test("does nothing without strands", () => {
    const { ctx, steps } = matrixContext(40);
    ctx.doc.getState().replaceProjectAndClearHistory(meshToProjectData(new HalfEdgeMesh(), createInitialProject().ribbon));
    fitRibbonWidthToMesh(ctx);
    expect(steps()).toBe(0);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("sets a width on a knot with a cut edge", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 120 });
    mesh.setEdgeCut(mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!.id, true);
    const { ctx, width, steps, visiblePinch } = matrixContext(40);
    const ribbon = { ...createInitialProject().ribbon, strandStyle: "straight", cornerStyle: "sharp" } as const;
    ctx.doc.getState().replaceProjectAndClearHistory(meshToProjectData(mesh, ribbon));
    expect(ctx.doc.getState().getDerived().topology.openStrandCount).toBe(1);

    fitRibbonWidthToMesh(ctx);
    expect(width()).not.toBe(ribbon.ribbonWidth);
    expect(steps()).toBe(1);
    expect(visiblePinch()).not.toBeNull();
  });

  test("makeSingleStrand reduces closed loops into open strands without warning on single component", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const boundary = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    mesh.setEdgeCut(boundary[0]!.id, true);
    const ctx = createEditorContext(meshToProjectData(mesh));

    expect(canMakeSingleStrand(ctx.doc.getState().getDerived())).toBe(true);
    makeSingleStrand(ctx);
    expect(ctx.doc.getState().getDerived().topology).toMatchObject({ loopCount: 0, openStrandCount: 1 });
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(canMakeSingleStrand(ctx.doc.getState().getDerived())).toBe(false);
  });
});
