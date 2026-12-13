import { describe, expect, test } from "bun:test";
import {
  HalfEdgeMesh,
  analyzeKnotInvariants,
  createCoonsPatchPreset,
  generateMatrixMesh,
  meshToProjectData,
  validateCoonsPatch,
} from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { createEditorContext } from "../../../editor/index.ts";
import { createInitialProject } from "../../../editor/pipeline.ts";
import { withProjectCornerOverride } from "../../../editor/projectEdits.ts";
import { withProjectSketch } from "../../../editor/sketchProject.ts";
import { resolveSymmetryConfig } from "../../../editor/tools/symmetry.ts";
import type { ExtrudeDraftState } from "../../../editor/transientStore.ts";
import {
  buildCoonsPreviewGeometry,
  getCoonsOverlayModel,
  getCornerOverrideMarkers,
  getExtrudePreview,
  getRedundantCrossingMarkers,
  getSketchOverlayModel,
  getSnapMarkerSize,
  getSymmetryOverlayLines,
  getTaitGraphOverlayModel,
  getTurnHandleMarkers,
  getVertexCornerOverrideMarkers,
  getViewWorldBounds,
  shouldShowCornerIndicators,
} from "../overlays.ts";

function unitSquareMesh() {
  const mesh = new HalfEdgeMesh();
  const a = mesh.addVertex({ x: 0, y: 0 });
  const b = mesh.addVertex({ x: 10, y: 0 });
  const c = mesh.addVertex({ x: 10, y: 10 });
  const d = mesh.addVertex({ x: 0, y: 10 });
  mesh.addFace([a.id, b.id, c.id, d.id]);
  return { mesh, a, b, c, d };
}

function round(p: Vec2): Vec2 {
  return { x: Math.round(p.x * 1e6) / 1e6 + 0, y: Math.round(p.y * 1e6) / 1e6 + 0 };
}

describe("corner override indicators", () => {
  test("show with the mesh overlay, and always while the Shape tool is active", () => {
    expect(shouldShowCornerIndicators({ showMeshOverlay: true, activeTool: "select" })).toBe(true);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "shape" })).toBe(true);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "breakline" })).toBe(false);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "draw" })).toBe(false);
  });

  test("one vertex marker per overridden vertex, at the vertex", () => {
    const { mesh, b } = unitSquareMesh();
    expect(getVertexCornerOverrideMarkers(mesh)).toEqual([]);
    mesh.setVertexCornerStyle(b.id, "bevel");
    expect(getVertexCornerOverrideMarkers(mesh)).toEqual([{ vertexId: b.id, cornerStyle: "bevel", position: { x: 10, y: 0 } }]);
  });

  test("one marker per overridden edge, at its midpoint", () => {
    const { mesh, a, b } = unitSquareMesh();
    expect(getCornerOverrideMarkers(mesh)).toEqual([]);
    const edge = mesh.findEdgeBetween(a.id, b.id)!;
    mesh.setEdgeCornerStyle(edge.id, "pike");
    expect(getCornerOverrideMarkers(mesh)).toEqual([
      { edgeId: edge.id, cornerStyle: "pike", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, mid: { x: 5, y: 0 } },
    ]);
  });
});

describe("snap markers", () => {
  test("grow for a finger so they show around it, and stay small for mouse and pen", () => {
    const mouse = getSnapMarkerSize("mouse");
    expect(getSnapMarkerSize("pen")).toEqual(mouse);
    const touch = getSnapMarkerSize("touch");
    expect(touch.ringRadiusPx).toBeGreaterThanOrEqual(22);
    expect(touch.crossArmPx).toBeGreaterThanOrEqual(20);
    expect(touch.lineWidthPx).toBeGreaterThan(mouse.lineWidthPx);
  });
});

describe("symmetry overlay", () => {
  const bounds = getViewWorldBounds({ x: 100, y: 50, zoom: 2 }, 400, 300);

  test("view bounds are the visible world rectangle", () => {
    expect(bounds).toEqual({ minX: -50, minY: -25, maxX: 150, maxY: 125 });
  });

  test("off draws nothing", () => {
    expect(getSymmetryOverlayLines(resolveSymmetryConfig(), bounds)).toEqual([]);
  });

  test("a mirror axis is a full line through the origin that covers the view", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "d1", angleDeg: 90, origin: { x: 10, y: 0 } }), bounds);
    expect(lines.length).toBe(1);
    const [line] = lines;
    expect(line!.kind).toBe("mirror");
    expect(round(line!.from).x).toBe(10);
    expect(round(line!.to).x).toBe(10);
    expect(Math.min(line!.from.y, line!.to.y)).toBeLessThanOrEqual(-25);
    expect(Math.max(line!.from.y, line!.to.y)).toBeGreaterThanOrEqual(125);
  });

  test("cn draws n rays starting at the center", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "cn", order: 4 }), bounds);
    expect(lines.map((l) => l.kind)).toEqual(["ray", "ray", "ray", "ray"]);
    for (const l of lines) {
      expect(l.from).toEqual({ x: 0, y: 0 });
    }
    // Second ray at 90 degrees points down (+y) and leaves the view.
    expect(round(lines[1]!.to).x).toBe(0);
    expect(lines[1]!.to.y).toBeGreaterThanOrEqual(125);
  });

  test("dn draws n mirror axes", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "dn", order: 3 }), bounds);
    expect(lines.map((l) => l.kind)).toEqual(["mirror", "mirror", "mirror"]);
  });
});

