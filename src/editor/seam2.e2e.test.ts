import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  deserializeProject,
  dist,
  projectDataToMesh,
  solveKnot,
} from "../core/index.ts";
import type { ProjectData, Vec2 } from "../core/index.ts";
import {
  EditorToolController,
  PROJECT_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  applyGenerator,
  createAutosaveController,
  createEditorContext,
  exportProjectJson,
  exportProjectSvg,
  getStrandPalette,
  importProjectJson,
  loadWorkspace,
  resetWorkspace,
  worldToScreen,
} from "./index.ts";
import type { StorageAdapter } from "./index.ts";

class MemoryStorage implements StorageAdapter {
  private readonly map = new Map<string, string>();
  public setCalls = 0;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  raw(key: string): string | null {
    return this.map.get(key) ?? null;
  }
}

function emptyProject(): ProjectData {
  return {
    version: 2,
    vertices: [],
    faces: [],
    edgeStates: [],
    cornerOverrides: [],
    ribbon: { ...DEFAULT_RIBBON_PARAMS },
    ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
    style: DEFAULT_PROJECT_STYLE,
  };
}

function clickAtScreen(controller: EditorToolController, pt: Vec2): void {
  controller.onPointerMove(pt);
  controller.onPointerDown(pt);
  controller.onPointerUp(pt);
}

describe("Seam 2 E2E — Initial Workspace", () => {
  test("initial workspace is a centered 3x4 Matrix forming 1 continuous strand (loopCount === 1)", () => {
    const ctx = createEditorContext();
    const doc = ctx.doc.getState();
    const derived = doc.getDerived();

    expect(doc.project.generator).toEqual({
      kind: "matrix",
      options: { rows: 3, cols: 4, width: 400, height: 300 },
    });
    expect(doc.project.faces).toHaveLength(12);
    expect(doc.project.vertices).toHaveLength(20);
    expect(derived.topology.loopCount).toBe(1);
    expect(derived.topology.strands).toHaveLength(1);
    expect(derived.topology.crossings).toHaveLength(17);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of doc.project.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    expect(minX).toBe(-200);
    expect(maxX).toBe(200);
    expect(minY).toBe(-150);
    expect(maxY).toBe(150);
    expect(doc.canUndo()).toBe(false);
    expect(doc.canRedo()).toBe(false);
  });
});

