import { dist, meshToProjectData, pointInPolygon, projectDataToMesh } from "../../core/index.ts";
import type { Edge, EdgeState, HalfEdgeMesh, ProjectData, Vec2, Vertex } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { hitTestStrand } from "../pipeline.ts";
import { normalizeZero } from "../transientStore.ts";
import type { CameraState, DrawDraftPoint, HoverState } from "../transientStore.ts";
import type { BreaklineMode, UiStoreState } from "../uiStore.ts";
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
  const nextX = normalizeZero(pos.x);
  const nextY = normalizeZero(pos.y);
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
  return meshToProjectData(mesh, project.ribbon, project.generator, project);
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

  const nextProject = meshToProjectData(mesh, project.ribbon, project.generator, project);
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
    } else if (ui.activeTool === "breakline" || ui.activeTool === "deleteFace") {
      this.beginBrushStroke(ui.activeTool, worldPt);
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

    if (ui.activeTool === "breakline" || ui.activeTool === "deleteFace") {
      this.moveBrushStroke(ui.activeTool, worldPt);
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
    } else if (ui.activeTool === "breakline" || ui.activeTool === "deleteFace") {
      this.commitBrushStroke(ui.activeTool);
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

  private getBrushBehavior(kind: "breakline" | "deleteFace"): {
    findTargetId: (mesh: HalfEdgeMesh, worldPt: Vec2, camera: CameraState) => string | null;
    toHoverPatch: (targetId: string | null) => HoverState;
    applyTarget: (
      targetId: string,
      latchedEdgeState: EdgeState | null,
      mesh: HalfEdgeMesh,
      project: ProjectData,
      ui: UiStoreState,
    ) => { readonly nextProject: ProjectData; readonly latchedEdgeState: EdgeState | null };
  } {
    if (kind === "breakline") {
      return {
        findTargetId: (mesh, worldPt, camera) =>
          findInteriorEdgeAt(mesh, worldPt, EDGE_PICK_RADIUS_PX / camera.zoom)?.id ?? null,
        toHoverPatch: (edgeId) => ({
          hoveredVertexId: null,
          hoveredEdgeId: edgeId,
          hoveredFaceId: null,
          hoveredStrandId: null,
        }),
        applyTarget: (edgeId, latchedEdgeState, mesh, project, ui) => {
          const edge = mesh.getEdge(edgeId);
          if (edge === undefined) {
            return { nextProject: project, latchedEdgeState };
          }
          const targetState =
            latchedEdgeState ?? resolveBreaklineTargetState(ui.breaklineMode, edge.state);
          return {
            nextProject: withUpdatedEdgeState(project, mesh, edgeId, targetState),
            latchedEdgeState: targetState,
          };
        },
      };
    }

    return {
      findTargetId: (mesh, worldPt) => findFaceAtPoint(mesh, worldPt),
      toHoverPatch: (faceId) => ({
        hoveredVertexId: null,
        hoveredEdgeId: null,
        hoveredFaceId: faceId,
        hoveredStrandId: null,
      }),
      applyTarget: (faceId, _latched, _mesh, project) => ({
        nextProject: deleteFaceFromProject(project, faceId),
        latchedEdgeState: null,
      }),
    };
  }

  private beginBrushStroke(kind: "breakline" | "deleteFace", worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const behavior = this.getBrushBehavior(kind);

    doc.beginTransaction();
    const visitedIds = new Set<string>();
    let latchedEdgeState: EdgeState | null = null;
    const targetId = behavior.findTargetId(derived.mesh, worldPt, transient.camera);

    if (targetId !== null) {
      visitedIds.add(targetId);
      const applied = behavior.applyTarget(targetId, null, derived.mesh, doc.project, ui);
      latchedEdgeState = applied.latchedEdgeState;
      doc.updateProjectLive(applied.nextProject);
    }

    transient.setHover(behavior.toHoverPatch(targetId));
    transient.setBrushStroke({ kind, visitedIds, latchedEdgeState });
    ui.clearWarning();
  }

  private moveBrushStroke(kind: "breakline" | "deleteFace", worldPt: Vec2): void {
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const behavior = this.getBrushBehavior(kind);

    const targetId = behavior.findTargetId(derived.mesh, worldPt, transient.camera);
    transient.setHover(behavior.toHoverPatch(targetId));

    const stroke = transient.brushStroke;
    if (stroke === null || stroke.kind !== kind || targetId === null) {
      return;
    }
    if (stroke.visitedIds.has(targetId)) {
      return;
    }

    const nextVisited = new Set(stroke.visitedIds);
    nextVisited.add(targetId);
    const applied = behavior.applyTarget(
      targetId,
      stroke.latchedEdgeState,
      derived.mesh,
      doc.project,
      ui,
    );
    transient.setBrushStroke({
      kind,
      visitedIds: nextVisited,
      latchedEdgeState: applied.latchedEdgeState,
    });
    doc.updateProjectLive(applied.nextProject);
  }

  private commitBrushStroke(kind: "breakline" | "deleteFace"): void {
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    if (transient.brushStroke?.kind === kind) {
      doc.commitTransaction();
      transient.setBrushStroke(null);
    }
  }
}
