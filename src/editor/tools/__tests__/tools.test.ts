import { describe, expect, test } from "bun:test";
import {
  HalfEdgeMesh,
  DEFAULT_RIBBON_PARAMS,
  deserializeProject,
  generateMatrixMesh,
  meshToProjectData,
  serializeProject,
} from "../../../core/index.ts";
import { createEditorContext, getAppliedImageOptions, getImagePlacement } from "../../index.ts";
import {
  DEFAULT_GENERATOR_OPTIONS,
  EditorToolController,
  DEFAULT_IMAGE_GENERATOR_OPTIONS,
  applyGenerator,
  applyImageGenerator,
  switchImageStyle,
  resolveSnap,
  screenToWorld,
  validateCandidateFace,
  worldToScreen,
} from "../index.ts";
import type { PrimeKnotId } from "../../../core/index.ts";
import type { GeneratorKind } from "../index.ts";
import type { ReferenceImage } from "../../index.ts";

describe("coords", () => {
  test("screenToWorld and worldToScreen convert accurately with pan and zoom and round-trip", () => {
    const camera = { x: 150, y: -80, zoom: 2 };
    const world = { x: 25, y: 40 };

    const screen = worldToScreen(world, camera);
    expect(screen).toEqual({ x: 200, y: 0 });

    const back = screenToWorld(screen, camera);
    expect(back).toEqual(world);
  });
});

describe("snap", () => {
  test("screen-px vertex snap respects zoom and takes precedence over world-unit grid snap", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 13, y: 13 }, 0, "v0");
    mesh.addVertex({ x: 100, y: 100 }, 0, "v1");

    const ui = {
      vertexSnapEnabled: true,
      vertexSnapRadiusPx: 12,
      gridSnapEnabled: true,
      gridSpacing: 25,
    };

    // At zoom = 2, world distance 5 is 10 screen px (<= 12px) -> snaps to v0 even though grid snap is on
    const resZoomedIn = resolveSnap({ x: 18, y: 13 }, mesh, { x: 0, y: 0, zoom: 2 }, ui);
    expect(resZoomedIn).toEqual({
      position: { x: v0.x, y: v0.y },
      snappedVertexId: "v0",
      snappedToGrid: false,
    });

    // At zoom = 2, world distance 7 is 14 screen px (> 12px) -> misses vertex snap, falls back to grid snap (25, 25)
    const resMiss = resolveSnap({ x: 20, y: 13 }, mesh, { x: 0, y: 0, zoom: 2 }, ui);
    expect(resMiss).toEqual({
      position: { x: 25, y: 25 },
      snappedVertexId: null,
      snappedToGrid: true,
    });
  });

  test("resolveSnap honors excludeVertexId, allowVertexSnap: false, and disabled snapping", () => {
    const mesh = new HalfEdgeMesh();
    mesh.addVertex({ x: 13, y: 13 }, 0, "v0");

    const ui = {
      vertexSnapEnabled: true,
      vertexSnapRadiusPx: 12,
      gridSnapEnabled: true,
      gridSpacing: 25,
    };

    const excluded = resolveSnap({ x: 14, y: 14 }, mesh, { x: 0, y: 0, zoom: 1 }, ui, {
      excludeVertexId: "v0",
    });
    expect(excluded).toEqual({
      position: { x: 25, y: 25 },
      snappedVertexId: null,
      snappedToGrid: true,
    });

    const disallowed = resolveSnap({ x: 14, y: 14 }, mesh, { x: 0, y: 0, zoom: 1 }, ui, {
      allowVertexSnap: false,
    });
    expect(disallowed).toEqual({
      position: { x: 25, y: 25 },
      snappedVertexId: null,
      snappedToGrid: true,
    });

    const noSnap = resolveSnap(
      { x: 14, y: 14 },
      mesh,
      { x: 0, y: 0, zoom: 1 },
      { ...ui, vertexSnapEnabled: false, gridSnapEnabled: false },
    );
    expect(noSnap).toEqual({
      position: { x: 14, y: 14 },
      snappedVertexId: null,
      snappedToGrid: false,
    });
  });
});