describe("Seam 2 E2E — Draw Quad & Polygon", () => {
  test("vertex snap takes precedence over grid snap, grid snap applies outside vertex radius, Backspace undoes point, and Escape cancels", () => {
    const ctx = createEditorContext(emptyProject());
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();

    // Seed a single base quad at (0,0), (100,0), (100,100), (0,100) using grid snap
    ui.setActiveTool("draw");
    ui.setDrawMode("quad");
    ui.setVertexSnapEnabled(true);
    ui.setVertexSnapRadiusPx(12);
    ui.setGridSnapEnabled(true);
    ui.setGridSpacing(25);

    clickAtScreen(controller, { x: 2, y: -3 }); // snaps to (0, 0)
    clickAtScreen(controller, { x: 98, y: 4 }); // snaps to (100, 0)
    clickAtScreen(controller, { x: 103, y: 97 }); // snaps to (100, 100)
    clickAtScreen(controller, { x: -4, y: 102 }); // snaps to (0, 100)

    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(1);
    expect(ctx.doc.getState().canUndo()).toBe(true);

    // Draw an adjacent quad sharing edge (100,0)-(100,100), but move the existing vertex to (113, 13) first?
    // Better: set gridSpacing = 40 so (100, 0) is NOT on a grid multiple, proving vertex snap overrides grid snap!
    ui.setGridSpacing(40);

    // Move near (100, 0): within 12px screen radius (distance 5px), nearest grid would be (120, 0) or (80, 0)
    controller.onPointerMove({ x: 105, y: 0 });
    let draft = ctx.transient.getState().drawDraft;
    expect(draft.snapTargetVertexId).not.toBeNull();
    expect(draft.snappedToGrid).toBe(false);
    expect(draft.cursorPos).toEqual({ x: 100, y: 0 });
    clickAtScreen(controller, { x: 105, y: 0 });

    // Place 2nd point snapped to vertex (100, 100)
    clickAtScreen(controller, { x: 104, y: 98 });

    // Place 3rd point away from any vertex -> grid snap to (200, 80)
    controller.onPointerMove({ x: 195, y: 88 });
    draft = ctx.transient.getState().drawDraft;
    expect(draft.snapTargetVertexId).toBeNull();
    expect(draft.snappedToGrid).toBe(true);
    expect(draft.cursorPos).toEqual({ x: 200, y: 80 });
    clickAtScreen(controller, { x: 195, y: 88 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);

    // Backspace removes the last placed point
    controller.onKeyDown("Backspace");
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(2);
    expect(ctx.transient.getState().drawDraft.points[1]!.position).toEqual({ x: 100, y: 100 });

    // Escape cancels the draft without mutating the document
    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
    expect(ctx.doc.getState().project.faces).toHaveLength(1);

    // Now draw a 5-sided convex polygon in polygon mode and close by clicking near first point
    ui.setDrawMode("polygon");
    ui.setGridSnapEnabled(false);
    clickAtScreen(controller, { x: 100, y: 0 }); // snapped to existing (100,0)
    clickAtScreen(controller, { x: 180, y: -10 });
    clickAtScreen(controller, { x: 220, y: 50 });
    clickAtScreen(controller, { x: 180, y: 110 });
    clickAtScreen(controller, { x: 100, y: 100 }); // snapped to existing (100,100)
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(5);

    // Click within vertexSnapRadiusPx of first placed point (100, 0) to close polygon
    clickAtScreen(controller, { x: 103, y: 2 });
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);

    // Undo removes the pentagon in 1 step
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
  });

  test("invalid polygon (concave, bowtie, overlapping) blocks commit, preserves placed points, sets previewValid=false and warning", () => {
    const ctx = createEditorContext(emptyProject());
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();

    // Seed one existing quad (0,0)-(100,0)-(100,100)-(0,100)
    ui.setActiveTool("draw");
    ui.setDrawMode("quad");
    ui.setVertexSnapEnabled(false);
    ui.setGridSnapEnabled(false);
    clickAtScreen(controller, { x: 0, y: 0 });
    clickAtScreen(controller, { x: 100, y: 0 });
    clickAtScreen(controller, { x: 100, y: 100 });
    clickAtScreen(controller, { x: 0, y: 100 });
    expect(ctx.doc.getState().project.faces).toHaveLength(1);

    // 1. Concave quad attempt in quad mode: 4th click is rejected, 3 placed points preserved
    clickAtScreen(controller, { x: 200, y: 0 });
    clickAtScreen(controller, { x: 300, y: 0 });
    clickAtScreen(controller, { x: 300, y: 100 });
    // (280, 20) makes a concave dart inside the triangle (200,0)-(300,0)-(300,100)
    clickAtScreen(controller, { x: 280, y: 20 });

    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    let draft = ctx.transient.getState().drawDraft;
    expect(draft.points).toHaveLength(3);
    expect(draft.previewValid).toBe(false);
    expect(draft.previewError).toBeTruthy();
    expect(ctx.ui.getState().warningMessage).toBeTruthy();

    controller.onKeyDown("Escape");
    expect(ctx.ui.getState().warningMessage).toBeNull();

    // 2. Bowtie (self-intersecting) polygon attempt in polygon mode: Enter rejects & preserves all 4 points
    ui.setDrawMode("polygon");
    clickAtScreen(controller, { x: 200, y: 0 });
    clickAtScreen(controller, { x: 300, y: 100 });
    clickAtScreen(controller, { x: 300, y: 0 });
    clickAtScreen(controller, { x: 200, y: 100 });
    controller.onKeyDown("Enter");

    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    draft = ctx.transient.getState().drawDraft;
    expect(draft.points).toHaveLength(4);
    expect(draft.previewValid).toBe(false);
    expect(ctx.ui.getState().warningMessage).toBeTruthy();

    controller.onKeyDown("Escape");

    // 3. Overlapping existing face attempt in polygon mode
    clickAtScreen(controller, { x: 20, y: 20 });
    clickAtScreen(controller, { x: 80, y: 20 });
    clickAtScreen(controller, { x: 80, y: 80 });
    clickAtScreen(controller, { x: 20, y: 80 });
    controller.onKeyDown("Enter");

    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    draft = ctx.transient.getState().drawDraft;
    expect(draft.points).toHaveLength(4);
    expect(draft.previewValid).toBe(false);
    expect(ctx.ui.getState().warningMessage).toBeTruthy();
  });
});