describe("extrude preview", () => {
  const OFF = resolveSymmetryConfig({ mode: "off" });
  function draft(patch: Partial<ExtrudeDraftState>, ids: { v0: string; v1: string; edge: string }): ExtrudeDraftState {
    return {
      edgeId: ids.edge,
      v0Id: ids.v0,
      v1Id: ids.v1,
      anchor: { x: 5, y: 0 },
      offset: { x: 0, y: -10 },
      normalLocked: false,
      p0: { x: 0, y: -10 },
      p1: { x: 10, y: -10 },
      weldV0Id: null,
      weldV1Id: null,
      valid: true,
      error: null,
      ...patch,
    };
  }

  test("a valid draft gives the quad [v0, v1, p1, p0] and rings on welded corners", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    expect(getExtrudePreview(mesh, draft({ weldV1Id: "vX" }, ids), OFF)).toEqual({
      quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: -10 }, { x: 0, y: -10 }],
      copies: [],
      valid: true,
      weldPoints: [{ x: 10, y: -10 }],
    });
  });

  test("previews the symmetric copies of the quad", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    const mirrorX0 = resolveSymmetryConfig({ mode: "d1", angleDeg: 90 });
    const preview = getExtrudePreview(mesh, draft({}, ids), mirrorX0)!;
    expect(preview.copies.map((quad) => quad.map(round))).toEqual([
      [{ x: 0, y: 0 }, { x: -10, y: 0 }, { x: -10, y: -10 }, { x: 0, y: -10 }],
    ]);
  });

  test("an invalid draft is flagged, and a zero-offset draft draws nothing", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    expect(getExtrudePreview(mesh, draft({ valid: false, error: "overlap" }, ids), OFF)!.valid).toBe(false);
    expect(getExtrudePreview(mesh, draft({ valid: false, error: null }, ids), OFF)).toBeNull();
  });
});

describe("Coons staging overlay", () => {
  const controls = createCoonsPatchPreset("rectangle", { width: 20, height: 10 });

  test("grid polylines cover every row and column line of the preview", () => {
    const model = getCoonsOverlayModel(validateCoonsPatch({ rows: 1, cols: 2, controls }), controls);
    // (rows + 1) row lines + (cols + 1) column lines
    expect(model.gridLines.length).toBe(2 + 3);
    expect(model.gridLines[0]!.map(round)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]);
    expect(model.invalidCells).toEqual([]);
  });

  test("tethers join each corner to its two tangent handles", () => {
    const model = getCoonsOverlayModel(validateCoonsPatch({ rows: 1, cols: 1, controls }), controls);
    expect(model.tethers.length).toBe(8);
    expect(model.tethers).toContainEqual([controls.corners[0], controls.handles.top[0]]);
    expect(model.tethers).toContainEqual([controls.corners[1], controls.handles.top[1]]);
    expect(model.tethers).toContainEqual([controls.corners[3], controls.handles.left[1]]);
    expect(model.tethers).toContainEqual([controls.corners[2], controls.handles.bottom[1]]);
  });

  test("a valid draft previews its knot ribbons, an invalid one has none", () => {
    const ribbon = { ribbonWidth: 4, crossingGap: 1 };
    const geometry = buildCoonsPreviewGeometry({ rows: 2, cols: 2, controls }, ribbon);
    expect(geometry).not.toBeNull();
    // A 2x2 all-cross grid weaves gcd(2, 2) = 2 strands with 4 interior crossings.
    expect(geometry!.strands.length).toBe(2);
    expect(geometry!.bridges.length).toBe(4);
    expect(geometry!.params.ribbonWidth).toBe(4);

    const pinched = {
      ...controls,
      corners: [controls.corners[0], controls.corners[1], controls.corners[3], controls.corners[2]] as typeof controls.corners,
    };
    expect(buildCoonsPreviewGeometry({ rows: 1, cols: 1, controls: pinched }, ribbon)).toBeNull();
  });

  test("invalid cells become quads of the grid points", () => {
    const pinched = {
      ...controls,
      corners: [controls.corners[0], controls.corners[1], controls.corners[3], controls.corners[2]] as typeof controls.corners,
    };
    const validation = validateCoonsPatch({ rows: 1, cols: 1, controls: pinched });
    expect(validation.invalidCells.length).toBeGreaterThan(0);
    const model = getCoonsOverlayModel(validation, pinched);
    const p = validation.points;
    expect(model.invalidCells[0]).toEqual([p[0]![0]!, p[0]![1]!, p[1]![1]!, p[1]![0]!]);
  });
});

