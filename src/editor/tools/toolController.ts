import { dist, meshToProjectData, pointInPolygon, projectDataToMesh } from "../../core/index.ts";
import type { Edge, EdgeState, HalfEdgeMesh, ProjectData, Vec2, Vertex } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { hitTestStrand } from "../pipeline.ts";
import type { CameraState, DrawDraftPoint } from "../transientStore.ts";
import type { BreaklineMode } from "../uiStore.ts";
import { screenToWorld, worldToScreen } from "./coords.ts";
import { resolveSnap } from "./snap.ts";
import { validateCandidateFace } from "./validateFace.ts";

const VERTEX_PICK_RADIUS_PX = 12;
const EDGE_PICK_RADIUS_PX = 12;
const STRAND_PICK_RADIUS_PX = 10;
const CLICK_DRAG_THRESHOLD_PX = 4;

interface PendingStrandClick {
  readonly startScreen: Vec2;
  moved: boolean;
}

function findNearestVertexInScreenPx(
  mesh: HalfEdgeMesh,
  screenPt: Vec2,
  camera: CameraState,
  maxRadiusPx: number,
): Vertex | null {
  let best: Vertex | null = null;
  let bestDist = maxRadiusPx;
  for (const v of mesh.getVertices()) {
    const d = dist(worldToScreen(v, camera), screenPt);
    if (d <= bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

function withUpdatedVertexPosition(project: ProjectData, vertexId: string, pos: Vec2): ProjectData {
  const nextX = pos.x === 0 ? 0 : pos.x;
  const nextY = pos.y === 0 ? 0 : pos.y;
  return {
    ...project,
    vertices: project.vertices.map((v) =>
      v.id === vertexId ? { id: v.id, x: nextX, y: nextY } : v,
    ),
  };
}

function findInteriorEdgeAt(
  mesh: HalfEdgeMesh,
  worldPt: Vec2,
  maxWorldDist: number,
): Edge | null {
  const hit = mesh.findNearestEdge(worldPt, maxWorldDist);
  if (hit === null || mesh.isBoundaryEdge(hit.edge.id)) {
    return null;
  }
  return hit.edge;
}

function resolveBreaklineTargetState(mode: BreaklineMode, currentState: EdgeState): EdgeState {
  if (mode === "toggle") {
    return currentState === "cross" ? "wall" : "cross";
  }
  return mode;
}

function withUpdatedEdgeState(
  project: ProjectData,
  mesh: HalfEdgeMesh,
  edgeId: string,
  nextState: EdgeState,
): ProjectData {
  const [v0, v1] = mesh.getEdgeEndpoints(edgeId);
  let found = false;
  let changed = false;
  const edgeStates = project.edgeStates.map((entry) => {
    const matches =
      (entry.vertices[0] === v0.id && entry.vertices[1] === v1.id) ||
      (entry.vertices[0] === v1.id && entry.vertices[1] === v0.id);
    if (!matches) {
      return entry;
    }
    found = true;
    if (entry.state === nextState) {
      return entry;
    }
    changed = true;
    return { vertices: entry.vertices, state: nextState };
  });

  if (!found) {
    changed = true;
    edgeStates.push({ vertices: [v0.id, v1.id], state: nextState });
  }

  return changed ? { ...project, edgeStates } : project;
}

function findFaceAtPoint(mesh: HalfEdgeMesh, worldPt: Vec2): string | null {
  for (const face of mesh.getFaces()) {
    const pts = mesh.getFaceVertices(face.id);
    if (pointInPolygon(worldPt, pts)) {
      return face.id;
    }
  }
  return null;
}

function deleteFaceFromProject(project: ProjectData, faceId: string): ProjectData {
  const mesh = projectDataToMesh(project);
  mesh.deleteFace(faceId);
  return meshToProjectData(mesh, project.ribbon, project.generator);
}

function allocateUniqueId(prefix: string, used: Set<string>, start = 0): string {
  let counter = start;
  let id = `${prefix}${counter}`;
  while (used.has(id)) {
    counter += 1;
    id = `${prefix}${counter}`;
  }
  used.add(id);
  return id;
}

function commitDrawFace(ctx: EditorContext, candidatePoints: readonly DrawDraftPoint[]): boolean {
  const doc = ctx.doc.getState();
  const ui = ctx.ui.getState();
  const transient = ctx.transient.getState();
  const derived = doc.getDerived();

  const validation = validateCandidateFace(derived.mesh, candidatePoints);
  if (!validation.valid) {
    transient.setDrawDraft({
      ...transient.drawDraft,
      previewValid: false,
      previewError: validation.reason,
    });
    ui.setWarningMessage(validation.reason);
    return false;
  }

  const project = doc.project;
  const mesh = projectDataToMesh(project);
  const usedVertexIds = new Set(project.vertices.map((v) => v.id));
  const usedFaceIds = new Set(project.faces.map((f) => f.id));

  const faceVertexIds: string[] = [];
  for (const pt of candidatePoints) {
    if (pt.snappedVertexId !== null) {
      faceVertexIds.push(pt.snappedVertexId);
    } else {
      const vid = allocateUniqueId("v", usedVertexIds, usedVertexIds.size);
      mesh.addVertex(pt.position, 0, vid);
      faceVertexIds.push(vid);
    }
  }

  const faceId = allocateUniqueId("f", usedFaceIds, usedFaceIds.size);
  mesh.addFace(faceVertexIds, faceId);

  const nextProject = meshToProjectData(mesh, project.ribbon, project.generator);
  doc.setProject(nextProject);
  transient.resetDrawDraft();
  ui.clearWarning();
  return true;
}

/** Stateful deterministic controller routing pointer and keyboard input across editor tools. */
export class EditorToolController {
  private readonly ctx: EditorContext;
  private dragMesh: HalfEdgeMesh | null = null;
  private pendingStrandClick: PendingStrandClick | null = null;

  constructor(ctx: EditorContext) {
    this.ctx = ctx;
  }

  onPointerDown(screenPt: Vec2): void {
    const transient = this.ctx.transient.getState();
    const ui = this.ctx.ui.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);

    if (ui.activeTool === "pan" || transient.spacePanning) {
      return;
    }

    if (ui.activeTool !== "select" && transient.hoveredStrandId !== null) {
      transient.setHover({ hoveredStrandId: null });
    }

    if (ui.activeTool === "select") {
      this.handleSelectDown(screenPt, worldPt);
    } else if (ui.activeTool === "draw") {
      this.handleDrawDown(screenPt, worldPt);
    } else if (ui.activeTool === "breakline") {
      this.handleBreaklineDown(worldPt);
    } else if (ui.activeTool === "deleteFace") {
      this.handleDeleteFaceDown(worldPt);
    }
  }

  onPointerMove(screenPt: Vec2): void {
    const transient = this.ctx.transient.getState();
    const ui = this.ctx.ui.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);

    if (ui.activeTool === "pan" || transient.spacePanning) {
      transient.clearHover();
      return;
    }

    if (ui.activeTool === "select") {
      this.handleSelectMove(screenPt, worldPt);
      return;
    }

    if (ui.activeTool === "breakline") {
      this.handleBreaklineMove(worldPt);
      return;
    }

    if (ui.activeTool === "deleteFace") {
      this.handleDeleteFaceMove(worldPt);
      return;
    }

    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: null,
      hoveredStrandId: null,
    });

    if (ui.activeTool === "draw") {
      this.handleDrawMove(screenPt, worldPt);
    }
  }

  onPointerUp(screenPt: Vec2): void {
    const transient = this.ctx.transient.getState();
    const ui = this.ctx.ui.getState();
    const worldPt = screenToWorld(screenPt, transient.camera);
    transient.setPointer(screenPt, worldPt);

    if (ui.activeTool === "select") {
      this.handleSelectUp(screenPt, worldPt);
    } else if (ui.activeTool === "breakline") {
      this.handleBreaklineUp();
    } else if (ui.activeTool === "deleteFace") {
      this.handleDeleteFaceUp();
    }
  }

  onKeyDown(key: string): void {
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();

    if (key === "Escape") {
      if (ui.activeTool === "select") {
        if (transient.vertexDrag !== null) {
          this.ctx.doc.getState().cancelTransaction();
          this.dragMesh = null;
          transient.setVertexDrag(null);
          ui.clearWarning();
        } else if (ui.pinnedStrandId !== null) {
          ui.setPinnedStrandId(null);
          ui.clearWarning();
        }
        this.pendingStrandClick = null;
        return;
      }
      this.cancelActiveTool();
      return;
    }

    if (ui.activeTool === "draw") {
      if (key === "Backspace") {
        const points = transient.drawDraft.points;
        if (points.length === 0) {
          return;
        }
        const nextPoints = points.slice(0, -1);
        ui.clearWarning();
        if (transient.pointerScreen !== null && transient.pointerWorld !== null) {
          this.updateDrawPreview(transient.pointerScreen, transient.pointerWorld, nextPoints);
        } else {
          transient.setDrawDraft({
            ...transient.drawDraft,
            points: nextPoints,
            previewValid: false,
            previewError: null,
          });
        }
        return;
      }

      if (key === "Enter" && ui.drawMode === "polygon") {
        commitDrawFace(this.ctx, transient.drawDraft.points);
      }
    }
  }

  cancelActiveTool(): void {
    if (this.ctx.doc.getState().inTransaction) {
      this.ctx.doc.getState().cancelTransaction();
    }
    this.dragMesh = null;
    this.pendingStrandClick = null;
    this.ctx.transient.getState().resetTransientInteractions();
    this.ctx.ui.getState().clearWarning();
  }

  private isClosingPolygonAtStart(screenPt: Vec2, points: readonly DrawDraftPoint[]): boolean {
    const ui = this.ctx.ui.getState();
    const camera = this.ctx.transient.getState().camera;
    if (ui.drawMode !== "polygon" || points.length < 3) {
      return false;
    }
    const firstPt = points[0]!;
    return dist(worldToScreen(firstPt.position, camera), screenPt) <= ui.vertexSnapRadiusPx;
  }

  private updateDrawPreview(
    screenPt: Vec2,
    worldPt: Vec2,
    points: readonly DrawDraftPoint[],
  ): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const snap = resolveSnap(worldPt, derived.mesh, transient.camera, ui);
    const closingOnStart = this.isClosingPolygonAtStart(screenPt, points);

    const previewPoints = closingOnStart
      ? points
      : [...points, { position: snap.position, snappedVertexId: snap.snappedVertexId }];

    let previewValid = false;
    let previewError: string | null = null;
    if (previewPoints.length >= 3) {
      const res = validateCandidateFace(derived.mesh, previewPoints);
      previewValid = res.valid;
      previewError = res.valid ? null : res.reason;
    }

    transient.setDrawDraft({
      points,
      cursorPos: closingOnStart ? points[0]!.position : snap.position,
      snapTargetVertexId: closingOnStart ? points[0]!.snappedVertexId : snap.snappedVertexId,
      snappedToGrid: closingOnStart ? false : snap.snappedToGrid,
      previewValid,
      previewError,
    });
  }

  private handleDrawDown(screenPt: Vec2, worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const currentPoints = transient.drawDraft.points;

    if (this.isClosingPolygonAtStart(screenPt, currentPoints)) {
      commitDrawFace(this.ctx, currentPoints);
      return;
    }

    const snap = resolveSnap(worldPt, derived.mesh, transient.camera, ui);
    const nextPoint: DrawDraftPoint = {
      position: snap.position,
      snappedVertexId: snap.snappedVertexId,
    };

    if (ui.drawMode === "quad" && currentPoints.length === 3) {
      commitDrawFace(this.ctx, [...currentPoints, nextPoint]);
      return;
    }

    const nextPoints = [...currentPoints, nextPoint];
    ui.clearWarning();
    this.updateDrawPreview(screenPt, worldPt, nextPoints);
  }

  private handleDrawMove(screenPt: Vec2, worldPt: Vec2): void {
    const points = this.ctx.transient.getState().drawDraft.points;
    this.updateDrawPreview(screenPt, worldPt, points);
  }

  private handleSelectDown(screenPt: Vec2, worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const hitVertex = findNearestVertexInScreenPx(
      derived.mesh,
      screenPt,
      transient.camera,
      VERTEX_PICK_RADIUS_PX,
    );

    if (hitVertex !== null) {
      this.pendingStrandClick = null;
      doc.beginTransaction();
      this.dragMesh = projectDataToMesh(doc.project);
      transient.setVertexDrag({
        vertexId: hitVertex.id,
        originalPos: { x: hitVertex.x, y: hitVertex.y },
        lastValidPos: { x: hitVertex.x, y: hitVertex.y },
        invalidGhostPos: null,
      });
      transient.setHover({
        hoveredVertexId: hitVertex.id,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
      });
      ui.clearWarning();
      return;
    }

    this.pendingStrandClick = {
      startScreen: { x: screenPt.x, y: screenPt.y },
      moved: false,
    };
  }

  private handleSelectMove(screenPt: Vec2, worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const drag = transient.vertexDrag;

    if (drag !== null) {
      const candidateMesh = this.dragMesh ?? projectDataToMesh(doc.project);
      this.dragMesh = candidateMesh;

      const snap = resolveSnap(worldPt, candidateMesh, transient.camera, ui, {
        excludeVertexId: drag.vertexId,
        allowVertexSnap: false,
      });
      const candidatePos = snap.position;

      try {
        candidateMesh.moveVertex(drag.vertexId, candidatePos);
        transient.setVertexDrag({
          ...drag,
          lastValidPos: candidatePos,
          invalidGhostPos: null,
        });
        ui.clearWarning();
        doc.updateProjectLive(withUpdatedVertexPosition(doc.project, drag.vertexId, candidatePos));
      } catch (err) {
        transient.setVertexDrag({
          ...drag,
          invalidGhostPos: candidatePos,
        });
        ui.setWarningMessage(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (this.pendingStrandClick !== null) {
      if (dist(screenPt, this.pendingStrandClick.startScreen) > CLICK_DRAG_THRESHOLD_PX) {
        this.pendingStrandClick.moved = true;
      }
    }

    const derived = doc.getDerived();
    const hitVertex = findNearestVertexInScreenPx(
      derived.mesh,
      screenPt,
      transient.camera,
      VERTEX_PICK_RADIUS_PX,
    );
    if (hitVertex !== null) {
      transient.setHover({
        hoveredVertexId: hitVertex.id,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
      });
      return;
    }

    const strandId = hitTestStrand(
      derived.strandPolylines,
      worldPt,
      STRAND_PICK_RADIUS_PX / transient.camera.zoom,
    );
    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: null,
      hoveredStrandId: strandId,
    });
  }

  private handleSelectUp(_screenPt: Vec2, worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const drag = transient.vertexDrag;

    if (drag !== null) {
      doc.commitTransaction();
      this.dragMesh = null;
      transient.setVertexDrag(null);
      if (drag.invalidGhostPos === null) {
        ui.clearWarning();
      }
      return;
    }

    const pending = this.pendingStrandClick;
    this.pendingStrandClick = null;
    if (pending !== null && !pending.moved) {
      const derived = doc.getDerived();
      const strandId = hitTestStrand(
        derived.strandPolylines,
        worldPt,
        STRAND_PICK_RADIUS_PX / transient.camera.zoom,
      );
      ui.setPinnedStrandId(strandId);
      ui.clearWarning();
    }
  }

  private handleBreaklineDown(worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    doc.beginTransaction();
    const visitedIds = new Set<string>();
    let latchedEdgeState: EdgeState | null = null;

    const edge = findInteriorEdgeAt(
      derived.mesh,
      worldPt,
      EDGE_PICK_RADIUS_PX / transient.camera.zoom,
    );
    if (edge !== null) {
      latchedEdgeState = resolveBreaklineTargetState(ui.breaklineMode, edge.state);
      visitedIds.add(edge.id);
      doc.updateProjectLive(withUpdatedEdgeState(doc.project, derived.mesh, edge.id, latchedEdgeState));
    }

    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: edge?.id ?? null,
      hoveredFaceId: null,
      hoveredStrandId: null,
    });
    transient.setBrushStroke({
      kind: "breakline",
      visitedIds,
      latchedEdgeState,
    });
    ui.clearWarning();
  }

  private handleBreaklineMove(worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const edge = findInteriorEdgeAt(
      derived.mesh,
      worldPt,
      EDGE_PICK_RADIUS_PX / transient.camera.zoom,
    );
    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: edge?.id ?? null,
      hoveredFaceId: null,
      hoveredStrandId: null,
    });

    const stroke = transient.brushStroke;
    if (stroke === null || stroke.kind !== "breakline" || edge === null) {
      return;
    }
    if (stroke.visitedIds.has(edge.id)) {
      return;
    }

    const targetState =
      stroke.latchedEdgeState ?? resolveBreaklineTargetState(ui.breaklineMode, edge.state);
    const nextVisited = new Set(stroke.visitedIds);
    nextVisited.add(edge.id);
    transient.setBrushStroke({
      kind: "breakline",
      visitedIds: nextVisited,
      latchedEdgeState: targetState,
    });
    doc.updateProjectLive(withUpdatedEdgeState(doc.project, derived.mesh, edge.id, targetState));
  }

  private handleBreaklineUp(): void {
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    if (transient.brushStroke?.kind === "breakline") {
      doc.commitTransaction();
      transient.setBrushStroke(null);
    }
  }

  private handleDeleteFaceDown(worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    doc.beginTransaction();
    const visitedIds = new Set<string>();
    const faceId = findFaceAtPoint(derived.mesh, worldPt);
    if (faceId !== null) {
      visitedIds.add(faceId);
      doc.updateProjectLive(deleteFaceFromProject(doc.project, faceId));
    }

    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: faceId,
      hoveredStrandId: null,
    });
    transient.setBrushStroke({
      kind: "deleteFace",
      visitedIds,
      latchedEdgeState: null,
    });
    ui.clearWarning();
  }

  private handleDeleteFaceMove(worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();

    const faceId = findFaceAtPoint(derived.mesh, worldPt);
    transient.setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: faceId,
      hoveredStrandId: null,
    });

    const stroke = transient.brushStroke;
    if (stroke === null || stroke.kind !== "deleteFace" || faceId === null) {
      return;
    }
    if (stroke.visitedIds.has(faceId)) {
      return;
    }

    const nextVisited = new Set(stroke.visitedIds);
    nextVisited.add(faceId);
    transient.setBrushStroke({
      kind: "deleteFace",
      visitedIds: nextVisited,
      latchedEdgeState: null,
    });
    doc.updateProjectLive(deleteFaceFromProject(doc.project, faceId));
  }

  private handleDeleteFaceUp(): void {
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    if (transient.brushStroke?.kind === "deleteFace") {
      doc.commitTransaction();
      transient.setBrushStroke(null);
    }
  }
}