describe("Seam 2 E2E — Drag Vertex", () => {
  test("world-unit grid snap, hold-last-valid + invalidGhostPos + warning on invalid move, and atomic 1-step undo", () => {
    const ctx = createEditorContext();
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();
    const transient = ctx.transient.getState();

    // Use a panned/zoomed camera to confirm grid snap operates in world units
    ctx.transient.getState().setCamera({ x: 100, y: 80, zoom: 2 });
    const camera = ctx.transient.getState().camera;
    ui.setActiveTool("select");
    ui.setGridSnapEnabled(true);
    ui.setGridSpacing(25);

    const topLeft = ctx.doc.getState().project.vertices.find((v) => v.x === -200 && v.y === -150)!;
    expect(topLeft).toBeDefined();

    // Pointer down on (-200, -150)
    const startScreen = worldToScreen(topLeft, camera);
    controller.onPointerMove(startScreen);
    expect(ctx.transient.getState().hoveredVertexId).toBe(topLeft.id);
    controller.onPointerDown(startScreen);
    expect(ctx.transient.getState().vertexDrag).not.toBeNull();

    // Move to (-218, -172) -> snaps in world units to (-225, -175)
    controller.onPointerMove(worldToScreen({ x: -218, y: -172 }, camera));
    let drag = ctx.transient.getState().vertexDrag!;
    expect(drag.lastValidPos).toEqual({ x: -225, y: -175 });
    expect(drag.invalidGhostPos).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();

    let movedVertex = ctx.doc.getState().project.vertices.find((v) => v.id === topLeft.id)!;
    expect(movedVertex).toEqual({ id: topLeft.id, x: -225, y: -175 });

    // Move to invalid position (-50, -25) crossing adjacent edges -> holds (-225, -175) & sets ghost + warning
    controller.onPointerMove(worldToScreen({ x: -50, y: -25 }, camera));
    drag = ctx.transient.getState().vertexDrag!;
    expect(drag.lastValidPos).toEqual({ x: -225, y: -175 });
    expect(drag.invalidGhostPos).toEqual({ x: -50, y: -25 });
    expect(ctx.ui.getState().warningMessage).toBeTruthy();

    // Project vertex remains at lastValidPos and mesh stays valid
    movedVertex = ctx.doc.getState().project.vertices.find((v) => v.id === topLeft.id)!;
    expect(movedVertex).toEqual({ id: topLeft.id, x: -225, y: -175 });
    expect(() => projectDataToMesh(ctx.doc.getState().project)).not.toThrow();

    // Move to another valid position (-244, -192) -> snaps to (-250, -200), clears invalidGhostPos & warning
    controller.onPointerMove(worldToScreen({ x: -244, y: -192 }, camera));
    drag = ctx.transient.getState().vertexDrag!;
    expect(drag.lastValidPos).toEqual({ x: -250, y: -200 });
    expect(drag.invalidGhostPos).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();

    // Release commits entire drag as exactly 1 undo step
    controller.onPointerUp(worldToScreen({ x: -244, y: -192 }, camera));
    expect(ctx.transient.getState().vertexDrag).toBeNull();
    expect(ctx.doc.getState().inTransaction).toBe(false);
    movedVertex = ctx.doc.getState().project.vertices.find((v) => v.id === topLeft.id)!;
    expect(movedVertex).toEqual({ id: topLeft.id, x: -250, y: -200 });

    ctx.doc.getState().undo();
    const restoredVertex = ctx.doc.getState().project.vertices.find((v) => v.id === topLeft.id)!;
    expect(restoredVertex).toEqual({ id: topLeft.id, x: -200, y: -150 });
    expect(ctx.doc.getState().canUndo()).toBe(false);

    ctx.doc.getState().redo();
    const redoneVertex = ctx.doc.getState().project.vertices.find((v) => v.id === topLeft.id)!;
    expect(redoneVertex).toEqual({ id: topLeft.id, x: -250, y: -200 });
  });
});

