import { buildKnotGeometry, generateCoonsPatchMesh, solveKnot, validateCoonsPatch } from "../../core/index.ts";
import type {
  BoundingBox,
  CoonsPatchControls,
  CoonsPatchValidation,
  CornerStyle,
  CrossingChirality,
  HalfEdgeMesh,
  KnotGeometry,
  KnotInvariants,
  ProjectData,
  ReidemeisterMove,
  RibbonParams,
  TaitVertex,
  Vec2,
  VertexCornerStyle,
} from "../../core/index.ts";
import { getSymmetryAxes, getSymmetryTransforms } from "../../editor/tools/symmetry.ts";
import type { SymmetryConfig } from "../../editor/tools/symmetry.ts";
import type {
  CameraState,
  CoonsDraftState,
  ExtrudeDraftState,
  PointerKind,
  TransientStoreState,
  TurnSnap,
} from "../../editor/transientStore.ts";
import { isDirectInput, isStaging } from "../../editor/transientStore.ts";
import { getDerivedTurns } from "../../editor/pipeline.ts";
import type { DerivedKnotState } from "../../editor/pipeline.ts";
import type { EditorTool, UiStoreState } from "../../editor/uiStore.ts";
import { getExtrudeQuad } from "../../editor/tools/extrude.ts";
import { readProjectSketch } from "../../editor/sketchProject.ts";
import { findErasedStrokes, SKETCH_ERASE_RADIUS_PX } from "../../editor/tools/sketchTool.ts";

export interface SnapMarkerSize {
  readonly ringRadiusPx: number;
  readonly crossArmPx: number;
  readonly lineWidthPx: number;
}

/** Draw-snap ring and grid crosshair, sized to stay visible around a fingertip; a pen tip hides no more than a cursor. */
export function getSnapMarkerSize(pointerType: PointerKind): SnapMarkerSize {
  return pointerType === "touch"
    ? { ringRadiusPx: 24, crossArmPx: 22, lineWidthPx: 3 }
    : { ringRadiusPx: 9, crossArmPx: 8, lineWidthPx: 2 };
}

export interface CornerOverrideMarker {
  readonly edgeId: string;
  readonly cornerStyle: CornerStyle;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly mid: Vec2;
}

export interface VertexCornerOverrideMarker {
  readonly vertexId: string;
  readonly cornerStyle: VertexCornerStyle;
  readonly position: Vec2;
}

/** Corner cues show with the mesh overlay, and always while the Shape tool is active. */
export function shouldShowCornerIndicators(meshShown: boolean, activeTool: EditorTool): boolean {
  return meshShown || activeTool === "shape";
}

export function getVertexCornerOverrideMarkers(mesh: HalfEdgeMesh): VertexCornerOverrideMarker[] {
  const markers: VertexCornerOverrideMarker[] = [];
  for (const vertex of mesh.getVertices()) {
    if (vertex.cornerStyle !== undefined) {
      markers.push({ vertexId: vertex.id, cornerStyle: vertex.cornerStyle, position: { x: vertex.x, y: vertex.y } });
    }
  }
  return markers;
}

export function getCornerOverrideMarkers(mesh: HalfEdgeMesh): CornerOverrideMarker[] {
  const markers: CornerOverrideMarker[] = [];
  for (const edge of mesh.getEdges()) {
    const cornerStyle = mesh.getEdgeCornerStyle(edge.id);
    if (cornerStyle === undefined) {
      continue;
    }
    const [a, b] = mesh.getEdgeEndpoints(edge.id);
    markers.push({
      edgeId: edge.id,
      cornerStyle,
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    });
  }
  return markers;
}

export interface TurnHandleMarker {
  readonly halfEdgeId: string;
  readonly bendStyle: CornerStyle;
  readonly point: Vec2;
  readonly edgeMid: Vec2;
  readonly isMoved: boolean;
  /** Hovered or being dragged. */
  readonly isActive: boolean;
  readonly snap: TurnSnap | null;
}

