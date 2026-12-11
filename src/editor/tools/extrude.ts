import { dist, meshToProjectData, projectDataToMesh } from "../../core/index.ts";
import type { Edge, HalfEdgeMesh, Vec2 } from "../../core/index.ts";
import { normalizeZero } from "../transientStore.ts";
import type { CameraState, ExtrudeDraftState } from "../transientStore.ts";
import { worldToScreen } from "./coords.ts";
import type { SnapUiSettings } from "./snap.ts";
import { addSymmetricFaces } from "./symmetry.ts";
import type { SymmetricFacesResult, SymmetryConfig } from "./symmetry.ts";

const ZERO_OFFSET_EPS = 1e-9;

export function findBoundaryEdgeAt(mesh: HalfEdgeMesh, worldPt: Vec2, maxWorldDist: number): Edge | null {
  const hit = mesh.findNearestEdge(worldPt, maxWorldDist);
  if (hit === null || !mesh.isBoundaryEdge(hit.edge.id)) {
    return null;
  }
  return hit.edge;
}

/** Unit normal of boundary edge `edgeId` pointing away from its face. */
export function getOutwardEdgeNormal(mesh: HalfEdgeMesh, edgeId: string): Vec2 {
  const [a, b] = mesh.getEdgeEndpoints(edgeId);
  const len = dist(a, b);
  let n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
  const he = mesh.requireHalfEdge(mesh.getEdge(edgeId)!.halfEdge);
  const faceId = he.face ?? mesh.requireHalfEdge(he.twin).face;
  if (faceId !== null) {
    const pts = mesh.getFaceVertices(faceId);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (n.x * (mid.x - cx) + n.y * (mid.y - cy) < 0) {
      n = { x: -n.x, y: -n.y };
    }
  }
  return { x: normalizeZero(n.x), y: normalizeZero(n.y) };
}

export interface ExtrudeUpdateInput {
  readonly mesh: HalfEdgeMesh;
  readonly edgeId: string;
  readonly anchor: Vec2;
  readonly pointer: Vec2;
  readonly normalLocked: boolean;
  readonly ui: SnapUiSettings;
  readonly camera: CameraState;
  readonly symmetry: SymmetryConfig;
  readonly tolerance: number;
  readonly weldTolerance: number;
}

function snapScalar(value: number, ui: SnapUiSettings): number {
  return ui.gridSnapEnabled && ui.gridSpacing > 0 ? Math.round(value / ui.gridSpacing) * ui.gridSpacing : value;
}

function findWeldVertex(
  mesh: HalfEdgeMesh,
  p: Vec2,
  exclude: readonly string[],
  ui: SnapUiSettings,
  camera: CameraState,
): { id: string; pos: Vec2 } | null {
  if (!ui.vertexSnapEnabled) {
    return null;
  }
  const screen = worldToScreen(p, camera);
  let best: { id: string; pos: Vec2 } | null = null;
  let bestDist = ui.vertexSnapRadiusPx;
  for (const v of mesh.getVertices()) {
    if (exclude.includes(v.id)) {
      continue;
    }
    const d = dist(worldToScreen(v, camera), screen);
    if (d <= bestDist) {
      bestDist = d;
      best = { id: v.id, pos: { x: v.x, y: v.y } };
    }
  }
  return best;
}

/** The quad `[v0, v1, p1, p0]` an extrude draft would add. */
export function getExtrudeQuad(mesh: HalfEdgeMesh, draft: ExtrudeDraftState): Vec2[] {
  const v0 = mesh.requireVertex(draft.v0Id);
  const v1 = mesh.requireVertex(draft.v1Id);
  return [{ x: v0.x, y: v0.y }, { x: v1.x, y: v1.y }, draft.p1, draft.p0];
}

/**
 * Preview for dragging boundary edge `edgeId` from `anchor` to `pointer`: grid-snapped offset
 * (along the outward normal when locked), corners welded onto nearby vertices, and validity of
 * the quad and all its symmetric copies, checked on a copy of `mesh`.
 */
export function computeExtrudeDraft(input: ExtrudeUpdateInput): ExtrudeDraftState {
  const { mesh, edgeId, anchor, pointer, normalLocked, ui, camera } = input;
  const [v0, v1] = mesh.getEdgeEndpoints(edgeId);
  const raw = { x: pointer.x - anchor.x, y: pointer.y - anchor.y };
  let offset: Vec2;
  if (normalLocked) {
    const n = getOutwardEdgeNormal(mesh, edgeId);
    const t = snapScalar(raw.x * n.x + raw.y * n.y, ui);
    offset = { x: normalizeZero(n.x * t), y: normalizeZero(n.y * t) };
  } else {
    offset = { x: normalizeZero(snapScalar(raw.x, ui)), y: normalizeZero(snapScalar(raw.y, ui)) };
  }

  const exclude = [v0.id, v1.id];
  const weld0 = findWeldVertex(mesh, { x: v0.x + offset.x, y: v0.y + offset.y }, exclude, ui, camera);
  const weld1 = findWeldVertex(mesh, { x: v1.x + offset.x, y: v1.y + offset.y }, exclude, ui, camera);
  const draft: ExtrudeDraftState = {
    edgeId,
    v0Id: v0.id,
    v1Id: v1.id,
    anchor,
    offset,
    normalLocked,
    p0: weld0?.pos ?? { x: v0.x + offset.x, y: v0.y + offset.y },
    p1: weld1?.pos ?? { x: v1.x + offset.x, y: v1.y + offset.y },
    weldV0Id: weld0?.id ?? null,
    weldV1Id: weld1?.id ?? null,
    valid: false,
    error: null,
  };

  if (Math.hypot(offset.x, offset.y) <= ZERO_OFFSET_EPS) {
    return draft;
  }
  const trial = projectDataToMesh(meshToProjectData(mesh));
  const res = applyExtrudeDraft(trial, draft, input.symmetry, input.tolerance, input.weldTolerance);
  return res.ok ? { ...draft, valid: true } : { ...draft, error: res.error };
}

/** Add the draft quad and its symmetric copies to `mesh` atomically (the mesh is untouched on failure). */
export function applyExtrudeDraft(
  mesh: HalfEdgeMesh,
  draft: ExtrudeDraftState,
  symmetry: SymmetryConfig,
  tolerance: number,
  weldTolerance: number,
): SymmetricFacesResult {
  return addSymmetricFaces(mesh, getExtrudeQuad(mesh, draft), symmetry, tolerance, weldTolerance);
}