describe("validateFace", () => {
  function makeSingleSquareMesh(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 }, 0, "v0");
    const v1 = mesh.addVertex({ x: 100, y: 0 }, 0, "v1");
    const v2 = mesh.addVertex({ x: 100, y: 100 }, 0, "v2");
    const v3 = mesh.addVertex({ x: 0, y: 100 }, 0, "v3");
    mesh.addFace([v0.id, v1.id, v2.id, v3.id], "f0");
    return mesh;
  }

  test("rejects fewer than 3 points, duplicate vertex ids, concave polygons, and bowties", () => {
    const mesh = makeSingleSquareMesh();

    expect(
      validateCandidateFace(mesh, [
        { position: { x: 0, y: 0 }, snappedVertexId: null },
        { position: { x: 10, y: 0 }, snappedVertexId: null },
      ]).valid,
    ).toBe(false);

    expect(
      validateCandidateFace(mesh, [
        { position: { x: 100, y: 0 }, snappedVertexId: "v1" },
        { position: { x: 200, y: 0 }, snappedVertexId: null },
        { position: { x: 100, y: 0 }, snappedVertexId: "v1" },
      ]).valid,
    ).toBe(false);

    // Concave quad
    expect(
      validateCandidateFace(mesh, [
        { position: { x: 200, y: 0 }, snappedVertexId: null },
        { position: { x: 300, y: 0 }, snappedVertexId: null },
        { position: { x: 230, y: 30 }, snappedVertexId: null },
        { position: { x: 200, y: 100 }, snappedVertexId: null },
      ]).valid,
    ).toBe(false);

    // Bowtie self-intersecting quad
    expect(
      validateCandidateFace(mesh, [
        { position: { x: 200, y: 0 }, snappedVertexId: null },
        { position: { x: 300, y: 100 }, snappedVertexId: null },
        { position: { x: 300, y: 0 }, snappedVertexId: null },
        { position: { x: 200, y: 100 }, snappedVertexId: null },
      ]).valid,
    ).toBe(false);
  });

  test("catches occupied directed half-edges and overlapping faces without mutating live mesh", () => {
    const mesh = makeSingleSquareMesh();
    const initialVertices = mesh.getVertices().length;
    const initialFaces = mesh.getFaces().length;

    // Duplicate existing face using snapped vertices
    const duplicate = validateCandidateFace(mesh, [
      { position: { x: 0, y: 0 }, snappedVertexId: "v0" },
      { position: { x: 100, y: 0 }, snappedVertexId: "v1" },
      { position: { x: 100, y: 100 }, snappedVertexId: "v2" },
      { position: { x: 0, y: 100 }, snappedVertexId: "v3" },
    ]);
    expect(duplicate.valid).toBe(false);

    // Overlapping face using unsnapped vertices completely inside f0
    const innerOverlap = validateCandidateFace(mesh, [
      { position: { x: 10, y: 10 }, snappedVertexId: null },
      { position: { x: 90, y: 10 }, snappedVertexId: null },
      { position: { x: 90, y: 90 }, snappedVertexId: null },
      { position: { x: 10, y: 90 }, snappedVertexId: null },
    ]);
    expect(innerOverlap.valid).toBe(false);

    // Crossing existing face using unsnapped vertices
    const crossingOverlap = validateCandidateFace(mesh, [
      { position: { x: 50, y: 50 }, snappedVertexId: null },
      { position: { x: 150, y: 50 }, snappedVertexId: null },
      { position: { x: 150, y: 150 }, snappedVertexId: null },
      { position: { x: 50, y: 150 }, snappedVertexId: null },
    ]);
    expect(crossingOverlap.valid).toBe(false);

    // Valid adjacent quad sharing v1 and v2
    const adjacent = validateCandidateFace(mesh, [
      { position: { x: 100, y: 0 }, snappedVertexId: "v1" },
      { position: { x: 200, y: 0 }, snappedVertexId: null },
      { position: { x: 200, y: 100 }, snappedVertexId: null },
      { position: { x: 100, y: 100 }, snappedVertexId: "v2" },
    ]);
    expect(adjacent).toEqual({ valid: true });

    expect(mesh.getVertices().length).toBe(initialVertices);
    expect(mesh.getFaces().length).toBe(initialFaces);
  });
});