describe("Tait graph and redundant crossing overlay models", () => {
  test("getTaitGraphOverlayModel resolves vertex positions, parallel edges, chirality, and self-loops", () => {
    // 2x2 with 3 straight edges and 1 flipped cross edge -> 1 Tait vertex, 1 self-loop with chirality "right"
    const selfLoopMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const interior = selfLoopMesh.getEdges().filter((e) => !selfLoopMesh.isBoundaryEdge(e.id));
    selfLoopMesh.setEdgeState(interior[0]!.id, "straight");
    selfLoopMesh.setEdgeState(interior[1]!.id, "straight");
    selfLoopMesh.setEdgeState(interior[2]!.id, "straight");
    selfLoopMesh.setEdgeChirality(interior[3]!.id, "right");

    const selfLoopModel = getTaitGraphOverlayModel(analyzeKnotInvariants(selfLoopMesh));
    expect(selfLoopModel.vertices).toHaveLength(1);
    expect(selfLoopModel.edges).toEqual([
      {
        edgeId: interior[3]!.id,
        from: selfLoopModel.vertices[0]!.position,
        to: selfLoopModel.vertices[0]!.position,
        midpoint: selfLoopMesh.getEdgeMidpoint(interior[3]!.id),
        chirality: "right",
        isSelfLoop: true,
      },
    ]);

    // 1x3 matrix with middle crossing replaced by two faces merged -> 2x2 with 2 opposite straight edges -> parallel digon
    const parallelMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const pInt = parallelMesh.getEdges().filter((e) => !parallelMesh.isBoundaryEdge(e.id));
    // Find two non-adjacent interior edges (or simply merge two pairs of faces: e0 and opposite edge)
    // In a 2x2 mesh, interior edges meet at the center vertex; merging (0,0)-(0,1) and (1,0)-(1,1)
    // produces 2 Tait vertices (left pair, right pair) with 2 parallel cross edges between them.
    const leftTop = parallelMesh.getFaces()[0]!;
    const rightTop = parallelMesh.getFaces()[1]!;
    const leftBot = parallelMesh.getFaces()[2]!;
    const rightBot = parallelMesh.getFaces()[3]!;
    const findShared = (fA: string, fB: string) =>
      parallelMesh.getEdges().find((e) => {
        const he = parallelMesh.requireHalfEdge(e.halfEdge);
        const tw = parallelMesh.requireHalfEdge(he.twin);
        return (he.face === fA && tw.face === fB) || (he.face === fB && tw.face === fA);
      })!;
    const eTop = findShared(leftTop.id, rightTop.id);
    const eBot = findShared(leftBot.id, rightBot.id);
    parallelMesh.setEdgeState(eTop.id, "straight");
    parallelMesh.setEdgeState(eBot.id, "straight");

    const parallelModel = getTaitGraphOverlayModel(analyzeKnotInvariants(parallelMesh));
    expect(parallelModel.vertices).toHaveLength(2);
    expect(parallelModel.edges).toHaveLength(2);
    expect(parallelModel.edges.every((e) => !e.isSelfLoop)).toBe(true);
    expect(parallelModel.edges[0]!.midpoint).not.toEqual(parallelModel.edges[1]!.midpoint);
    void pInt;
  });

  test("getRedundantCrossingMarkers emits R1 and R2 markers with edge endpoints and midpoints", () => {
    const r1Mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const r1Int = r1Mesh.getEdges().filter((e) => !r1Mesh.isBoundaryEdge(e.id));
    r1Mesh.setEdgeState(r1Int[0]!.id, "straight");
    r1Mesh.setEdgeState(r1Int[1]!.id, "straight");
    r1Mesh.setEdgeState(r1Int[2]!.id, "straight");

    const r1Markers = getRedundantCrossingMarkers(r1Mesh, analyzeKnotInvariants(r1Mesh));
    expect(r1Markers).toHaveLength(1);
    const [a1, b1] = r1Mesh.getEdgeEndpoints(r1Int[3]!.id);
    expect(r1Markers[0]).toEqual({
      edgeId: r1Int[3]!.id,
      move: "R1",
      a: { x: a1.x, y: a1.y },
      b: { x: b1.x, y: b1.y },
      midpoint: r1Mesh.getEdgeMidpoint(r1Int[3]!.id),
    });

    // Trefoil (no redundant crossings) -> empty, then flip one crossing -> R2 markers
    const r2Mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const r2Int = r2Mesh.getEdges().filter((e) => !r2Mesh.isBoundaryEdge(e.id));
    r2Mesh.setEdgeState(r2Int[0]!.id, "straight");
    expect(getRedundantCrossingMarkers(r2Mesh, analyzeKnotInvariants(r2Mesh))).toEqual([]);

    r2Mesh.setEdgeChirality(r2Int[1]!.id, "right");
    const r2Markers = getRedundantCrossingMarkers(r2Mesh, analyzeKnotInvariants(r2Mesh));
    expect(r2Markers.length).toBeGreaterThan(0);
    expect(r2Markers.some((m) => m.move === "R2")).toBe(true);
  });
});