describe("Seam 2 E2E — Breakline Click & Drag-Brush", () => {
  test("Toggle latches cross<->wall from first interior edge, supports Wall/Cross/Straight, ignores boundary edges, and undoes in 1 step", () => {
    const ctx = createEditorContext();
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();

    ui.setActiveTool("breakline");
    const derived = ctx.doc.getState().getDerived();
    const interiorEdges = derived.mesh.getEdges().filter((e) => !derived.mesh.isBoundaryEdge(e.id));
    const boundaryEdges = derived.mesh.getEdges().filter((e) => derived.mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBeGreaterThanOrEqual(4);
    expect(boundaryEdges.length).toBeGreaterThan(0);

    const e0Mid = derived.mesh.getEdgeMidpoint(interiorEdges[0]!.id);
    const e1Mid = derived.mesh.getEdgeMidpoint(interiorEdges[1]!.id);
    const e2Mid = derived.mesh.getEdgeMidpoint(interiorEdges[2]!.id);
    const b0Mid = derived.mesh.getEdgeMidpoint(boundaryEdges[0]!.id);

    // 1. Boundary edge immunity: clicking & brushing boundary edges leaves edgeStates unchanged & 0 undo steps
    const initialEdgeStates = ctx.doc.getState().project.edgeStates;
    ui.setBreaklineMode("wall");
    controller.onPointerDown(b0Mid);
    controller.onPointerMove(derived.mesh.getEdgeMidpoint(boundaryEdges[1]!.id));
    controller.onPointerUp(derived.mesh.getEdgeMidpoint(boundaryEdges[1]!.id));
    expect(ctx.doc.getState().project.edgeStates).toEqual(initialEdgeStates);
    expect(
      boundaryEdges.every((be) => ctx.doc.getState().getDerived().mesh.getEffectiveEdgeState(be.id) === "wall"),
    ).toBe(true);
    expect(ctx.doc.getState().canUndo()).toBe(false);

    // 2. Click e0 in Wall mode -> e0 becomes wall
    clickAtScreen(controller, e0Mid);
    expect(ctx.doc.getState().getDerived().mesh.getEdge(interiorEdges[0]!.id)?.state).toBe("wall");

    // 3. Brush in Toggle starting on e1 ("cross" -> latches "wall") across e0 (already "wall") and e2 ("cross")
    // Latching guarantees e0 remains "wall" instead of flipping back to "cross"
    ui.setBreaklineMode("toggle");
    controller.onPointerDown(e1Mid);
    expect(ctx.transient.getState().brushStroke?.latchedEdgeState).toBe("wall");
    controller.onPointerMove(e0Mid);
    controller.onPointerMove(e2Mid);
    controller.onPointerUp(e2Mid);

    let meshAfterStroke = ctx.doc.getState().getDerived().mesh;
    expect(meshAfterStroke.getEdge(interiorEdges[0]!.id)?.state).toBe("wall");
    expect(meshAfterStroke.getEdge(interiorEdges[1]!.id)?.state).toBe("wall");
    expect(meshAfterStroke.getEdge(interiorEdges[2]!.id)?.state).toBe("wall");

    // Single undo reverts both e1 and e2 from that stroke, while keeping e0 = wall from step 2
    ctx.doc.getState().undo();
    meshAfterStroke = ctx.doc.getState().getDerived().mesh;
    expect(meshAfterStroke.getEdge(interiorEdges[0]!.id)?.state).toBe("wall");
    expect(meshAfterStroke.getEdge(interiorEdges[1]!.id)?.state).toBe("cross");
    expect(meshAfterStroke.getEdge(interiorEdges[2]!.id)?.state).toBe("cross");

    // 4. Starting Toggle on e0 ("wall") latches "cross" across e0 and e1
    controller.onPointerDown(e0Mid);
    expect(ctx.transient.getState().brushStroke?.latchedEdgeState).toBe("cross");
    controller.onPointerMove(e1Mid);
    controller.onPointerUp(e1Mid);
    meshAfterStroke = ctx.doc.getState().getDerived().mesh;
    expect(meshAfterStroke.getEdge(interiorEdges[0]!.id)?.state).toBe("cross");
    expect(meshAfterStroke.getEdge(interiorEdges[1]!.id)?.state).toBe("cross");

    // 5. Straight mode sets interior edge to "straight" without creating a crossing at that edge
    ui.setBreaklineMode("straight");
    clickAtScreen(controller, e0Mid);
    const derivedStraight = ctx.doc.getState().getDerived();
    expect(derivedStraight.mesh.getEdge(interiorEdges[0]!.id)?.state).toBe("straight");
    expect(derivedStraight.topology.crossings.some((c) => c.edgeId === interiorEdges[0]!.id)).toBe(
      false,
    );

    // 6. Cross mode restores interior edge to "cross"
    ui.setBreaklineMode("cross");
    clickAtScreen(controller, e0Mid);
    expect(ctx.doc.getState().getDerived().mesh.getEdge(interiorEdges[0]!.id)?.state).toBe("cross");
  });
});

describe("Seam 2 E2E — Delete Face Click & Drag-Brush", () => {
  test("deletes single and brushed faces in 1 undo step and safely deletes all faces down to an empty mesh", () => {
    const ctx = createEditorContext();
    const controller = new EditorToolController(ctx);
    ctx.ui.getState().setActiveTool("deleteFace");

    const faceCenters = ctx.doc
      .getState()
      .getDerived()
      .mesh.getFaces()
      .map((face) => {
        const verts = ctx.doc.getState().getDerived().mesh.getFaceVertices(face.id);
        const cx = verts.reduce((sum, v) => sum + v.x, 0) / verts.length;
        const cy = verts.reduce((sum, v) => sum + v.y, 0) / verts.length;
        return { x: cx, y: cy };
      });
    expect(faceCenters).toHaveLength(12);

    // Single click deletes 1 face and undoes cleanly
    clickAtScreen(controller, faceCenters[0]!);
    expect(ctx.doc.getState().project.faces).toHaveLength(11);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(12);

    // Brush-delete first 3 faces in a single stroke
    controller.onPointerDown(faceCenters[0]!);
    controller.onPointerMove(faceCenters[1]!);
    controller.onPointerMove(faceCenters[2]!);
    controller.onPointerUp(faceCenters[2]!);

    expect(ctx.doc.getState().project.faces).toHaveLength(9);
    expect(ctx.doc.getState().canUndo()).toBe(true);

    // 1 undo restores all 3 faces
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(12);

    // Now brush-delete ALL 12 faces in one continuous stroke down to an empty mesh
    controller.onPointerDown(faceCenters[0]!);
    for (let i = 1; i < faceCenters.length; i++) {
      controller.onPointerMove(faceCenters[i]!);
    }
    controller.onPointerUp(faceCenters[faceCenters.length - 1]!);

    const emptyDerived = ctx.doc.getState().getDerived();
    expect(ctx.doc.getState().project.faces).toHaveLength(0);
    expect(emptyDerived.topology.loopCount).toBe(0);
    expect(emptyDerived.topology.strands).toHaveLength(0);
    expect(emptyDerived.geometry.strands).toHaveLength(0);
    expect(emptyDerived.bounds).toBeNull();

    // 1 undo brings back all 12 faces & 1 continuous strand
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(12);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(1);
  });
});

describe("Seam 2 E2E — Undo/Redo Isolation & Ribbon Transaction", () => {
  test("UI, camera, theme, color, snap, overlay, and pin changes never enter undo history; ribbon transaction commits in 1 undo step", () => {
    const ctx = createEditorContext();
    const doc = ctx.doc.getState();
    const ui = ctx.ui.getState();
    const transient = ctx.transient.getState();

    const initialDerived = doc.getDerived();

    // Mutate every non-document concern
    transient.setCamera({ x: 140, y: -90, zoom: 1.75 });
    transient.setHover({ hoveredStrandId: "s0" });
    ui.setActiveTool("breakline");
    ui.setDrawMode("polygon");
    ui.setBreaklineMode("wall");
    ui.setActiveTool("select");
    ui.setPinnedStrandId("s0");
    ui.setThemePreference("dark");
    ui.setSystemDark(true);
    ui.setCustomInkColor("#ffaa00");
    ui.setCustomBackgroundColor("#111827");
    ui.setColorByStrand(true);
    ui.setVertexSnapEnabled(false);
    ui.setVertexSnapRadiusPx(20);
    ui.setGridSnapEnabled(true);
    ui.setGridSpacing(50);
    ui.setShowMeshOverlay(false);
    ui.setShowGrid(false);
    ui.setInspectorOpen(false);

    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().canRedo()).toBe(false);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(0);
    expect(ctx.doc.getState().getDerived()).toBe(initialDerived);

    // Cancelled ribbon transaction reverts without adding undo history
    const originalRibbon = { ...ctx.doc.getState().project.ribbon };
    doc.beginTransaction();
    doc.updateRibbonParamsLive({ ribbonWidth: 22 });
    doc.updateRibbonParamsLive({ crossingGap: 9 });
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(22);
    doc.cancelTransaction();
    expect(ctx.doc.getState().project.ribbon).toEqual(originalRibbon);
    expect(ctx.doc.getState().canUndo()).toBe(false);

    // Committed ribbon slider transaction coalesces multiple live updates into 1 undo step
    doc.beginTransaction();
    doc.updateRibbonParamsLive({ ribbonWidth: 16 });
    doc.updateRibbonParamsLive({ crossingGap: 7 });
    doc.updateRibbonParamsLive({ tension: 0.52, cornerStyle: "sharp" });
    expect(ctx.doc.getState().inTransaction).toBe(true);
    doc.commitTransaction();

    expect(ctx.doc.getState().inTransaction).toBe(false);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(ctx.doc.getState().project.ribbon.crossingGap).toBe(7);
    expect(ctx.doc.getState().project.ribbon.cornerStyle).toBe("sharp");
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.ribbon).toEqual(originalRibbon);
    expect(ctx.doc.getState().canUndo()).toBe(false);

    ctx.doc.getState().redo();
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(ctx.doc.getState().project.ribbon.cornerStyle).toBe("sharp");
  });
});