describe("EditorToolController - select", () => {
  function make2x2Context() {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: 0, y: 0 },
    });
    const project = meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS, {
      kind: "matrix",
      options: { rows: 2, cols: 2, width: 200, height: 200 },
    });
    const ctx = createEditorContext(project);
    const controller = new EditorToolController(ctx);
    return { ctx, controller };
  }

  test("prioritizes vertex picking over strand picking and pins/unpins strands on click or Escape", () => {
    const { ctx, controller } = make2x2Context();
    const derived = ctx.doc.getState().getDerived();
    const firstPoly = derived.strandPolylines[0]!;
    const v0 = derived.mesh.getVertices()[0]!;
    // Pick a point along firstPoly away from vertices and crossings
    const strandPt = firstPoly.points.find((pt) =>
      derived.mesh.getVertices().every((v) => Math.hypot(pt.x - v.x, pt.y - v.y) > 15),
    )!;
    // Also test vertex priority at a vertex
    controller.onPointerMove({ x: v0.x + 5, y: v0.y + 5 });
    expect(ctx.transient.getState().hoveredVertexId).toBe(v0.id);
    expect(ctx.transient.getState().hoveredStrandId).toBeNull();

    // Strand hover when away from vertices
    controller.onPointerMove({ x: strandPt.x, y: strandPt.y });
    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
    const hoveredId = ctx.transient.getState().hoveredStrandId;
    expect(hoveredId).not.toBeNull();

    // Click strand without dragging -> pins strand
    controller.onPointerDown({ x: strandPt.x, y: strandPt.y });
    controller.onPointerUp({ x: strandPt.x, y: strandPt.y });
    expect(ctx.ui.getState().pinnedStrandId).toBe(hoveredId);

    // Click empty background -> clears pin
    controller.onPointerDown({ x: 500, y: 500 });
    controller.onPointerUp({ x: 500, y: 500 });
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();

    // Pin again, then press Escape -> clears pin
    controller.onPointerDown({ x: strandPt.x, y: strandPt.y });
    controller.onPointerUp({ x: strandPt.x, y: strandPt.y });
    expect(ctx.ui.getState().pinnedStrandId).toBe(hoveredId);
    controller.onKeyDown("Escape");
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();

    // Dragging on empty/strand (>4px) does not pin
    controller.onPointerDown({ x: strandPt.x, y: strandPt.y });
    controller.onPointerMove({ x: strandPt.x + 20, y: strandPt.y });
    controller.onPointerUp({ x: strandPt.x + 20, y: strandPt.y });
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
  });

  test("drags vertex with grid snap, shows invalid ghost + warning without corrupting state, and commits 1 undo step", () => {
    const { ctx, controller } = make2x2Context();
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(25);

    // Top-left corner vertex at (0, 0)
    const corner = ctx.doc
      .getState()
      .project.vertices.find((v) => v.x === 0 && v.y === 0)!;

    controller.onPointerDown({ x: 2, y: 2 });
    expect(ctx.doc.getState().inTransaction).toBe(true);
    expect(ctx.transient.getState().vertexDrag?.vertexId).toBe(corner.id);

    // Valid move near (-22, -23) -> grid snaps to (-25, -25)
    controller.onPointerMove({ x: -22, y: -23 });
    expect(ctx.transient.getState().vertexDrag?.lastValidPos).toEqual({ x: -25, y: -25 });
    expect(ctx.transient.getState().vertexDrag?.invalidGhostPos).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();
    const movedV = ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)!;
    expect(movedV).toEqual({ id: corner.id, x: -25, y: -25 });

    // Invalid move (pulling corner (0,0) past center (100,100) into (125,125) makes face concave/inverted)
    controller.onPointerMove({ x: 126, y: 124 });
    expect(ctx.transient.getState().vertexDrag?.lastValidPos).toEqual({ x: -25, y: -25 });
    expect(ctx.transient.getState().vertexDrag?.invalidGhostPos).toEqual({ x: 125, y: 125 });
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
    // Live project remains at lastValidPos
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)).toEqual({
      id: corner.id,
      x: -25,
      y: -25,
    });

    // Release while invalid -> commits lastValidPos, clears vertexDrag/ghost
    controller.onPointerUp({ x: 126, y: 124 });
    expect(ctx.doc.getState().inTransaction).toBe(false);
    expect(ctx.transient.getState().vertexDrag).toBeNull();
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)).toEqual({
      id: corner.id,
      x: -25,
      y: -25,
    });

    // Single undo reverts entire drag
    expect(ctx.doc.getState().canUndo()).toBe(true);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)).toEqual({
      id: corner.id,
      x: 0,
      y: 0,
    });
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("Escape during vertex drag cancels transaction and restores original position", () => {
    const { ctx, controller } = make2x2Context();
    const corner = ctx.doc
      .getState()
      .project.vertices.find((v) => v.x === 0 && v.y === 0)!;

    controller.onPointerDown({ x: 0, y: 0 });
    controller.onPointerMove({ x: -30, y: -30 });
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)).toEqual({
      id: corner.id,
      x: -30,
      y: -30,
    });

    controller.onKeyDown("Escape");
    expect(ctx.doc.getState().inTransaction).toBe(false);
    expect(ctx.transient.getState().vertexDrag).toBeNull();
    expect(ctx.doc.getState().project.vertices.find((v) => v.id === corner.id)).toEqual({
      id: corner.id,
      x: 0,
      y: 0,
    });
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });
});