describe("sketch overlay", () => {
  const project = withProjectSketch(meshToProjectData(new HalfEdgeMesh()), [
    { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    { points: [{ x: 0, y: 0 }, { x: -100, y: 0 }] },
  ]);
  const symmetry = resolveSymmetryConfig({ mode: "d1", angleDeg: 90 });
  const transient = { sketchDraft: null, pointerWorld: { x: 50, y: 3 }, lastPointerType: "mouse", camera: { x: 0, y: 0, zoom: 1 } } as const;

  test("lists each shared junction once and the symmetric copies of the stroke being drawn", () => {
    const draft = { points: [{ x: 10, y: 0 }, { x: 10, y: 50 }] };
    const model = getSketchOverlayModel(project, { sketchMode: "line", symmetry }, { ...transient, sketchDraft: draft });
    expect(model.junctions).toHaveLength(3);
    expect(model.drafts.map((d) => d.map(round))).toEqual([draft.points, [{ x: -10, y: 0 }, { x: -10, y: 50 }]]);
    expect(model.erased.size).toBe(0);
  });

  test("marks the strokes an erase click would remove, for a mouse only", () => {
    const ui = { sketchMode: "erase", symmetry } as const;
    expect([...getSketchOverlayModel(project, ui, transient).erased].sort()).toEqual([0, 1]);
    expect(getSketchOverlayModel(project, ui, { ...transient, lastPointerType: "touch" }).erased.size).toBe(0);
  });
});

describe("turn handles", () => {
  function markers(ctx: ReturnType<typeof createEditorContext>) {
    return getTurnHandleMarkers(ctx.doc.getState().getDerived(), ctx.ui.getState(), ctx.transient.getState());
  }

  test("every turn has one in Adjust mode only, with its Bend style, hollow until moved", () => {
    const initial = createInitialProject();
    const [a, b] = initial.faces[0]!.vertexIds;
    const ctx = createEditorContext(withProjectCornerOverride(initial, [a!, b!], "pike"));
    const ui = ctx.ui.getState();
    expect(markers(ctx)).toEqual([]);
    ui.setActiveTool("shape");
    expect(markers(ctx)).toEqual([]);
    ui.setShapeMode("adjust");

    const { mesh, topology } = ctx.doc.getState().getDerived();
    const turnCount = topology.strands.flatMap((s) => s.steps).filter((step) => step.transition === "wall").length;
    const atRest = markers(ctx);
    expect(atRest).toHaveLength(turnCount);
    expect(atRest.every((m) => !m.isMoved && !m.isActive && m.snap === null)).toBe(true);
    const styled = mesh.findHalfEdgeBetween(a!, b!)!.id;
    expect(atRest.filter((m) => m.bendStyle === "pike").map((m) => m.halfEdgeId)).toEqual([styled]);

    const doc = ctx.doc.getState();
    doc.setProject({ ...doc.project, turnPositions: [{ vertices: [a!, b!], side: "left", along: 0.2, inward: 0.3 }] });
    const moved = markers(ctx).filter((m) => m.isMoved);
    expect(moved.map((m) => m.halfEdgeId)).toEqual([styled]);
    const [from, to] = [mesh.requireVertex(a!), mesh.requireVertex(b!)];
    expect(round(moved[0]!.edgeMid)).toEqual(round({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }));
    expect(moved[0]!.point).not.toEqual(atRest.find((m) => m.halfEdgeId === styled)!.point);
  });

  test("the hovered handle is active; during a drag only the dragged one is, and it reports its snap", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("adjust");
    const [first, second] = markers(ctx);
    ctx.transient.getState().setHover({ hoveredTurnHalfEdgeId: first!.halfEdgeId });
    expect(markers(ctx).filter((m) => m.isActive).map((m) => m.halfEdgeId)).toEqual([first!.halfEdgeId]);

    ctx.transient.getState().setTurnDrag({ halfEdgeId: second!.halfEdgeId, snap: "middle" });
    const active = markers(ctx).filter((m) => m.isActive);
    expect(active.map((m) => m.halfEdgeId)).toEqual([second!.halfEdgeId]);
    expect(active[0]!.snap).toBe("middle");
  });
});