/** The handles of the Shape tool's Adjust mode, one per turn; none in any other mode or while staging. */
export function getTurnHandleMarkers(
  derived: DerivedKnotState,
  ui: Pick<UiStoreState, "activeTool" | "shapeMode">,
  transient: Pick<TransientStoreState, "hoveredTurnHalfEdgeId" | "turnDrag" | "coonsDraft" | "stampDraft" | "zoneDraft" | "zoneOutline">,
): TurnHandleMarker[] {
  if (ui.activeTool !== "shape" || ui.shapeMode !== "adjust" || isStaging(transient)) {
    return [];
  }
  const { turnDrag } = transient;
  const activeId = turnDrag?.halfEdgeId ?? transient.hoveredTurnHalfEdgeId;
  return getDerivedTurns(derived).map(({ halfEdgeId, edgeId, bendStyle, point, isMoved }) => ({
    halfEdgeId,
    bendStyle,
    point,
    edgeMid: derived.mesh.getEdgeMidpoint(edgeId),
    isMoved,
    isActive: halfEdgeId === activeId,
    snap: turnDrag?.halfEdgeId === halfEdgeId ? turnDrag.snap : null,
  }));
}

/** The world rectangle visible in a `cssWidth x cssHeight` viewport. */
export function getViewWorldBounds(camera: CameraState, cssWidth: number, cssHeight: number): BoundingBox {
  return {
    minX: -camera.x / camera.zoom,
    minY: -camera.y / camera.zoom,
    maxX: (cssWidth - camera.x) / camera.zoom,
    maxY: (cssHeight - camera.y) / camera.zoom,
  };
}

export interface SymmetryOverlayLine {
  readonly kind: "mirror" | "ray";
  readonly from: Vec2;
  readonly to: Vec2;
}

/** Mirror axes (full lines) and rotation rays (from the center), long enough to cross `bounds`. */
export function getSymmetryOverlayLines(config: SymmetryConfig, bounds: BoundingBox): SymmetryOverlayLine[] {
  const axes = getSymmetryAxes(config);
  const o = config.origin;
  const reach =
    Math.max(
      Math.hypot(bounds.minX - o.x, bounds.minY - o.y),
      Math.hypot(bounds.maxX - o.x, bounds.minY - o.y),
      Math.hypot(bounds.minX - o.x, bounds.maxY - o.y),
      Math.hypot(bounds.maxX - o.x, bounds.maxY - o.y),
    ) + 1;
  const along = (deg: number, len: number): Vec2 => {
    const rad = (deg * Math.PI) / 180;
    return { x: o.x + Math.cos(rad) * len, y: o.y + Math.sin(rad) * len };
  };
  return [
    ...axes.mirrorAnglesDeg.map((deg) => ({ kind: "mirror" as const, from: along(deg, -reach), to: along(deg, reach) })),
    ...axes.rayAnglesDeg.map((deg) => ({ kind: "ray" as const, from: { x: o.x, y: o.y }, to: along(deg, reach) })),
  ];
}

export interface ExtrudePreview {
  readonly quad: Vec2[];
  /** Images of `quad` under the active symmetry, excluding `quad` itself. */
  readonly copies: Vec2[][];
  readonly valid: boolean;
  readonly weldPoints: Vec2[];
}

/** Quad, symmetric copies and weld rings of an extrude draft; `null` for a zero offset (nothing to show yet). */
export function getExtrudePreview(
  mesh: HalfEdgeMesh,
  draft: ExtrudeDraftState,
  symmetry: SymmetryConfig,
): ExtrudePreview | null {
  if (!draft.valid && draft.error === null) {
    return null;
  }
  const weldPoints: Vec2[] = [];
  if (draft.weldV0Id !== null) weldPoints.push(draft.p0);
  if (draft.weldV1Id !== null) weldPoints.push(draft.p1);
  const quad = getExtrudeQuad(mesh, draft);
  const copies = getSymmetryTransforms(symmetry)
    .slice(1)
    .map((t) => quad.map((p) => t.apply(p)));
  return { quad, copies, valid: draft.valid, weldPoints };
}

export interface CoonsOverlayModel {
  /** Row polylines, then column polylines, through the preview grid points. */
  readonly gridLines: Vec2[][];
  readonly invalidCells: Vec2[][];
  /** `[corner, handle]` segments. */
  readonly tethers: [Vec2, Vec2][];
}

export function getCoonsOverlayModel(validation: CoonsPatchValidation, controls: CoonsPatchControls): CoonsOverlayModel {
  const { points } = validation;
  const rowLines = points.map((row) => [...row]);
  const cols = points[0]?.length ?? 0;
  const colLines = Array.from({ length: cols }, (_, c) => points.map((row) => row[c]!));
  const invalidCells = validation.invalidCells.map(({ row, col }) => [
    points[row]![col]!,
    points[row]![col + 1]!,
    points[row + 1]![col + 1]!,
    points[row + 1]![col]!,
  ]);
  const [tl, tr, br, bl] = controls.corners;
  const { top, right, bottom, left } = controls.handles;
  const tethers: [Vec2, Vec2][] = [
    [tl, top[0]],
    [tr, top[1]],
    [tr, right[0]],
    [br, right[1]],
    [bl, bottom[0]],
    [br, bottom[1]],
    [tl, left[0]],
    [bl, left[1]],
  ];
  return { gridLines: [...rowLines, ...colLines], invalidCells, tethers };
}