describe("EditorToolController - draw", () => {
  function makeSingleFaceContext() {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 }, 0, "v0");
    const v1 = mesh.addVertex({ x: 100, y: 0 }, 0, "v1");
    const v2 = mesh.addVertex({ x: 100, y: 100 }, 0, "v2");
    const v3 = mesh.addVertex({ x: 0, y: 100 }, 0, "v3");
    mesh.addFace([v0.id, v1.id, v2.id, v3.id], "f0");
    const project = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 16 });
    const ctx = createEditorContext(project);
    ctx.ui.getState().setActiveTool("draw");
    const controller = new EditorToolController(ctx);
    return { ctx, controller };
  }

  test("quad mode snaps vertices over grid, auto-closes on 4th click, preserves ribbon/edgeStates, and records 1 undo step", () => {
    const { ctx, controller } = makeSingleFaceContext();
    ctx.ui.getState().setDrawMode("quad");
    ctx.ui.getState().setVertexSnapEnabled(true);
    ctx.ui.getState().setVertexSnapRadiusPx(12);
    ctx.ui.getState().setGridSnapEnabled(true);
    ctx.ui.getState().setGridSpacing(25);

    // Click near v1 (100, 0) -> vertex snap takes precedence over grid even if slightly off
    controller.onPointerDown({ x: 105, y: 3 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(1);
    expect(ctx.transient.getState().drawDraft.points[0]).toEqual({
      position: { x: 100, y: 0 },
      snappedVertexId: "v1",
    });

    // Click (198, 2) -> grid snaps to (200, 0)
    controller.onPointerDown({ x: 198, y: 2 });
    // Move cursor to preview 3rd point
    controller.onPointerMove({ x: 202, y: 98 });
    expect(ctx.transient.getState().drawDraft.previewValid).toBe(true);
    expect(ctx.transient.getState().drawDraft.previewError).toBeNull();

    controller.onPointerDown({ x: 202, y: 98 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);

    // 4th click near v2 (100, 100) -> auto-closes & commits
    controller.onPointerDown({ x: 97, y: 104 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    expect(ctx.doc.getState().project.vertices).toHaveLength(6); // shared v1, v2 + 2 new vertices
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(ctx.doc.getState().canUndo()).toBe(true);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.doc.getState().project.vertices).toHaveLength(4);
  });

  test("invalid 4th click in quad mode blocks commit and keeps all 3 placed points with previewError and warning", () => {
    const { ctx, controller } = makeSingleFaceContext();
    ctx.ui.getState().setDrawMode("quad");
    ctx.ui.getState().setVertexSnapEnabled(false);

    controller.onPointerDown({ x: 150, y: 0 });
    controller.onPointerDown({ x: 250, y: 0 });
    controller.onPointerDown({ x: 250, y: 100 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);

    // 4th click creates a bowtie self-intersecting quad
    controller.onPointerDown({ x: 220, y: -50 });
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);
    expect(ctx.transient.getState().drawDraft.previewValid).toBe(false);
    expect(ctx.transient.getState().drawDraft.previewError).not.toBeNull();
    expect(ctx.ui.getState().warningMessage).not.toBeNull();

    // Subsequent valid 4th click completes the quad and clears warning
    controller.onPointerDown({ x: 150, y: 100 });
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("polygon mode supports Backspace, Escape, Enter close, invalid close preservation, and start-vertex close", () => {
    const { ctx, controller } = makeSingleFaceContext();
    ctx.ui.getState().setDrawMode("polygon");
    ctx.ui.getState().setVertexSnapEnabled(true);
    ctx.ui.getState().setVertexSnapRadiusPx(12);

    // Place 3 points of a pentagon, backspace last, replace, test Escape
    controller.onPointerDown({ x: 120, y: 0 });
    controller.onPointerDown({ x: 220, y: 0 });
    controller.onPointerDown({ x: 260, y: 60 });
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);

    controller.onKeyDown("Backspace");
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(2);

    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
    expect(ctx.ui.getState().warningMessage).toBeNull();

    // Draw a concave 4-gon and attempt Enter close -> blocked, keeps all 4 points
    controller.onPointerDown({ x: 150, y: 0 });
    controller.onPointerDown({ x: 250, y: 0 });
    controller.onPointerDown({ x: 180, y: 30 });
    controller.onPointerDown({ x: 150, y: 100 });
    controller.onKeyDown("Enter");
    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(4);
    expect(ctx.transient.getState().drawDraft.previewValid).toBe(false);
    expect(ctx.ui.getState().warningMessage).not.toBeNull();

    // Backspace concave point, add convex point, click near start point (150, 0) to close
    controller.onKeyDown("Backspace");
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(3);
    controller.onPointerDown({ x: 250, y: 100 });
    // Now 4 points placed? Wait: (150,0), (250,0), (180,30)... let's reset and draw clean triangle closed via start-vertex click
    controller.onKeyDown("Escape");

    controller.onPointerDown({ x: 150, y: 0 });
    controller.onPointerDown({ x: 250, y: 0 });
    controller.onPointerDown({ x: 200, y: 80 });
    // Move near first point (150, 0) -> rubber band preview valid
    controller.onPointerMove({ x: 154, y: 4 });
    expect(ctx.transient.getState().drawDraft.previewValid).toBe(true);
    // Click near first point -> commits triangle!
    controller.onPointerDown({ x: 154, y: 4 });
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    expect(ctx.transient.getState().drawDraft.points).toHaveLength(0);
  });

  test("can draw a face on an empty mesh and close polygon with Enter", () => {
    const emptyProject = meshToProjectData(new HalfEdgeMesh(), DEFAULT_RIBBON_PARAMS);
    const ctx = createEditorContext(emptyProject);
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("polygon");
    const controller = new EditorToolController(ctx);

    controller.onPointerDown({ x: 0, y: 0 });
    controller.onPointerDown({ x: 100, y: 0 });
    controller.onPointerDown({ x: 50, y: 80 });
    controller.onKeyDown("Enter");

    expect(ctx.doc.getState().project.faces).toHaveLength(1);
    expect(ctx.doc.getState().project.vertices).toHaveLength(3);
  });
});

describe("EditorToolController - breakline", () => {
  function make2x2BreaklineContext() {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: 0, y: 0 },
    });
    const project = meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS);
    const ctx = createEditorContext(project);
    ctx.ui.getState().setActiveTool("breakline");
    const controller = new EditorToolController(ctx);
    return { ctx, controller };
  }

  test("hovering updates hoveredEdgeId only for interior edges and strictly ignores boundary edges", () => {
    const { ctx, controller } = make2x2BreaklineContext();
    const derived = ctx.doc.getState().getDerived();

    const boundaryEdge = derived.mesh.getEdges().find((e) => derived.mesh.isBoundaryEdge(e.id))!;
    const interiorEdge = derived.mesh.getEdges().find((e) => !derived.mesh.isBoundaryEdge(e.id))!;

    const bMid = derived.mesh.getEdgeMidpoint(boundaryEdge.id);
    controller.onPointerMove(bMid);
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();

    // Clicking boundary edge is a no-op
    controller.onPointerDown(bMid);
    controller.onPointerUp(bMid);
    expect(ctx.doc.getState().canUndo()).toBe(false);

    const iMid = derived.mesh.getEdgeMidpoint(interiorEdge.id);
    controller.onPointerMove(iMid);
    expect(ctx.transient.getState().hoveredEdgeId).toBe(interiorEdge.id);
  });

  test("toggle mode latches flipped state of first interior edge and paints stroke atomically in 1 undo step", () => {
    const { ctx, controller } = make2x2BreaklineContext();
    const mesh = ctx.doc.getState().getDerived().mesh;
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBe(4);

    // Pre-set edge 1 to "wall" and edge 2 to "straight", keep edge 0 as "cross"
    ctx.ui.getState().setBreaklineMode("straight");
    const mid2 = mesh.getEdgeMidpoint(interiorEdges[2]!.id);
    controller.onPointerDown(mid2);
    controller.onPointerUp(mid2);
    expect(ctx.doc.getState().getDerived().mesh.getEdge(interiorEdges[2]!.id)!.state).toBe("straight");

    ctx.ui.getState().setBreaklineMode("wall");
    const mid1 = mesh.getEdgeMidpoint(interiorEdges[1]!.id);
    controller.onPointerDown(mid1);
    controller.onPointerUp(mid1);
    expect(ctx.doc.getState().getDerived().mesh.getEdge(interiorEdges[1]!.id)!.state).toBe("wall");

    // Now switch to toggle mode: stroke starts on edge 0 ("cross" -> latches to "wall"),
    // drags across edge 2 ("straight" -> painted to latched "wall"!) and edge 3 ("cross" -> "wall")
    ctx.ui.getState().setBreaklineMode("toggle");
    const mid0 = mesh.getEdgeMidpoint(interiorEdges[0]!.id);
    const mid3 = mesh.getEdgeMidpoint(interiorEdges[3]!.id);

    controller.onPointerDown(mid0);
    expect(ctx.transient.getState().brushStroke?.latchedEdgeState).toBe("wall");
    controller.onPointerMove(mid2);
    controller.onPointerMove(mid3);
    controller.onPointerUp(mid3);

    const updatedMesh = ctx.doc.getState().getDerived().mesh;
    expect(updatedMesh.getEdge(interiorEdges[0]!.id)!.state).toBe("wall");
    expect(updatedMesh.getEdge(interiorEdges[2]!.id)!.state).toBe("wall");
    expect(updatedMesh.getEdge(interiorEdges[3]!.id)!.state).toBe("wall");

    // Single undo reverts the entire brush stroke
    ctx.doc.getState().undo();
    const revertedMesh = ctx.doc.getState().getDerived().mesh;
    expect(revertedMesh.getEdge(interiorEdges[0]!.id)!.state).toBe("cross");
    expect(revertedMesh.getEdge(interiorEdges[2]!.id)!.state).toBe("straight");
    expect(revertedMesh.getEdge(interiorEdges[3]!.id)!.state).toBe("cross");
  });
});