describe("Seam 2 E2E — Strand Hover, Pinning, and Tool Hover Isolation", () => {
  test("select hovers and pins strands, clears pin on background click or Escape, and disables strand hover in Draw/Breakline/DeleteFace", () => {
    const ctx = createEditorContext();
    const controller = new EditorToolController(ctx);
    const derived = ctx.doc.getState().getDerived();

    // Find a point on strand polyline that is > 20px away from every mesh vertex
    const polyline = derived.strandPolylines[0]!;
    const strandPoint = polyline.points.find((pt) =>
      derived.mesh.getVertices().every((v) => dist(pt, v) > 20),
    )!;
    expect(strandPoint).toBeDefined();

    // Hover strand in select mode
    ctx.ui.getState().setActiveTool("select");
    controller.onPointerMove(strandPoint);
    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
    expect(ctx.transient.getState().hoveredStrandId).toBe(polyline.strandId);

    // Click to pin strand
    controller.onPointerDown(strandPoint);
    controller.onPointerUp(strandPoint);
    expect(ctx.ui.getState().pinnedStrandId).toBe(polyline.strandId);

    // Click empty background to unpin
    clickAtScreen(controller, { x: 800, y: 800 });
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();

    // Pin again, then clear with Escape
    clickAtScreen(controller, strandPoint);
    expect(ctx.ui.getState().pinnedStrandId).toBe(polyline.strandId);
    controller.onKeyDown("Escape");
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();

    // Strand hover is cleared and disabled in draw, breakline, and deleteFace tools
    for (const tool of ["draw", "breakline", "deleteFace"] as const) {
      ctx.ui.getState().setActiveTool("select");
      controller.onPointerMove(strandPoint);
      expect(ctx.transient.getState().hoveredStrandId).toBe(polyline.strandId);

      ctx.ui.getState().setActiveTool(tool);
      controller.onPointerMove(strandPoint);
      expect(ctx.transient.getState().hoveredStrandId).toBeNull();
    }
  });
});