/** Knot ribbons of the all-cross mesh a Coons draft would generate, or `null` while the patch is invalid. */
export function buildCoonsPreviewGeometry(
  draft: Pick<CoonsDraftState, "rows" | "cols" | "controls">,
  ribbon: Partial<RibbonParams>,
): KnotGeometry | null {
  const opts = { rows: draft.rows, cols: draft.cols, controls: draft.controls };
  if (!validateCoonsPatch(opts).valid) {
    return null;
  }
  const mesh = generateCoonsPatchMesh(opts);
  return buildKnotGeometry(mesh, solveKnot(mesh), ribbon);
}

export interface TaitGraphOverlayEdge {
  readonly edgeId: string;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly midpoint: Vec2;
  readonly chirality: CrossingChirality;
  readonly isSelfLoop: boolean;
}

export interface TaitGraphOverlayModel {
  readonly vertices: readonly TaitVertex[];
  readonly edges: readonly TaitGraphOverlayEdge[];
}

export function getTaitGraphOverlayModel(invariants: KnotInvariants): TaitGraphOverlayModel {
  const { vertices, edges } = invariants.taitGraph;
  const vertexPosById = new Map<string, Vec2>();
  for (const v of vertices) {
    vertexPosById.set(v.id, v.position);
  }
  const overlayEdges: TaitGraphOverlayEdge[] = [];
  for (const edge of edges) {
    const from = vertexPosById.get(edge.u);
    const to = vertexPosById.get(edge.v);
    if (from === undefined || to === undefined) {
      continue;
    }
    overlayEdges.push({
      edgeId: edge.edgeId,
      from,
      to,
      midpoint: edge.midpoint,
      chirality: edge.chirality,
      isSelfLoop: edge.u === edge.v,
    });
  }
  return { vertices, edges: overlayEdges };
}

export interface RedundantCrossingMarker {
  readonly edgeId: string;
  readonly move: ReidemeisterMove;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly midpoint: Vec2;
}

export function getRedundantCrossingMarkers(
  mesh: HalfEdgeMesh,
  invariants: KnotInvariants,
): RedundantCrossingMarker[] {
  const markers: RedundantCrossingMarker[] = [];
  for (const rc of invariants.redundantCrossings) {
    if (mesh.getEdge(rc.edgeId) === undefined) {
      continue;
    }
    const [a, b] = mesh.getEdgeEndpoints(rc.edgeId);
    markers.push({
      edgeId: rc.edgeId,
      move: rc.move,
      a: { x: a.x, y: a.y },
      b: { x: b.x, y: b.y },
      midpoint: mesh.getEdgeMidpoint(rc.edgeId),
    });
  }
  return markers;
}

export interface SketchOverlayModel {
  readonly strokes: readonly (readonly Vec2[])[];
  readonly junctions: readonly Vec2[];
  /** The stroke being drawn and its symmetric copies. */
  readonly drafts: readonly (readonly Vec2[])[];
  /** Indices of the strokes a press at the pointer would erase; none for touch and pen, which do not hover. */
  readonly erased: ReadonlySet<number>;
}

export function getSketchOverlayModel(
  project: ProjectData,
  ui: Pick<UiStoreState, "sketchMode" | "symmetry">,
  transient: Pick<TransientStoreState, "sketchDraft" | "pointerWorld" | "lastPointerType" | "camera">,
): SketchOverlayModel {
  const sketch = readProjectSketch(project) ?? [];
  const strokes = sketch.map(({ points }) => points);
  const ends = strokes.flatMap((points) => [points[0]!, points.at(-1)!]);
  const draft = transient.sketchDraft?.points;
  return {
    strokes,
    junctions: [...new Map(ends.map((p) => [`${p.x},${p.y}`, p])).values()],
    drafts: draft ? getSymmetryTransforms(ui.symmetry).map((t) => draft.map(t.apply)) : [],
    erased:
      ui.sketchMode === "erase" && !isDirectInput(transient.lastPointerType) && transient.pointerWorld !== null
        ? findErasedStrokes(sketch, transient.pointerWorld, ui.symmetry, SKETCH_ERASE_RADIUS_PX / transient.camera.zoom)
        : new Set(),
  };
}