describe("EditorToolController - deleteFace and tool isolation", () => {
  function make2x2DeleteContext() {
    const mesh = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: 0, y: 0 },
    });
    const project = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 14 }, {
      kind: "matrix",
      options: { rows: 2, cols: 2, width: 200, height: 200 },
    });
    const ctx = createEditorContext(project);
    const controller = new EditorToolController(ctx);
    return { ctx, controller };
  }

  test("hovering updates hoveredFaceId and drag-brush deletes faces in 1 undo step with empty-mesh safety", () => {
    const { ctx, controller } = make2x2DeleteContext();
    ctx.ui.getState().setActiveTool("deleteFace");

    // Hover center of top-left face (50, 50)
    controller.onPointerMove({ x: 50, y: 50 });
    const firstFaceId = ctx.transient.getState().hoveredFaceId;
    expect(firstFaceId).not.toBeNull();

    // Drag-brush across (50, 50) and (150, 50) -> deletes 2 faces in 1 undo step
    controller.onPointerDown({ x: 50, y: 50 });
    controller.onPointerMove({ x: 150, y: 50 });
    controller.onPointerUp({ x: 150, y: 50 });

    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(14);
    expect(ctx.doc.getState().project.generator?.kind).toBe("matrix");
    expect(ctx.doc.getState().canUndo()).toBe(true);

    // Undo restores both faces
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(4);

    // Delete all 4 faces -> empty mesh safe
    controller.onPointerDown({ x: 50, y: 50 });
    controller.onPointerMove({ x: 150, y: 50 });
    controller.onPointerMove({ x: 150, y: 150 });
    controller.onPointerMove({ x: 50, y: 150 });
    controller.onPointerUp({ x: 50, y: 150 });

    expect(ctx.doc.getState().project.faces).toHaveLength(0);
    expect(ctx.doc.getState().project.vertices).toHaveLength(0);
    expect(ctx.doc.getState().getDerived().bounds).toBeNull();

    // Clicking/moving on empty mesh does not throw
    controller.onPointerMove({ x: 50, y: 50 });
    controller.onPointerDown({ x: 50, y: 50 });
    controller.onPointerUp({ x: 50, y: 50 });
    expect(ctx.transient.getState().hoveredFaceId).toBeNull();
  });

  test("hoveredStrandId is cleared and strand hover picking is disabled in draw, breakline, and deleteFace", () => {
    const { ctx, controller } = make2x2DeleteContext();
    const derived = ctx.doc.getState().getDerived();
    const strandPt = derived.strandPolylines[0]!.points.find((pt) =>
      derived.mesh.getVertices().every((v) => Math.hypot(pt.x - v.x, pt.y - v.y) > 15),
    )!;

    // Hover strand in select mode
    controller.onPointerMove(strandPt);
    expect(ctx.transient.getState().hoveredStrandId).not.toBeNull();

    for (const tool of ["draw", "breakline", "deleteFace"] as const) {
      ctx.ui.getState().setActiveTool("select");
      controller.onPointerMove(strandPt);
      expect(ctx.transient.getState().hoveredStrandId).not.toBeNull();

      ctx.ui.getState().setActiveTool(tool);
      controller.onPointerMove(strandPt);
      expect(ctx.transient.getState().hoveredStrandId).toBeNull();
    }
  });
});