describe("Seam 2 E2E — Generator Replacement & Validation", () => {
  test("replaces mesh across matrix, polarRing, perspective, hexagonal preserving RibbonParams in 1 undo step each, and safely rejects invalid options", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 18, crossingGap: 8, cornerStyle: "pike" });
    const customRibbon = { ...ctx.doc.getState().project.ribbon };

    ctx.ui.getState().setPinnedStrandId("s0");
    expect(applyGenerator(ctx, "polarRing", { rings: 2, sectors: 5, innerRadius: 40, outerRadius: 180 })).toEqual({
      ok: true,
    });
    expect(ctx.doc.getState().project.generator?.kind).toBe("polarRing");
    expect(ctx.doc.getState().project.ribbon).toEqual(customRibbon);
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBeGreaterThanOrEqual(1);

    expect(
      applyGenerator(ctx, "perspective", { rows: 3, cols: 3, width: 360, height: 280, topScale: 0.45 }),
    ).toEqual({ ok: true });
    expect(ctx.doc.getState().project.generator?.kind).toBe("perspective");
    expect(ctx.doc.getState().project.ribbon).toEqual(customRibbon);

    expect(applyGenerator(ctx, "hexagonal", { rows: 2, cols: 3, radius: 45 })).toEqual({ ok: true });
    expect(ctx.doc.getState().project.generator?.kind).toBe("hexagonal");
    expect(ctx.doc.getState().project.ribbon).toEqual(customRibbon);

    expect(applyGenerator(ctx, "matrix", { rows: 2, cols: 5, width: 420, height: 200 })).toEqual({
      ok: true,
    });
    expect(ctx.doc.getState().project.generator?.kind).toBe("matrix");
    expect(ctx.doc.getState().project.ribbon).toEqual(customRibbon);

    // Invalid generator dimensions are rejected without corrupting document or history
    const beforeInvalidProject = ctx.doc.getState().project;
    const beforePastCount = ctx.doc.temporal.getState().pastStates.length;

    const invalidCases = [
      applyGenerator(ctx, "matrix", { rows: 0, cols: 3 }),
      applyGenerator(ctx, "polarRing", { rings: 2, sectors: 2 }),
      applyGenerator(ctx, "perspective", { rows: 2, cols: 2, topScale: 1.5 }),
      applyGenerator(ctx, "hexagonal", { rows: 2, cols: 2, radius: -10 }),
    ];
    for (const res of invalidCases) {
      expect(res.ok).toBe(false);
    }
    expect(ctx.ui.getState().warningMessage).toBeTruthy();
    expect(ctx.doc.getState().project).toBe(beforeInvalidProject);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(beforePastCount);

    // Undo each generator replacement in 1 step each
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("hexagonal");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("perspective");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("polarRing");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("matrix");
  });
});

describe("Seam 2 E2E — JSON Round-Trip & Error Guard", () => {
  test("exports clean JSON without UI preferences, round-trips project state, and rejects invalid JSON without losing document or history", () => {
    const ctx = createEditorContext();
    const controller = new EditorToolController(ctx);
    const ui = ctx.ui.getState();

    // Customize UI preferences (must never leak into exported project JSON)
    ui.setThemePreference("dark");
    ui.setCustomInkColor("#abcdef");
    ui.setCustomBackgroundColor("#101010");
    ui.setColorByStrand(true);
    ui.setVertexSnapEnabled(false);
    ui.setGridSnapEnabled(true);
    ui.setShowMeshOverlay(false);
    ui.setShowGrid(false);
    ui.setInspectorOpen(false);

    // Mutate document: breakline edit + ribbon edit
    const interiorEdge = ctx.doc
      .getState()
      .getDerived()
      .mesh.getEdges()
      .find((e) => !ctx.doc.getState().getDerived().mesh.isBoundaryEdge(e.id))!;
    const mid = ctx.doc.getState().getDerived().mesh.getEdgeMidpoint(interiorEdge.id);
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    clickAtScreen(controller, mid);
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 17, crossingGap: 6, cornerStyle: "sharp" });

    const exported = exportProjectJson(ctx.doc.getState().project);
    const parsed = JSON.parse(exported) as Record<string, unknown>;
    for (const uiKey of [
      "themePreference",
      "customInkColor",
      "customBackgroundColor",
      "colorByStrand",
      "vertexSnapEnabled",
      "vertexSnapRadiusPx",
      "gridSnapEnabled",
      "gridSpacing",
      "showMeshOverlay",
      "showGrid",
      "inspectorOpen",
    ]) {
      expect(parsed).not.toHaveProperty(uiKey);
    }

    // Reject invalid JSON while preserving document and undo history
    const savedProject = ctx.doc.getState().project;
    const savedPastLen = ctx.doc.temporal.getState().pastStates.length;
    expect(savedPastLen).toBe(2);

    const badSyntax = importProjectJson(ctx, "{invalid");
    expect(badSyntax.ok).toBe(false);
    expect(ctx.ui.getState().warningMessage).toBeTruthy();
    expect(ctx.doc.getState().project).toBe(savedProject);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(savedPastLen);

    const badVersion = importProjectJson(ctx, JSON.stringify({ version: 99 }));
    expect(badVersion.ok).toBe(false);
    expect(ctx.doc.getState().project).toBe(savedProject);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(savedPastLen);

    // Import valid JSON clears history, pin, and warnings while restoring exact project
    ctx.ui.getState().setPinnedStrandId("s0");
    const importRes = importProjectJson(ctx, exported);
    expect(importRes).toEqual({ ok: true });
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().project).toEqual(deserializeProject(exported));
  });
});