function flatImage(darkness: number): ReferenceImage {
  return {
    id: "image-1",
    name: "flat.png",
    width: 10,
    height: 10,
    raster: {
      width: 10,
      height: 10,
      darkness: new Float32Array(100).fill(darkness),
      alpha: new Float32Array(100).fill(1),
    },
  };
}

describe("generators", () => {
  test("applyGenerator centers all 4 generator kinds around (0, 0), preserves ribbon, clears transient/pin/warning, and records 1 undo step", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 18, cornerStyle: "pike" });

    const kinds: readonly GeneratorKind[] = ["matrix", "polarRing", "perspective", "hexagonal"];
    for (const kind of kinds) {
      ctx.ui.getState().setPinnedStrandId("strand-0");
      ctx.ui.getState().setWarningMessage("stale warning");
      ctx.transient.getState().setHover({ hoveredStrandId: "strand-0" });

      const result = applyGenerator(ctx, kind, DEFAULT_GENERATOR_OPTIONS[kind]);
      expect(result).toEqual({ ok: true });

      const state = ctx.doc.getState();
      expect(state.project.ribbon.ribbonWidth).toBe(18);
      expect(state.project.ribbon.cornerStyle).toBe("pike");
      expect(state.project.generator?.kind).toBe(kind);

      const verts = state.project.vertices;
      const minX = Math.min(...verts.map((v) => v.x));
      const maxX = Math.max(...verts.map((v) => v.x));
      const minY = Math.min(...verts.map((v) => v.y));
      const maxY = Math.max(...verts.map((v) => v.y));
      expect((minX + maxX) / 2).toBeCloseTo(0, 6);
      expect((minY + maxY) / 2).toBeCloseTo(0, 6);

      expect(ctx.ui.getState().pinnedStrandId).toBeNull();
      expect(ctx.ui.getState().warningMessage).toBeNull();
      expect(ctx.transient.getState().hoveredStrandId).toBeNull();
    }

    // Undo goes back 1 generator at a time
    const beforeUndoKind = ctx.doc.getState().project.generator?.kind;
    expect(beforeUndoKind).toBe("hexagonal");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("perspective");
  });

  test("applyGenerator commits triangular, primeKnot, and braidFrieze centered at origin, preserves ribbon, round-trips JSON v2, and records 1 undo step", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 16, cornerStyle: "sharp" });

    const newKinds = ["triangular", "primeKnot", "braidFrieze"] as const;
    for (const kind of newKinds) {
      ctx.ui.getState().setPinnedStrandId("strand-0");
      ctx.ui.getState().setWarningMessage("stale warning");
      ctx.transient.getState().setHover({ hoveredStrandId: "strand-0" });

      const result = applyGenerator(ctx, kind, DEFAULT_GENERATOR_OPTIONS[kind]);
      expect(result).toEqual({ ok: true });

      const state = ctx.doc.getState();
      expect(state.project.ribbon.ribbonWidth).toBe(16);
      expect(state.project.ribbon.cornerStyle).toBe("sharp");
      expect(state.project.generator).toEqual({
        kind,
        options: { ...DEFAULT_GENERATOR_OPTIONS[kind] },
      });
      expect(deserializeProject(serializeProject(state.project))).toEqual(state.project);

      const verts = state.project.vertices;
      expect(verts.length).toBeGreaterThan(0);
      const minX = Math.min(...verts.map((v) => v.x));
      const maxX = Math.max(...verts.map((v) => v.x));
      const minY = Math.min(...verts.map((v) => v.y));
      const maxY = Math.max(...verts.map((v) => v.y));
      expect((minX + maxX) / 2).toBeCloseTo(0, 6);
      expect((minY + maxY) / 2).toBeCloseTo(0, 6);

      expect(ctx.ui.getState().pinnedStrandId).toBeNull();
      expect(ctx.ui.getState().warningMessage).toBeNull();
      expect(ctx.transient.getState().hoveredStrandId).toBeNull();
    }

    expect(ctx.doc.getState().project.generator?.kind).toBe("braidFrieze");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("primeKnot");

    // Odd-spoke star torus knots (3_1, 5_1, 7_1) are bbox-centered around (0, 0) when origin is omitted
    for (const knot of ["3_1", "5_1", "7_1"] as const) {
      const res = applyGenerator(ctx, "primeKnot", { knot, size: 300 });
      expect(res).toEqual({ ok: true });
      const verts = ctx.doc.getState().project.vertices;
      const minX = Math.min(...verts.map((v) => v.x));
      const maxX = Math.max(...verts.map((v) => v.x));
      const minY = Math.min(...verts.map((v) => v.y));
      const maxY = Math.max(...verts.map((v) => v.y));
      expect((minX + maxX) / 2).toBeCloseTo(0, 6);
      expect((minY + maxY) / 2).toBeCloseTo(0, 6);
    }
  });

  test("applyGenerator catches invalid dimensions, sets inline warning, and leaves project untouched", () => {
    const ctx = createEditorContext();
    const initialProject = ctx.doc.getState().project;

    const result = applyGenerator(ctx, "polarRing", {
      rings: 2,
      sectors: 2, // invalid: sectors must be >= 3
      innerRadius: 50,
      outerRadius: 200,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.length).toBeGreaterThan(0);
      expect(ctx.ui.getState().warningMessage).toBe(result.error);
    }
    expect(ctx.doc.getState().project).toBe(initialProject);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("applyGenerator surfaces validation warnings on invalid triangular, primeKnot, and braidFrieze options", () => {
    const cases: readonly [GeneratorKind, Record<string, unknown>][] = [
      ["triangular", { rows: 0, cols: 4, sideLength: 56 }],
      ["primeKnot", { knot: "bogus" as PrimeKnotId, size: 300 }],
      ["braidFrieze", { rows: 1, bays: 8, preset: "mercat1of3", period: 3, offset: 0, cellRadius: 36 }],
    ];

    for (const [kind, invalidOptions] of cases) {
      const ctx = createEditorContext();
      const initialProject = ctx.doc.getState().project;
      const result = applyGenerator(ctx, kind, invalidOptions as never);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
        expect(ctx.ui.getState().warningMessage).toBe(result.error);
      }
      expect(ctx.doc.getState().project).toBe(initialProject);
      expect(ctx.doc.getState().canUndo()).toBe(false);
    }
  });

  test("applyGenerator primeKnot 4_1 solves to Figure-eight 4_1 in derived invariants", () => {
    const ctx = createEditorContext();
    const result = applyGenerator(ctx, "primeKnot", { knot: "4_1", size: 300 });
    expect(result).toEqual({ ok: true });

    const { invariants } = ctx.doc.getState().getDerived();
    expect(invariants.strandCount).toBe(1);
    expect(invariants.crossingCount).toBe(4);
    expect(invariants.reducedCrossingCount).toBe(4);
    expect(invariants.isAlternating).toBe(true);
    expect(invariants.classification?.rolfsen).toBe("4_1");
    expect(invariants.classification?.name).toBe("Figure-eight");
  });

  test("applyImageGenerator builds at the requested size, fits the ribbon, and round-trips through project JSON", () => {
    const ctx = createEditorContext();
    const options = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings", detail: 10, size: 600 } as const;
    expect(applyImageGenerator(ctx, flatImage(1), options)).toEqual({ ok: true });

    const { project } = ctx.doc.getState();
    expect(project.faces).toHaveLength(100);
    expect(Math.min(...project.vertices.map((v) => v.x))).toBeCloseTo(-300, 6);
    expect(Math.max(...project.vertices.map((v) => v.y))).toBeCloseTo(300, 6);
    expect(project.ribbon.ribbonWidth).toBeCloseTo(12, 6);
    expect(project.generator).toEqual({
      kind: "image",
      options: { ...options, imageId: "image-1", width: 600, height: 600 },
    });
    expect(deserializeProject(serializeProject(project))).toEqual(project);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.generator?.kind).toBe("matrix");
    expect(ctx.doc.getState().project.ribbon.ribbonWidth).toBe(10);
  });

  test("the default image options keep the default ribbon", () => {
    const ctx = createEditorContext();
    const { ribbon, ribbonStroke } = ctx.doc.getState().project;
    applyImageGenerator(ctx, flatImage(1), DEFAULT_IMAGE_GENERATOR_OPTIONS);
    expect(ctx.doc.getState().project).toMatchObject({ ribbon, ribbonStroke });
  });

  test("more image detail keeps the size and scales the ribbon, including the user's own adjustment", () => {
    const ctx = createEditorContext();
    const options = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings", detail: 10, size: 500 } as const;
    applyImageGenerator(ctx, flatImage(1), options);
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 16, crossingGap: 6 });
    ctx.doc.getState().setRibbonStroke({ outlineWidth: 2 });

    applyImageGenerator(ctx, flatImage(1), { ...options, detail: 20 });
    const { project } = ctx.doc.getState();
    expect(getImagePlacement(project)).toEqual({ imageId: "image-1", width: 500, height: 500 });
    expect(project.ribbon.ribbonWidth).toBeCloseTo(8, 6);
    expect(project.ribbon.crossingGap).toBeCloseTo(3, 6);
    expect(project.ribbonStroke.outlineWidth).toBeCloseTo(1, 6);
  });

  test("applyImageGenerator lowers a detail that is too high for the image", () => {
    const ctx = createEditorContext();
    const image = flatImage(1);
    expect(applyImageGenerator(ctx, image, { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, detail: 90 }).ok).toBe(true);
    expect(getAppliedImageOptions(ctx.doc.getState().project, image)?.detail).toBe(60);
  });

  test("applyImageGenerator warns about a blank image and leaves the project untouched", () => {
    const ctx = createEditorContext();
    const { project } = ctx.doc.getState();
    expect(applyImageGenerator(ctx, flatImage(0), DEFAULT_IMAGE_GENERATOR_OPTIONS).ok).toBe(false);
    expect(ctx.ui.getState().warningMessage).toContain("too light");
    expect(ctx.doc.getState().project).toBe(project);
  });

  test("getAppliedImageOptions fills in settings that an older project was saved without", () => {
    const ctx = createEditorContext();
    applyImageGenerator(ctx, flatImage(1), DEFAULT_IMAGE_GENERATOR_OPTIONS);
    const { project } = ctx.doc.getState();
    const { zones: _zones, ...older } = project.generator!.options!;
    const read = (options: Record<string, unknown>) =>
      getAppliedImageOptions({ ...project, generator: { kind: "image", options } }, flatImage(1));
    expect(read(older)).toEqual(DEFAULT_IMAGE_GENERATOR_OPTIONS);
    const fills = { dark: "hearts", middle: "plain", light: "braids" } as const;
    expect(read({ ...older, zones: { fills } })?.zones).toEqual({ ...DEFAULT_IMAGE_GENERATOR_OPTIONS.zones, fills });
    expect(read({ ...older, zones: { steps: 6 } })?.zones).toEqual({ ...DEFAULT_IMAGE_GENERATOR_OPTIONS.zones, steps: 6 });
  });

  test("switching to and from zones changes the detail only while it is at its default", () => {
    expect(switchImageStyle({ style: "dots", detail: 40 }, "zones")).toEqual({ style: "zones", detail: 32 });
    expect(switchImageStyle({ style: "zones", detail: 32 }, "rings")).toEqual({ style: "rings", detail: 40 });
    expect(switchImageStyle({ style: "dots", detail: 40 }, "rings")).toEqual({ style: "rings", detail: 40 });
    expect(switchImageStyle({ style: "dots", detail: 25 }, "zones")).toEqual({ style: "zones", detail: 25 });
  });

  test("getAppliedImageOptions follows undo and ignores projects from elsewhere", () => {
    const ctx = createEditorContext();
    const options = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings", detail: 10 } as const;
    applyImageGenerator(ctx, flatImage(1), options);
    applyImageGenerator(ctx, flatImage(1), { ...options, detail: 20 });
    ctx.doc.getState().undo();
    expect(getAppliedImageOptions(ctx.doc.getState().project, flatImage(1))).toEqual(options);

    applyGenerator(ctx, "matrix", { rows: 2, cols: 2 });
    expect(getAppliedImageOptions(ctx.doc.getState().project, flatImage(1))).toBeNull();
  });
});