describe("Seam 2 E2E — SVG Export Wiring", () => {
  test("applies theme/custom colors, colorByStrand palette, padding, and transparentBackground without <rect> or <mask>", () => {
    const ctx = createEditorContext();
    applyGenerator(ctx, "matrix", { rows: 2, cols: 2, width: 200, height: 200 });
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(2);

    // 1. Dark theme defaults + padding
    const ui = ctx.ui.getState();
    ui.setThemePreference("dark");
    const svgPad0 = exportProjectSvg(ctx, { padding: 0 });
    const svgPad40 = exportProjectSvg(ctx, { padding: 40 });

    expect(svgPad0).toContain('<rect ');
    expect(svgPad0).toContain('fill="#0f172a"');
    expect(svgPad0).toContain('stroke="#e2e8f0"');

    const widthMatch0 = /width="([^"]+)"/.exec(svgPad0);
    const widthMatch40 = /width="([^"]+)"/.exec(svgPad40);
    expect(widthMatch0).not.toBeNull();
    expect(widthMatch40).not.toBeNull();
    expect(Number(widthMatch40![1]) - Number(widthMatch0![1])).toBeCloseTo(80, 6);

    // 2. Custom colors + colorByStrand palette
    ui.setCustomBackgroundColor("#112233");
    ui.setCustomInkColor("#445566");
    ui.setColorByStrand(true);
    const palette = getStrandPalette("dark");
    const svgColored = exportProjectSvg(ctx);
    expect(svgColored).toContain('fill="#112233"');
    expect(svgColored).toContain(`stroke="${palette[0]}"`);
    expect(svgColored).toContain(`stroke="${palette[1]}"`);

    // 3. Transparent background omits <rect>, keeps white #ffffff halos, two-pass bridges, and zero <mask>
    const svgTransparent = exportProjectSvg(ctx, { transparentBackground: true });
    expect(svgTransparent).not.toContain("<rect");
    expect(svgTransparent).not.toContain("<mask");
    expect(svgTransparent).toContain('class="bridge-halo"');
    expect(svgTransparent).toContain('stroke="#ffffff"');
    expect(svgTransparent).toContain('class="bridge-stroke"');
    expect(svgTransparent.indexOf('class="bridge-halo"')).toBeLessThan(
      svgTransparent.indexOf('class="bridge-stroke"'),
    );
  });
});

describe("Seam 2 E2E — Autosave, Storage Isolation, Corrupt Fallback, and Reset", () => {
  test("debounces and flushes project saves, persists UI prefs separately, recovers from corrupt storage, and resets workspace", () => {
    const storage = new MemoryStorage();
    const ctx = createEditorContext();
    const autosave = createAutosaveController(ctx, storage, { debounceMs: 80 });

    // Transient state mutations write to neither storage key
    ctx.transient.getState().setCamera({ x: 30, y: 40, zoom: 1.5 });
    ctx.transient.getState().setHover({ hoveredStrandId: "s0" });
    expect(storage.setCalls).toBe(0);

    // UI preference changes persist immediately to UI_PREFS_STORAGE_KEY only
    ctx.ui.getState().setThemePreference("dark");
    ctx.ui.getState().setGridSnapEnabled(true);
    expect(storage.has(UI_PREFS_STORAGE_KEY)).toBe(true);
    expect(storage.has(PROJECT_STORAGE_KEY)).toBe(false);

    // Document edits are debounced; flush() persists immediately
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 20 });
    expect(storage.has(PROJECT_STORAGE_KEY)).toBe(false);
    autosave.flush();
    expect(storage.has(PROJECT_STORAGE_KEY)).toBe(true);
    const storedProject = deserializeProject(storage.raw(PROJECT_STORAGE_KEY)!);
    expect(storedProject.ribbon.ribbonWidth).toBe(20);
    autosave.dispose();

    // Corrupt project JSON falls back to 3x4 Matrix + recoverable warning while keeping valid UI prefs
    const corruptStorage = new MemoryStorage();
    corruptStorage.setItem(PROJECT_STORAGE_KEY, "{not valid json");
    corruptStorage.setItem(
      UI_PREFS_STORAGE_KEY,
      JSON.stringify({ themePreference: "dark", gridSpacing: 40 }),
    );
    const loaded = loadWorkspace(corruptStorage);
    expect(loaded.warning).toBeTruthy();
    expect(loaded.project.faces).toHaveLength(12);
    expect(solveKnot(projectDataToMesh(loaded.project)).loopCount).toBe(1);
    expect(loaded.uiPrefs.themePreference).toBe("dark");
    expect(loaded.uiPrefs.gridSpacing).toBe(40);

    // resetWorkspace resets doc, clears history/transient/pin/warning, and updates project storage without wiping UI prefs
    ctx.ui.getState().setPinnedStrandId("s0");
    ctx.ui.getState().setWarningMessage("Some warning");
    ctx.transient.getState().setHover({ hoveredVertexId: "v0" });
    resetWorkspace(ctx, storage);

    expect(ctx.doc.getState().project.ribbon).toEqual(DEFAULT_RIBBON_PARAMS);
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(deserializeProject(storage.raw(PROJECT_STORAGE_KEY)!).ribbon).toEqual(DEFAULT_RIBBON_PARAMS);
    expect(JSON.parse(storage.raw(UI_PREFS_STORAGE_KEY)!)).toMatchObject({
      themePreference: "dark",
      gridSnapEnabled: true,
    });
  });
});

describe("Seam 2 E2E — Dirty-Stage Cache Invariants", () => {
  test("tracks meshVersion, topologyVersion, and geometryVersion across ref, ribbon, vertex drag + midpoint refresh, edgeState, and face changes", () => {
    const ctx = createEditorContext();
    const doc = ctx.doc.getState();

    // 1. Initial evaluation -> (1, 1, 1)
    const s1 = doc.getDerived();
    expect(s1.meshVersion).toBe(1);
    expect(s1.topologyVersion).toBe(1);
    expect(s1.geometryVersion).toBe(1);

    // 2. Exact same project ref -> exact same DerivedKnotState reference
    expect(ctx.doc.getState().getDerived()).toBe(s1);

    // 3. Ribbon param edit -> only geometryVersion increments (1, 1, 2)
    doc.setRibbonParams({ ribbonWidth: 19 });
    const s2 = ctx.doc.getState().getDerived();
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(1);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topology).toBe(s1.topology);

    // 4. Live vertex coordinate update -> meshVersion & topologyVersion unchanged (1, 1, 3), crossing midpoints refreshed
    const interiorEdge = s2.mesh.getEdges().find((e) => !s2.mesh.isBoundaryEdge(e.id))!;
    const [eV0, eV1] = s2.mesh.getEdgeEndpoints(interiorEdge.id);
    const oldCrossing = s2.topology.crossings.find((c) => c.edgeId === interiorEdge.id)!;
    const oldMidpoint = { ...oldCrossing.midpoint };

    doc.beginTransaction();
    doc.updateProjectLive({
      ...ctx.doc.getState().project,
      vertices: ctx.doc.getState().project.vertices.map((v) =>
        v.id === eV0.id ? { id: v.id, x: v.x + 12, y: v.y - 8 } : v,
      ),
    });
    const s3 = ctx.doc.getState().getDerived();
    expect(s3.meshVersion).toBe(1);
    expect(s3.topologyVersion).toBe(1);
    expect(s3.geometryVersion).toBe(3);
    expect(s3.mesh).toBe(s2.mesh);
    const newCrossing = s3.topology.crossings.find((c) => c.edgeId === interiorEdge.id)!;
    expect(newCrossing.midpoint).toEqual({
      x: (eV0.x + eV1.x) / 2,
      y: (eV0.y + eV1.y) / 2,
    });
    expect(newCrossing.midpoint).not.toEqual(oldMidpoint);
    doc.commitTransaction();

    // 5. Interior edgeState edit -> topologyVersion & geometryVersion increment, meshVersion unchanged (1, 2, 4)
    const projBeforeEdge = ctx.doc.getState().project;
    doc.setProject({
      ...projBeforeEdge,
      edgeStates: projBeforeEdge.edgeStates.map((es) =>
        (es.vertices[0] === eV0.id && es.vertices[1] === eV1.id) ||
        (es.vertices[0] === eV1.id && es.vertices[1] === eV0.id)
          ? { vertices: es.vertices, state: "wall" }
          : es,
      ),
    });
    const s4 = ctx.doc.getState().getDerived();
    expect(s4.meshVersion).toBe(1);
    expect(s4.topologyVersion).toBe(2);
    expect(s4.geometryVersion).toBe(4);
    expect(s4.mesh).toBe(s3.mesh);

    // 6. Face delete -> meshVersion, topologyVersion, geometryVersion all increment (2, 3, 5)
    const controller = new EditorToolController(ctx);
    ctx.ui.getState().setActiveTool("deleteFace");
    const firstFace = s4.mesh.getFaces()[0]!;
    const fVerts = s4.mesh.getFaceVertices(firstFace.id);
    const fCenter = {
      x: fVerts.reduce((sum, v) => sum + v.x, 0) / fVerts.length,
      y: fVerts.reduce((sum, v) => sum + v.y, 0) / fVerts.length,
    };
    clickAtScreen(controller, fCenter);
    const s5 = ctx.doc.getState().getDerived();
    expect(s5.meshVersion).toBe(2);
    expect(s5.topologyVersion).toBe(3);
    expect(s5.geometryVersion).toBe(5);

    // 7. Face add (undoing delete or drawing a new face) -> all three increment (3, 4, 6)
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("quad");
    ctx.ui.getState().setVertexSnapEnabled(false);
    ctx.ui.getState().setGridSnapEnabled(false);
    clickAtScreen(controller, { x: 400, y: 0 });
    clickAtScreen(controller, { x: 500, y: 0 });
    clickAtScreen(controller, { x: 500, y: 100 });
    clickAtScreen(controller, { x: 400, y: 100 });
    const s6 = ctx.doc.getState().getDerived();
    expect(s6.meshVersion).toBe(3);
    expect(s6.topologyVersion).toBe(4);
    expect(s6.geometryVersion).toBe(6);
  });
});
