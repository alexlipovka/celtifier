import {
  buildKnotGeometry,
  getActiveLayer,
  getEditedKnotLayer,
  maxWidthScale,
  needsDrawnJoin,
  plainLineJoin,
  resolveRibbonStrokeStyle,
  solveKnot,
} from "../../core/index.ts";
import type {
  ImageLayer,
  BoundingBox,
  CornerStyle,
  HalfEdgeMesh,
  KnotFabricationResult,
  KnotGeometry,
  KnotInvariants,
  LinkOverlap,
  ProjectData,
  RibbonParams,
  RibbonPinch,
  RibbonStrokeStyle,
  Vec2,
  VertexCornerStyle,
} from "../../core/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import type { ImageAsset } from "../../editor/imageAssetStore.ts";
import { KnotPipeline, getPassSpots } from "../../editor/pipeline.ts";
import type { DerivedKnotState } from "../../editor/pipeline.ts";
import { resolveStrandColors, resolveUiCanvasColors } from "../../editor/theme.ts";
import type { ResolvedCanvasColors, ResolvedTheme } from "../../editor/theme.ts";
import { canMergeInto, getStagedZoneLayer, getZoneOutlines } from "../../editor/tools/zoneStaging.ts";
import { findZoneCornerAt, findZoneToOpen, getZoneCorners, getZoneSymmetry } from "../../editor/tools/zoneDrawing.ts";
import type { AppliedZone } from "../../editor/projectZones.ts";
import type { ZoneCorner } from "../../editor/tools/zoneDrawing.ts";
import { readProjectZones, withoutProjectZone } from "../../editor/projectZones.ts";
import { getCoonsDraftPreview, getCoonsHandlePoints } from "../../editor/tools/coonsStaging.ts";
import { getImageCorners, getImageRotateGrip } from "../../editor/tools/imageTransform.ts";
import { getSymmetryGizmoHandles } from "../../editor/tools/symmetryGizmo.ts";
import type { SymmetryConfig } from "../../editor/tools/symmetry.ts";
import { getStampError, getStampFrame, getStampGhost, getStampSeams } from "../../editor/tools/stampStaging.ts";
import { getVisibleWidthPinch, isDirectInput, isStaging, isZoneStaged } from "../../editor/transientStore.ts";
import type {
  CameraState,
  CoonsDraftState,
  ZoneDraftState,
  MarqueeState,
  PointerKind,
  StampDraftState,
  TransientStoreState,
  ZoneOutlineState,
} from "../../editor/transientStore.ts";
import { getPaintTarget, isLayerMeshShown } from "../../editor/uiStore.ts";
import type { UiStoreState } from "../../editor/uiStore.ts";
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
} from "./overlays.ts";
import type { SketchOverlayModel, TurnHandleMarker } from "./overlays.ts";
import { Canvas2DPathCache, buildInterlacedKnotPaths, buildKnotPaths } from "./pathCache.ts";
import type { CachedKnotPaths, InterlacedKnotPaths } from "./pathCache.ts";
import { planKnotRibbonStrokes } from "./ribbonPlan.ts";
import type { RibbonStrokeOp } from "./ribbonPlan.ts";

/** How strongly the design is veiled while something replaces it on the canvas. */
const STAGING_DIM_ALPHA = 0.72;
const STALE_PREVIEW_ALPHA = 0.4;
const ZONE_CORNER_HOVER_PX = 12;
const INVALID_COLOR = "#ef4444";
const PINCH_COLOR = "#ef4444";
const INVALID_FILL = "rgba(239, 68, 68, 0.16)";
const DELETE_FACE_FILL = "rgba(239, 68, 68, 0.28)";
const VALID_DRAW_COLOR = "#0ea5e9";
const VALID_DRAW_FILL = "rgba(14, 165, 233, 0.14)";
const ZONE_FILL = "rgba(14, 165, 233, 0.34)";
const ZONE_HOVER_FILL = "rgba(14, 165, 233, 0.3)";
const ZONE_EMPTY_COLOR = "#64748b";
const ZONE_PICK_COLOR = "#f59e0b";
const ZONE_PICK_FILL = "rgba(245, 158, 11, 0.6)";
const ZONE_TARGET_FILL = "rgba(245, 158, 11, 0.2)";

/** Fades the meshes of the layers that are not being edited. */
const OTHER_MESH_ALPHA = 0.4;

interface MeshOverlayPalette {
  readonly boundaryEdge: string;
  readonly cutBoundaryEdge: string;
  readonly crossEdge: string;
  readonly flippedCrossEdge: string;
  readonly wallEdge: string;
  readonly straightEdge: string;
  readonly seamBand: string;
  readonly vertexFill: string;
  readonly vertexStroke: string;
  readonly vertexHighlightFill: string;
  readonly edgeHover: string;
  readonly cornerOverride: string;
  readonly fabricationOutline: string;
  readonly symmetryAxis: string;
  readonly gizmo: string;
  readonly coonsGrid: string;
  readonly coonsTether: string;
  readonly taitVertexFill: string;
  readonly taitVertexStroke: string;
  readonly taitLeftEdge: string;
  readonly taitRightEdge: string;
  readonly redundantR1: string;
  readonly redundantR2: string;
}

function getMeshOverlayPalette(theme: ResolvedTheme): MeshOverlayPalette {
  if (theme === "dark") {
    return {
      boundaryEdge: "rgba(148, 163, 184, 0.45)",
      cutBoundaryEdge: "#fb7185",
      crossEdge: "rgba(148, 163, 184, 0.28)",
      flippedCrossEdge: "#f472b6",
      wallEdge: "#fbbf24",
      straightEdge: "#38bdf8",
      seamBand: "#4d7c0f",
      vertexFill: "#0f172a",
      vertexStroke: "#94a3b8",
      vertexHighlightFill: "#38bdf8",
      edgeHover: "#f43f5e",
      cornerOverride: "#e879f9",
      fabricationOutline: "#10b981",
      symmetryAxis: "rgba(167, 139, 250, 0.55)",
      gizmo: "#a78bfa",
      coonsGrid: "rgba(56, 189, 248, 0.7)",
      coonsTether: "rgba(148, 163, 184, 0.8)",
      taitVertexFill: "#10b981",
      taitVertexStroke: "#0f172a",
      taitLeftEdge: "#34d399",
      taitRightEdge: "#fb7185",
      redundantR1: "#f59e0b",
      redundantR2: "#ef4444",
    };
  }
  return {
    boundaryEdge: "rgba(71, 85, 105, 0.45)",
    cutBoundaryEdge: "#e11d48",
    crossEdge: "rgba(100, 116, 139, 0.32)",
    flippedCrossEdge: "#db2777",
    wallEdge: "#d97706",
    straightEdge: "#0284c7",
    seamBand: "#84cc16",
    vertexFill: "#ffffff",
    vertexStroke: "#475569",
    vertexHighlightFill: "#0284c7",
    edgeHover: "#e11d48",
    cornerOverride: "#c026d3",
    fabricationOutline: "#059669",
    symmetryAxis: "rgba(124, 58, 237, 0.45)",
    gizmo: "#7c3aed",
    coonsGrid: "rgba(2, 132, 199, 0.7)",
    coonsTether: "rgba(71, 85, 105, 0.8)",
    taitVertexFill: "#059669",
    taitVertexStroke: "#ffffff",
    taitLeftEdge: "#059669",
    taitRightEdge: "#e11d48",
    redundantR1: "#d97706",
    redundantR2: "#dc2626",
  };
}

function drawGrid(
  ctx2d: CanvasRenderingContext2D,
  camera: CameraState,
  cssWidth: number,
  cssHeight: number,
  gridSpacing: number,
  theme: ResolvedTheme,
): void {
  if (cssWidth <= 0 || cssHeight <= 0 || gridSpacing <= 0) {
    return;
  }

  let step = gridSpacing;
  while (step * camera.zoom < 6) {
    step *= 2;
  }

  const screenStep = step * camera.zoom;
  const fade = Math.min(1, Math.max(0.35, (screenStep - 4) / 12));
  const alpha = (theme === "dark" ? 0.14 : 0.15) * fade;
  const lineColor =
    theme === "dark" ? `rgba(148, 163, 184, ${alpha})` : `rgba(100, 116, 139, ${alpha})`;

  const minX = -camera.x / camera.zoom;
  const maxX = (cssWidth - camera.x) / camera.zoom;
  const minY = -camera.y / camera.zoom;
  const maxY = (cssHeight - camera.y) / camera.zoom;

  const startX = Math.floor(minX / step) * step;
  const startY = Math.floor(minY / step) * step;

  ctx2d.setLineDash([]);
  ctx2d.lineWidth = 1 / camera.zoom;
  ctx2d.strokeStyle = lineColor;
  ctx2d.beginPath();

  for (let x = startX; x <= maxX; x += step) {
    ctx2d.moveTo(x, minY);
    ctx2d.lineTo(x, maxY);
  }
  for (let y = startY; y <= maxY; y += step) {
    ctx2d.moveTo(minX, y);
    ctx2d.lineTo(maxX, y);
  }
  ctx2d.stroke();
}

function drawRibbonStrokes(
  ctx2d: CanvasRenderingContext2D,
  ops: readonly RibbonStrokeOp[],
  resolvePath: (op: RibbonStrokeOp) => Path2D | undefined,
  resolveFill: (op: RibbonStrokeOp) => Path2D | null,
  { cornerJoin, miterLimit }: RibbonStrokeStyle,
): void {
  ctx2d.setLineDash([]);
  ctx2d.lineJoin = plainLineJoin(cornerJoin);
  ctx2d.miterLimit = miterLimit;
  for (const op of ops) {
    const area = resolveFill(op);
    if (area !== null) {
      ctx2d.fillStyle = op.color;
      ctx2d.globalAlpha = op.alpha;
      ctx2d.fill(area);
      continue;
    }
    const path = resolvePath(op);
    if (path === undefined || op.width <= 0) {
      continue;
    }
    ctx2d.lineCap = op.cap;
    ctx2d.lineWidth = op.width;
    ctx2d.strokeStyle = op.color;
    ctx2d.globalAlpha = op.alpha;
    ctx2d.stroke(path);
  }
  ctx2d.globalAlpha = 1;
}

function drawStyledKnot(
  ctx2d: CanvasRenderingContext2D,
  paths: Omit<CachedKnotPaths, "geometryVersion">,
  outlinedFillPaths: readonly (Path2D | null)[] | null,
  interlaced: InterlacedKnotPaths | null,
  /** What `paths` were built from. */
  drawn: Pick<DerivedKnotState, "geometry" | "geometryVersion">,
  pathCache: Canvas2DPathCache,
  project: ProjectData,
  colors: ResolvedCanvasColors,
  highlightedStrandId: string | null,
): void {
  const stroke = resolveRibbonStrokeStyle(project.ribbonStroke);
  const { params } = drawn.geometry;
  const hasOutlines =
    needsDrawnJoin(stroke.cornerJoin, interlaced !== null) || drawn.geometry.strands.some((s) => s.segments.some((seg) => seg.taper || seg.ear));
  const { bridges } = interlaced ?? paths;
  const ops = planKnotRibbonStrokes({
    strands: paths.strands,
    rails: interlaced?.rails,
    bridges,
    strandColors: resolveStrandColors(project.style, paths.strands.length, colors),
    ribbonWidth: params.ribbonWidth,
    maxWidthScale: maxWidthScale(drawn.geometry),
    crossingGap: params.crossingGap,
    stroke,
    inkColor: colors.inkColor,
    haloColor: colors.backgroundColor,
    highlightedStrandId,
    theme: colors.resolvedTheme,
  });
  drawRibbonStrokes(
    ctx2d,
    ops,
    (op) => {
      if (op.pass === "strand") {
        if (outlinedFillPaths !== null && op.role === "fill" && !paths.strands[op.index]?.closed) {
          return outlinedFillPaths[op.index] ?? undefined;
        }
        return paths.strands[op.index]?.path;
      }
      if (op.pass === "centerline") return paths.strands[op.index]?.path;
      if (op.pass === "rail") return interlaced?.rails[op.index]?.path;
      return bridges[op.index]?.path;
    },
    (op) => {
      if (!hasOutlines || op.pass === "centerline" || op.pass === "bridgeCenterline") {
        return null;
      }
      const pass = op.pass === "halo" ? "bridge" : op.pass;
      const role = op.pass === "halo" ? "halo" : op.role!;
      return pathCache.getTaperedFill(drawn, interlaced, stroke, { pass, index: op.index, role });
    },
    stroke,
  );
}

function drawKnotRibbons(
  ctx2d: CanvasRenderingContext2D,
  pathCache: Canvas2DPathCache,
  derived: DerivedKnotState,
  ui: UiStoreState,
  transient: TransientStoreState,
  colors: ResolvedCanvasColors,
  /** False for layers that are not being edited: the pinned and hovered strand belong to the edited one. */
  canHighlight = true,
): void {
  const highlightedStrandId =
    canHighlight && ui.activeTool === "select" ? (ui.pinnedStrandId ?? transient.hoveredStrandId) : null;
  const stroke = resolveRibbonStrokeStyle(derived.project.ribbonStroke);
  const interlaced =
    stroke.ribbonStyle === "interlaced"
      ? pathCache.getInterlacedPaths(derived, stroke)
      : null;
  const outlinedFillPaths =
    stroke.ribbonStyle === "outlined" && stroke.endCap === "flat" && derived.topology.openStrandCount > 0
      ? pathCache.getOutlinedFillPaths(derived, stroke.outlineWidth)
      : null;
  drawStyledKnot(
    ctx2d,
    pathCache.getPaths(derived),
    outlinedFillPaths,
    interlaced,
    derived,
    pathCache,
    derived.project,
    colors,
    highlightedStrandId,
  );
}

function strokeSegment(ctx2d: CanvasRenderingContext2D, a: Vec2, b: Vec2): void {
  ctx2d.beginPath();
  ctx2d.moveTo(a.x, a.y);
  ctx2d.lineTo(b.x, b.y);
  ctx2d.stroke();
}

function fillStrokeCircle(ctx2d: CanvasRenderingContext2D, center: Vec2, radius: number): void {
  ctx2d.beginPath();
  ctx2d.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx2d.fill();
  ctx2d.stroke();
}

function tracePolygonGlyph(ctx2d: CanvasRenderingContext2D, c: Vec2, pts: readonly Vec2[]): void {
  ctx2d.moveTo(c.x + pts[0]!.x, c.y + pts[0]!.y);
  for (const p of pts.slice(1)) {
    ctx2d.lineTo(c.x + p.x, c.y + p.y);
  }
  ctx2d.closePath();
}

type GlyphTracer = (ctx2d: CanvasRenderingContext2D, c: Vec2, r: number) => void;

const CORNER_GLYPHS: Readonly<Record<CornerStyle | VertexCornerStyle, GlyphTracer>> = {
  round: (ctx2d, c, r) => ctx2d.arc(c.x, c.y, r, 0, Math.PI * 2),
  arc: (ctx2d, c, r) => {
    ctx2d.arc(c.x, c.y, 1.2 * r, Math.PI, Math.PI * 2);
    ctx2d.closePath();
  },
  sharp: (ctx2d, c, r) =>
    tracePolygonGlyph(ctx2d, c, [{ x: -r, y: -r }, { x: r, y: -r }, { x: r, y: r }, { x: -r, y: r }]),
  pike: (ctx2d, c, r) =>
    tracePolygonGlyph(ctx2d, c, [{ x: 0, y: -1.2 * r }, { x: 1.1 * r, y: 0.8 * r }, { x: -1.1 * r, y: 0.8 * r }]),
  pinched: (ctx2d, c, r) =>
    tracePolygonGlyph(ctx2d, c, [{ x: 0, y: -1.3 * r }, { x: r, y: 0 }, { x: 0, y: 1.3 * r }, { x: -r, y: 0 }]),
  bevel: (ctx2d, c, r) => {
    const k = 0.45 * r;
    tracePolygonGlyph(ctx2d, c, [
      { x: -k, y: -r }, { x: k, y: -r }, { x: r, y: -k }, { x: r, y: k },
      { x: k, y: r }, { x: -k, y: r }, { x: -r, y: k }, { x: -r, y: -k },
    ]);
  },
  catsEar: (ctx2d, c, r) => {
    ctx2d.arc(c.x, c.y, r, 0, Math.PI * 1.5);
    ctx2d.lineTo(c.x + r, c.y - r);
    ctx2d.closePath();
  },
};

function traceCornerGlyph(
  ctx2d: CanvasRenderingContext2D,
  style: CornerStyle | VertexCornerStyle,
  c: Vec2,
  r: number,
): void {
  ctx2d.beginPath();
  CORNER_GLYPHS[style](ctx2d, c, r);
}

/** `withGlyphs` is off in Adjust mode, where each turn's handle carries the symbol of its Bend style. */
function drawCornerIndicators(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  palette: MeshOverlayPalette,
  backgroundColor: string,
  withGlyphs: boolean,
): void {
  const markers = getCornerOverrideMarkers(mesh);
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  for (const marker of markers) {
    ctx2d.globalAlpha = 0.55;
    ctx2d.lineWidth = 4 / zoom;
    ctx2d.strokeStyle = palette.cornerOverride;
    strokeSegment(ctx2d, marker.a, marker.b);
    if (withGlyphs) {
      fillCornerGlyph(ctx2d, marker.cornerStyle, marker.mid, zoom, palette, backgroundColor);
    }
  }
}

function fillCornerGlyph(
  ctx2d: CanvasRenderingContext2D,
  style: CornerStyle | VertexCornerStyle,
  c: Vec2,
  zoom: number,
  palette: MeshOverlayPalette,
  backgroundColor: string,
): void {
  ctx2d.globalAlpha = 1;
  traceCornerGlyph(ctx2d, style, c, 5 / zoom);
  ctx2d.fillStyle = palette.cornerOverride;
  ctx2d.fill();
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = backgroundColor;
  ctx2d.stroke();
}

function drawVertexCornerIndicators(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  palette: MeshOverlayPalette,
  backgroundColor: string,
): void {
  ctx2d.setLineDash([]);
  ctx2d.lineJoin = "round";
  for (const marker of getVertexCornerOverrideMarkers(mesh)) {
    fillCornerGlyph(ctx2d, marker.cornerStyle, marker.position, zoom, palette, backgroundColor);
  }
}

function drawVertexCornerHover(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  ui: UiStoreState,
  transient: TransientStoreState,
  palette: MeshOverlayPalette,
): void {
  const vertexId = transient.hoveredVertexId;
  if (getPaintTarget(ui) !== "vertexCorner" || vertexId === null || !mesh.hasWallCornerAtVertex(vertexId)) {
    return;
  }
  const v = mesh.getVertex(vertexId);
  if (v === undefined) {
    return;
  }
  ctx2d.setLineDash([]);
  ctx2d.globalAlpha = 1;
  ctx2d.lineWidth = 2.5 / zoom;
  ctx2d.strokeStyle = palette.cornerOverride;
  ctx2d.beginPath();
  ctx2d.arc(v.x, v.y, 9 / zoom, 0, Math.PI * 2);
  ctx2d.stroke();
}

/** Handles of Adjust mode: hollow at rest, filled once moved, ringed when a press would grab them. */
function drawTurnHandles(
  ctx2d: CanvasRenderingContext2D,
  markers: readonly TurnHandleMarker[],
  zoom: number,
  pointerType: PointerKind,
  palette: MeshOverlayPalette,
  backgroundColor: string,
): void {
  const radius = (pointerType === "touch" ? 8 : 6) / zoom;
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.strokeStyle = palette.cornerOverride;
  for (const marker of markers) {
    if (!marker.isMoved && marker.snap === null) {
      continue;
    }
    // A tether to the middle of the edge shows which wall a far-off handle belongs to.
    ctx2d.globalAlpha = marker.snap === "middle" ? 1 : 0.55;
    ctx2d.lineWidth = 1.5 / zoom;
    ctx2d.setLineDash([4 / zoom, 3 / zoom]);
    strokeSegment(ctx2d, marker.edgeMid, marker.point);
  }
  ctx2d.setLineDash([]);
  ctx2d.globalAlpha = 1;
  for (const marker of markers) {
    traceCornerGlyph(ctx2d, marker.bendStyle, marker.point, radius);
    ctx2d.fillStyle = marker.isMoved ? palette.cornerOverride : backgroundColor;
    ctx2d.fill();
    ctx2d.lineWidth = (marker.isMoved ? 1.5 : 2) / zoom;
    ctx2d.strokeStyle = marker.isMoved ? backgroundColor : palette.cornerOverride;
    ctx2d.stroke();
    if (marker.isActive) {
      ctx2d.lineWidth = 2.5 / zoom;
      ctx2d.strokeStyle = palette.cornerOverride;
      ctx2d.beginPath();
      ctx2d.arc(marker.point.x, marker.point.y, radius + 5 / zoom, 0, Math.PI * 2);
      ctx2d.stroke();
    }
  }
}

/** Trace the stretch of strand that a click of the Width brush would change. */
function drawPassHover(
  ctx2d: CanvasRenderingContext2D,
  derived: DerivedKnotState,
  zoom: number,
  ui: UiStoreState,
  { hoveredPassId }: TransientStoreState,
  palette: MeshOverlayPalette,
): void {
  if (getPaintTarget(ui) !== "width" || hoveredPassId === null) {
    return;
  }
  const spot = getPassSpots(derived).find(({ id }) => id === hoveredPassId);
  if (spot === undefined) {
    return;
  }
  ctx2d.setLineDash([]);
  ctx2d.globalAlpha = 1;
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 3 / zoom;
  ctx2d.strokeStyle = palette.cornerOverride;
  drawPolyline(ctx2d, spot.centerline);
}

function drawSymmetryAxes(
  ctx2d: CanvasRenderingContext2D,
  config: SymmetryConfig,
  bounds: BoundingBox,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  const lines = getSymmetryOverlayLines(config, bounds);
  ctx2d.lineCap = "butt";
  ctx2d.lineWidth = 1.25 / zoom;
  ctx2d.strokeStyle = palette.symmetryAxis;
  for (const line of lines) {
    ctx2d.setLineDash(line.kind === "mirror" ? [8 / zoom, 6 / zoom] : [2 / zoom, 5 / zoom]);
    strokeSegment(ctx2d, line.from, line.to);
  }
  ctx2d.setLineDash([]);
}

function drawSymmetryGizmo(
  ctx2d: CanvasRenderingContext2D,
  config: SymmetryConfig,
  camera: CameraState,
  activeKind: "origin" | "angle" | null,
  palette: MeshOverlayPalette,
): void {
  const handles = getSymmetryGizmoHandles(config, camera);
  if (handles === null) {
    return;
  }
  const zoom = camera.zoom;
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = palette.gizmo;
  strokeSegment(ctx2d, handles.origin, handles.angleHandle);

  ctx2d.fillStyle = activeKind === "origin" ? palette.gizmo : palette.vertexFill;
  fillStrokeCircle(ctx2d, handles.origin, 7 / zoom);
  ctx2d.fillStyle = activeKind === "angle" ? palette.gizmo : palette.vertexFill;
  fillStrokeCircle(ctx2d, handles.angleHandle, 5.5 / zoom);
}

function drawPolyline(ctx2d: CanvasRenderingContext2D, pts: readonly Vec2[]): void {
  const first = pts[0];
  if (!first) {
    return;
  }
  ctx2d.beginPath();
  ctx2d.moveTo(first.x, first.y);
  for (const p of pts.slice(1)) {
    ctx2d.lineTo(p.x, p.y);
  }
  ctx2d.stroke();
}

function drawVeil(ctx2d: CanvasRenderingContext2D, bounds: BoundingBox, color: string, alpha: number): void {
  ctx2d.globalAlpha = alpha;
  ctx2d.fillStyle = color;
  ctx2d.fillRect(bounds.minX, bounds.minY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  ctx2d.globalAlpha = 1;
}

/** The zones of `draft` over their picture: tinted where they are woven, dashed where they stay empty. */
function drawZones(ctx2d: CanvasRenderingContext2D, draft: ZoneDraftState, layer: ImageLayer, zoom: number): void {
  const { zones, pickedZone, hoveredZone, isMerging } = draft;
  const outlines = getZoneOutlines(zones);
  const drawZone = (zone: number, fill: string | null, stroke: string, width: number, isDashed: boolean): void => {
    ctx2d.save();
    ctx2d.translate(layer.x, layer.y);
    ctx2d.rotate(layer.rotation);
    ctx2d.scale(layer.width, layer.height);
    ctx2d.translate(-0.5, -0.5);
    ctx2d.beginPath();
    for (const loop of outlines[zone]!) {
      tracePolygon(ctx2d, loop);
    }
    // The path keeps its place, while line widths and dashes go back to world units.
    ctx2d.restore();
    if (fill !== null) {
      ctx2d.fillStyle = fill;
      ctx2d.fill("evenodd");
    }
    ctx2d.setLineDash(isDashed ? [6 / zoom, 5 / zoom] : []);
    ctx2d.lineWidth = width / zoom;
    ctx2d.strokeStyle = stroke;
    ctx2d.stroke();
  };

  const shown = outlines.flatMap((_, zone) => (zones.transparent[zone] ? [] : [zone]));
  for (const zone of shown) {
    const isWoven = zones.woven[zone]!;
    // While a zone waits to be merged, only it and the ones it can go into are tinted.
    drawZone(zone, isWoven && pickedZone === null ? ZONE_FILL : null, isWoven ? VALID_DRAW_COLOR : ZONE_EMPTY_COLOR, 1.5, !isWoven);
  }
  const targets = shown.filter((zone) => canMergeInto(draft, zone));
  for (const zone of targets) {
    drawZone(zone, ZONE_TARGET_FILL, ZONE_PICK_COLOR, 2, false);
  }
  if (hoveredZone !== null && hoveredZone !== pickedZone) {
    const isTarget = targets.includes(hoveredZone);
    drawZone(hoveredZone, isMerging ? ZONE_TARGET_FILL : ZONE_HOVER_FILL, isTarget ? ZONE_PICK_COLOR : VALID_DRAW_COLOR, 3, false);
  }
  if (pickedZone !== null) {
    drawZone(pickedZone, ZONE_PICK_FILL, ZONE_PICK_COLOR, 3.5, false);
  }
  ctx2d.setLineDash([]);
}

interface StagedPreview {
  readonly paths: Omit<CachedKnotPaths, "geometryVersion">;
  readonly interlaced: InterlacedKnotPaths | null;
  readonly geometry: KnotGeometry;
  readonly pathCache: Canvas2DPathCache;
}

function drawStagedPreview(
  ctx2d: CanvasRenderingContext2D,
  { paths, interlaced, geometry, pathCache }: StagedPreview,
  project: ProjectData,
  colors: ResolvedCanvasColors,
): void {
  drawStyledKnot(ctx2d, paths, null, interlaced, { geometry, geometryVersion: 0 }, pathCache, project, colors, null);
}

/** A zone being outlined: its area, its knot once woven, its rings and the one still open. */
function drawZoneOutline(
  ctx2d: CanvasRenderingContext2D,
  { rings, corners, cursor, isClosing, areas, isWeaving }: ZoneOutlineState,
  preview: StagedPreview | null,
  project: ProjectData,
  colors: ResolvedCanvasColors,
  zoom: number,
): void {
  ctx2d.beginPath();
  for (const { outer, holes } of areas) {
    tracePolygon(ctx2d, outer);
    for (const hole of holes) {
      tracePolygon(ctx2d, hole);
    }
  }
  ctx2d.fillStyle = VALID_DRAW_FILL;
  ctx2d.fill("evenodd");
  if (preview !== null) {
    ctx2d.globalAlpha = isWeaving ? STALE_PREVIEW_ALPHA : 1;
    drawStagedPreview(ctx2d, preview, project, colors);
    ctx2d.globalAlpha = 1;
  }

  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  ctx2d.beginPath();
  for (const ring of rings) {
    tracePolygon(ctx2d, ring);
  }
  ctx2d.stroke();

  ctx2d.lineWidth = 2 / zoom;
  if (corners.length >= 2) {
    drawPolyline(ctx2d, corners);
  }
  if (corners.length > 0 && cursor !== null) {
    ctx2d.setLineDash([5 / zoom, 4 / zoom]);
    strokeSegment(ctx2d, corners.at(-1)!, cursor);
    ctx2d.setLineDash([]);
  }
  ctx2d.fillStyle = VALID_DRAW_COLOR;
  for (const corner of corners) {
    ctx2d.beginPath();
    ctx2d.arc(corner.x, corner.y, 4.5 / zoom, 0, Math.PI * 2);
    ctx2d.fill();
  }
  if (cursor !== null) {
    ctx2d.beginPath();
    ctx2d.arc(cursor.x, cursor.y, (isClosing ? 10 : 3) / zoom, 0, Math.PI * 2);
    ctx2d.stroke();
  }
}

/** Outlines of the zones in the knot; `open` is the one that a press would open. */
function drawAppliedZones(ctx2d: CanvasRenderingContext2D, zones: readonly AppliedZone[], open: AppliedZone | null, zoom: number): void {
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  ctx2d.setLineDash([]);
  for (const zone of zones) {
    ctx2d.beginPath();
    for (const ring of zone.rings) {
      tracePolygon(ctx2d, ring);
    }
    if (zone === open) {
      ctx2d.fillStyle = VALID_DRAW_FILL;
      ctx2d.fill("evenodd");
    }
    ctx2d.globalAlpha = zone === open ? 1 : 0.5;
    ctx2d.lineWidth = (zone === open ? 2 : 1) / zoom;
    ctx2d.stroke();
    ctx2d.globalAlpha = 1;
  }
}

function drawZoneCorners(
  ctx2d: CanvasRenderingContext2D,
  corners: readonly ZoneCorner[],
  hovered: Vec2 | null,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  ctx2d.setLineDash([]);
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  for (const { position } of corners) {
    const isHovered = position === hovered;
    const half = (isHovered ? 6 : 4.5) / zoom;
    ctx2d.fillStyle = isHovered ? VALID_DRAW_COLOR : palette.vertexFill;
    ctx2d.fillRect(position.x - half, position.y - half, 2 * half, 2 * half);
    ctx2d.strokeRect(position.x - half, position.y - half, 2 * half, 2 * half);
  }
}

function drawCoonsStaging(
  ctx2d: CanvasRenderingContext2D,
  draft: CoonsDraftState,
  preview: StagedPreview | null,
  derived: DerivedKnotState,
  bounds: BoundingBox,
  zoom: number,
  colors: ResolvedCanvasColors,
  palette: MeshOverlayPalette,
): void {
  drawVeil(ctx2d, bounds, colors.backgroundColor, STAGING_DIM_ALPHA);

  if (preview !== null) {
    drawStagedPreview(ctx2d, preview, derived.project, colors);
  }

  const model = getCoonsOverlayModel(getCoonsDraftPreview(draft), draft.controls);
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 1 / zoom;
  ctx2d.strokeStyle = palette.coonsGrid;
  for (const line of model.gridLines) {
    drawPolyline(ctx2d, line);
  }

  for (const cell of model.invalidCells) {
    drawPolygonPath(ctx2d, cell);
    ctx2d.fillStyle = INVALID_FILL;
    ctx2d.fill();
    ctx2d.lineWidth = 2 / zoom;
    ctx2d.strokeStyle = INVALID_COLOR;
    ctx2d.stroke();
  }

  ctx2d.setLineDash([3 / zoom, 3 / zoom]);
  ctx2d.lineWidth = 1 / zoom;
  ctx2d.strokeStyle = palette.coonsTether;
  for (const [corner, handle] of model.tethers) {
    strokeSegment(ctx2d, corner, handle);
  }
  ctx2d.setLineDash([]);

  const active = draft.activeHandle;
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  for (const { ref, position } of getCoonsHandlePoints(draft.controls)) {
    const isActive =
      active !== null &&
      active.kind === ref.kind &&
      (ref.kind === "corner"
        ? active.kind === "corner" && active.index === ref.index
        : active.kind === "handle" && active.side === ref.side && active.index === ref.index);
    const isCorner = ref.kind === "corner";
    ctx2d.fillStyle = isActive || isCorner ? VALID_DRAW_COLOR : palette.vertexFill;
    fillStrokeCircle(ctx2d, position, (isCorner ? 6 : 4.5) / zoom);
  }
}

function strokeSegments(ctx2d: CanvasRenderingContext2D, segments: readonly (readonly [Vec2, Vec2])[]): void {
  ctx2d.beginPath();
  for (const [a, b] of segments) {
    ctx2d.moveTo(a.x, a.y);
    ctx2d.lineTo(b.x, b.y);
  }
  ctx2d.stroke();
}

function drawStampStaging(
  ctx2d: CanvasRenderingContext2D,
  draft: StampDraftState,
  target: ProjectData,
  camera: CameraState,
  palette: MeshOverlayPalette,
): void {
  const { zoom } = camera;
  const valid = getStampError(draft, target) === null;
  const color = valid ? VALID_DRAW_COLOR : INVALID_COLOR;
  const ghost = getStampGhost(draft);

  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.strokeStyle = color;
  ctx2d.beginPath();
  for (const face of ghost.faces) {
    tracePolygon(ctx2d, face);
  }
  ctx2d.fillStyle = valid ? VALID_DRAW_FILL : INVALID_FILL;
  ctx2d.fill();
  ctx2d.globalAlpha = 0.5;
  ctx2d.lineWidth = 1 / zoom;
  ctx2d.stroke();
  ctx2d.globalAlpha = 1;
  ctx2d.lineWidth = 2 / zoom;
  strokeSegments(ctx2d, ghost.boundary);

  if (valid) {
    ctx2d.lineWidth = 7 / zoom;
    ctx2d.strokeStyle = palette.seamBand;
    for (const { a, b } of getStampSeams(draft, target)) {
      strokeSegment(ctx2d, a, b);
    }
  }

  const frame = getStampFrame(draft, camera);
  ctx2d.lineWidth = 1 / zoom;
  ctx2d.strokeStyle = palette.coonsTether;
  ctx2d.setLineDash([4 / zoom, 4 / zoom]);
  drawPolygonPath(ctx2d, frame.corners);
  ctx2d.stroke();
  ctx2d.setLineDash([]);
  strokeSegment(ctx2d, frame.rotateAnchor, frame.rotateHandle);

  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.strokeStyle = color;
  for (const [kind, position] of [["rotate", frame.rotateHandle], ["scale", frame.scaleHandle]] as const) {
    ctx2d.fillStyle = draft.drag?.kind === kind ? color : palette.vertexFill;
    fillStrokeCircle(ctx2d, position, 6 / zoom);
  }
}

function drawExtrudePreview(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  transient: TransientStoreState,
  symmetry: SymmetryConfig,
): void {
  const draft = transient.extrudeDraft;
  if (draft === null) {
    return;
  }
  const preview = getExtrudePreview(mesh, draft, symmetry);
  if (preview === null) {
    return;
  }
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 2 / zoom;
  ctx2d.fillStyle = preview.valid ? VALID_DRAW_FILL : INVALID_FILL;
  ctx2d.strokeStyle = preview.valid ? VALID_DRAW_COLOR : INVALID_COLOR;
  for (const quad of [preview.quad, ...preview.copies]) {
    drawPolygonPath(ctx2d, quad);
    ctx2d.fill();
    ctx2d.setLineDash(quad === preview.quad ? [] : [6 / zoom, 4 / zoom]);
    ctx2d.stroke();
  }
  ctx2d.setLineDash([]);

  for (const p of preview.weldPoints) {
    ctx2d.beginPath();
    ctx2d.arc(p.x, p.y, 9 / zoom, 0, Math.PI * 2);
    ctx2d.lineWidth = 2 / zoom;
    ctx2d.strokeStyle = VALID_DRAW_COLOR;
    ctx2d.stroke();
  }
}

function drawFabricationOutlines(
  ctx2d: CanvasRenderingContext2D,
  fabrication: KnotFabricationResult,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  let hasLoop = false;
  ctx2d.beginPath();
  for (const strand of fabrication.strands) {
    for (const loop of strand.hairlineLoops) {
      if (loop.length < 2) {
        continue;
      }
      hasLoop = true;
      ctx2d.moveTo(loop[0]!.x, loop[0]!.y);
      for (let i = 1; i < loop.length; i++) {
        ctx2d.lineTo(loop[i]!.x, loop[i]!.y);
      }
      ctx2d.closePath();
    }
  }
  if (!hasLoop) {
    return;
  }
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 1.25 / zoom;
  ctx2d.strokeStyle = palette.fabricationOutline;
  ctx2d.stroke();
}

function drawTaitGraphOverlay(
  ctx2d: CanvasRenderingContext2D,
  invariants: KnotInvariants,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  const model = getTaitGraphOverlayModel(invariants);
  if (model.vertices.length === 0 && model.edges.length === 0) {
    return;
  }

  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 2 / zoom;

  for (const edge of model.edges) {
    ctx2d.setLineDash(edge.chirality === "right" ? [5 / zoom, 4 / zoom] : []);
    ctx2d.strokeStyle = edge.chirality === "left" ? palette.taitLeftEdge : palette.taitRightEdge;
    ctx2d.beginPath();

    if (edge.isSelfLoop) {
      const p = edge.from;
      const m = edge.midpoint;
      const dx = m.x - p.x;
      const dy = m.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-6) {
        const r = 10 / zoom;
        ctx2d.arc(p.x + r, p.y, r, 0, Math.PI * 2);
      } else {
        const nx = -dy / d;
        const ny = dx / d;
        const spread = Math.max(0.6 * d, 10 / zoom);
        const ax = p.x + (4 / 3) * dx;
        const ay = p.y + (4 / 3) * dy;
        ctx2d.moveTo(p.x, p.y);
        ctx2d.bezierCurveTo(
          ax + nx * spread,
          ay + ny * spread,
          ax - nx * spread,
          ay - ny * spread,
          p.x,
          p.y,
        );
      }
    } else {
      const cpX = 2 * edge.midpoint.x - (edge.from.x + edge.to.x) / 2;
      const cpY = 2 * edge.midpoint.y - (edge.from.y + edge.to.y) / 2;
      ctx2d.moveTo(edge.from.x, edge.from.y);
      ctx2d.quadraticCurveTo(cpX, cpY, edge.to.x, edge.to.y);
    }
    ctx2d.stroke();
  }

  ctx2d.setLineDash([]);
  ctx2d.lineWidth = 1.75 / zoom;
  ctx2d.fillStyle = palette.taitVertexFill;
  ctx2d.strokeStyle = palette.taitVertexStroke;
  for (const vertex of model.vertices) {
    fillStrokeCircle(ctx2d, vertex.position, 5 / zoom);
  }
}

function drawRedundantCrossingsOverlay(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  invariants: KnotInvariants,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  const markers = getRedundantCrossingMarkers(mesh, invariants);
  if (markers.length === 0) {
    return;
  }

  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";

  for (const marker of markers) {
    const color = marker.move === "R1" ? palette.redundantR1 : palette.redundantR2;
    ctx2d.lineWidth = 4 / zoom;
    ctx2d.strokeStyle = color;
    strokeSegment(ctx2d, marker.a, marker.b);

    if (marker.move === "R1") {
      ctx2d.lineWidth = 2.25 / zoom;
      ctx2d.beginPath();
      ctx2d.arc(marker.midpoint.x, marker.midpoint.y, 7.5 / zoom, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.fillStyle = color;
      ctx2d.beginPath();
      ctx2d.arc(marker.midpoint.x, marker.midpoint.y, 2.5 / zoom, 0, Math.PI * 2);
      ctx2d.fill();
    } else {
      ctx2d.lineWidth = 2 / zoom;
      ctx2d.beginPath();
      ctx2d.arc(marker.midpoint.x, marker.midpoint.y, 9 / zoom, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.beginPath();
      ctx2d.arc(marker.midpoint.x, marker.midpoint.y, 5 / zoom, 0, Math.PI * 2);
      ctx2d.stroke();
    }
  }
}

/** Ring the spot that limits the ribbon width, with a line across the gap; outlined to show on any ribbon colour. */
function drawWidthPinch(
  ctx2d: CanvasRenderingContext2D,
  { point, between: [from, to] }: RibbonPinch,
  zoom: number,
  backgroundColor: string,
): void {
  const reach = Math.max(Math.hypot(from.x - point.x, from.y - point.y), Math.hypot(to.x - point.x, to.y - point.y));
  const radius = Math.max(reach + 4 / zoom, 12 / zoom);
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.globalAlpha = 1;
  for (const [color, widthPx] of [[backgroundColor, 6], [PINCH_COLOR, 2.5]] as const) {
    ctx2d.strokeStyle = color;
    ctx2d.lineWidth = widthPx / zoom;
    strokeSegment(ctx2d, from, to);
    ctx2d.beginPath();
    ctx2d.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx2d.stroke();
  }
}

function drawLinkOverlaps(
  ctx2d: CanvasRenderingContext2D,
  overlaps: readonly LinkOverlap[],
  zoom: number,
  backgroundColor: string,
): void {
  ctx2d.setLineDash([]);
  ctx2d.globalAlpha = 1;
  for (const { point } of overlaps) {
    for (const [color, widthPx] of [[backgroundColor, 6], [PINCH_COLOR, 2.5]] as const) {
      ctx2d.strokeStyle = color;
      ctx2d.lineWidth = widthPx / zoom;
      ctx2d.beginPath();
      ctx2d.arc(point.x, point.y, 12 / zoom, 0, Math.PI * 2);
      ctx2d.stroke();
    }
  }
}

/** The edge picked first in Link mode, with a line to the pointer. */
function drawLinkDraft(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  { linkStart, pointerWorld }: Pick<TransientStoreState, "linkStart" | "pointerWorld">,
): void {
  const edge = linkStart && mesh.findEdgeBetween(...linkStart);
  if (!edge) {
    return;
  }
  const [a, b] = mesh.getEdgeEndpoints(edge.id);
  ctx2d.lineCap = "round";
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  ctx2d.setLineDash([]);
  ctx2d.lineWidth = 5 / zoom;
  strokeSegment(ctx2d, a, b);
  if (pointerWorld !== null) {
    ctx2d.setLineDash([6 / zoom, 5 / zoom]);
    ctx2d.lineWidth = 2 / zoom;
    strokeSegment(ctx2d, mesh.getEdgeMidpoint(edge.id), pointerWorld);
    ctx2d.setLineDash([]);
  }
}

function drawMeshOverlay(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  /** Hover, drag and selection to highlight; null for a layer that is not being edited. */
  transient: TransientStoreState | null,
  palette: MeshOverlayPalette,
): void {
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";

  for (const edge of mesh.getEdges()) {
    const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
    const isBoundary = mesh.isBoundaryEdge(edge.id);

    ctx2d.beginPath();
    ctx2d.moveTo(v0.x, v0.y);
    ctx2d.lineTo(v1.x, v1.y);

    if (edge.seam) {
      ctx2d.setLineDash([]);
      ctx2d.lineWidth = 7 / zoom;
      ctx2d.strokeStyle = palette.seamBand;
      ctx2d.stroke();
    }

    if (isBoundary && edge.cut) {
      ctx2d.setLineDash([4 / zoom, 3 / zoom]);
      ctx2d.lineWidth = 2.25 / zoom;
      ctx2d.strokeStyle = palette.cutBoundaryEdge;
      ctx2d.stroke();

      const dx = v1.x - v0.x;
      const dy = v1.y - v0.y;
      const edgeLen = Math.hypot(dx, dy);
      if (edgeLen > 1e-9) {
        const mx = (v0.x + v1.x) / 2;
        const my = (v0.y + v1.y) / 2;
        const nx = (-dy / edgeLen) * (5 / zoom);
        const ny = (dx / edgeLen) * (5 / zoom);
        ctx2d.beginPath();
        ctx2d.setLineDash([]);
        ctx2d.moveTo(mx - nx, my - ny);
        ctx2d.lineTo(mx + nx, my + ny);
        ctx2d.stroke();
      }
      continue;
    } else if (isBoundary) {
      ctx2d.setLineDash([4 / zoom, 4 / zoom]);
      ctx2d.lineWidth = 1.25 / zoom;
      ctx2d.strokeStyle = palette.boundaryEdge;
    } else if (edge.state === "wall") {
      ctx2d.setLineDash([]);
      ctx2d.lineWidth = 2.75 / zoom;
      ctx2d.strokeStyle = palette.wallEdge;
    } else if (edge.state === "straight") {
      ctx2d.setLineDash([2 / zoom, 3 / zoom]);
      ctx2d.lineWidth = 2 / zoom;
      ctx2d.strokeStyle = palette.straightEdge;
    } else if (edge.chirality === "right") {
      ctx2d.setLineDash([5 / zoom, 4 / zoom]);
      ctx2d.lineWidth = 1.75 / zoom;
      ctx2d.strokeStyle = palette.flippedCrossEdge;
    } else {
      ctx2d.setLineDash([]);
      ctx2d.lineWidth = 1 / zoom;
      ctx2d.strokeStyle = palette.crossEdge;
    }
    ctx2d.stroke();
  }

  ctx2d.setLineDash([]);

  const drag = transient?.vertexDrag ?? null;
  const activeVertexId = drag !== null ? (drag.mergeTargetId ?? drag.vertexId) : (transient?.hoveredVertexId ?? null);
  const selected = new Set(transient?.selectedVertexIds);
  for (const v of mesh.getVertices()) {
    const highlighted = activeVertexId === v.id || selected.has(v.id);
    const radius = (highlighted ? 6 : 4) / zoom;
    ctx2d.beginPath();
    ctx2d.arc(v.x, v.y, radius, 0, Math.PI * 2);
    ctx2d.fillStyle = highlighted ? palette.vertexHighlightFill : palette.vertexFill;
    ctx2d.fill();
    ctx2d.lineWidth = 1.5 / zoom;
    ctx2d.strokeStyle = palette.vertexStroke;
    ctx2d.stroke();
  }
}

function drawPolygonPath(ctx2d: CanvasRenderingContext2D, pts: readonly Vec2[]): void {
  ctx2d.beginPath();
  tracePolygon(ctx2d, pts);
}

/** Add `pts` to the current path as a closed polygon. */
function tracePolygon(ctx2d: CanvasRenderingContext2D, pts: readonly Vec2[]): void {
  const first = pts[0];
  if (!first) {
    return;
  }
  ctx2d.moveTo(first.x, first.y);
  for (let i = 1; i < pts.length; i++) {
    const pt = pts[i]!;
    ctx2d.lineTo(pt.x, pt.y);
  }
  ctx2d.closePath();
}

function drawDrawPreview(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  transient: TransientStoreState,
): void {
  const draft = transient.drawDraft;
  const points = draft.points;
  const cursorPos = draft.cursorPos;

  if (points.length > 0) {
    const hasPolygonPreview = points.length >= 2 && cursorPos !== null;
    const isInvalid = hasPolygonPreview ? !draft.previewValid : draft.previewError !== null;
    const strokeColor = isInvalid ? INVALID_COLOR : VALID_DRAW_COLOR;
    const fillColor = isInvalid ? INVALID_FILL : VALID_DRAW_FILL;

    const previewPts: Vec2[] = points.map((p) => p.position);
    if (cursorPos !== null) {
      const first = points[0]!.position;
      if (cursorPos.x !== first.x || cursorPos.y !== first.y || points.length < 3) {
        previewPts.push(cursorPos);
      }
    }

    if (previewPts.length >= 3) {
      drawPolygonPath(ctx2d, previewPts);
      ctx2d.fillStyle = fillColor;
      ctx2d.fill();
    }

    // Placed edges
    ctx2d.setLineDash([]);
    ctx2d.lineWidth = 2 / zoom;
    ctx2d.strokeStyle = strokeColor;
    if (points.length >= 2) {
      ctx2d.beginPath();
      ctx2d.moveTo(points[0]!.position.x, points[0]!.position.y);
      for (let i = 1; i < points.length; i++) {
        ctx2d.lineTo(points[i]!.position.x, points[i]!.position.y);
      }
      ctx2d.stroke();
    }

    // Rubber-band edges to cursorPos (and closing edge back to start)
    if (cursorPos !== null) {
      const lastPt = points[points.length - 1]!.position;
      const firstPt = points[0]!.position;
      ctx2d.setLineDash([5 / zoom, 4 / zoom]);
      ctx2d.beginPath();
      ctx2d.moveTo(lastPt.x, lastPt.y);
      ctx2d.lineTo(cursorPos.x, cursorPos.y);
      if (points.length >= 2) {
        ctx2d.lineTo(firstPt.x, firstPt.y);
      }
      ctx2d.stroke();
      ctx2d.setLineDash([]);
    }

    // Placed vertices
    for (const pt of points) {
      ctx2d.beginPath();
      ctx2d.arc(pt.position.x, pt.position.y, 4.5 / zoom, 0, Math.PI * 2);
      ctx2d.fillStyle = strokeColor;
      ctx2d.fill();
    }
  }

  const marker = getSnapMarkerSize(transient.lastPointerType);

  // Vertex snap ring
  if (draft.snapTargetVertexId !== null) {
    const snapVertex = mesh.getVertex(draft.snapTargetVertexId);
    const snapPos =
      snapVertex ??
      (points[0]?.snappedVertexId === draft.snapTargetVertexId ? points[0].position : null);
    if (snapPos !== null) {
      ctx2d.setLineDash([]);
      ctx2d.beginPath();
      ctx2d.arc(snapPos.x, snapPos.y, marker.ringRadiusPx / zoom, 0, Math.PI * 2);
      ctx2d.lineWidth = marker.lineWidthPx / zoom;
      ctx2d.strokeStyle = VALID_DRAW_COLOR;
      ctx2d.stroke();
    }
  }

  // Grid snap crosshair
  if (draft.snappedToGrid && cursorPos !== null) {
    const arm = marker.crossArmPx / zoom;
    ctx2d.setLineDash([]);
    ctx2d.lineWidth = (marker.lineWidthPx - 0.5) / zoom;
    ctx2d.strokeStyle = VALID_DRAW_COLOR;
    ctx2d.beginPath();
    ctx2d.moveTo(cursorPos.x - arm, cursorPos.y);
    ctx2d.lineTo(cursorPos.x + arm, cursorPos.y);
    ctx2d.moveTo(cursorPos.x, cursorPos.y - arm);
    ctx2d.lineTo(cursorPos.x, cursorPos.y + arm);
    ctx2d.stroke();
  }
}

function drawToolOverlays(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  ui: UiStoreState,
  transient: TransientStoreState,
  palette: MeshOverlayPalette,
): void {
  if (transient.hoveredEdgeId !== null) {
    const edge = mesh.getEdge(transient.hoveredEdgeId);
    if (edge !== undefined) {
      const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
      ctx2d.setLineDash([]);
      ctx2d.lineCap = "round";
      ctx2d.lineWidth = 5 / zoom;
      ctx2d.strokeStyle = ui.activeTool === "extrude" ? VALID_DRAW_COLOR : palette.edgeHover;
      ctx2d.beginPath();
      ctx2d.moveTo(v0.x, v0.y);
      ctx2d.lineTo(v1.x, v1.y);
      ctx2d.stroke();
    }
  }

  // Delete Face hover fill
  if (transient.hoveredFaceId !== null) {
    const face = mesh.getFace(transient.hoveredFaceId);
    if (face !== undefined) {
      const pts = mesh.getFaceVertices(face.id);
      drawPolygonPath(ctx2d, pts);
      ctx2d.fillStyle = DELETE_FACE_FILL;
      ctx2d.fill();
      ctx2d.setLineDash([]);
      ctx2d.lineWidth = 2 / zoom;
      ctx2d.strokeStyle = INVALID_COLOR;
      ctx2d.stroke();
    }
  }

  // Select invalid drag ghost
  const invalidGhost = transient.vertexDrag?.invalidGhostPos ?? null;
  if (transient.vertexDrag !== null && invalidGhost !== null) {
    const draggedVertex = mesh.getVertex(transient.vertexDrag.vertexId);
    if (draggedVertex !== undefined) {
      ctx2d.setLineDash([5 / zoom, 4 / zoom]);
      ctx2d.lineWidth = 1.75 / zoom;
      ctx2d.strokeStyle = INVALID_COLOR;
      ctx2d.beginPath();
      for (const edge of mesh.getVertexEdges(draggedVertex.id)) {
        const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
        const neighbor = v0.id === draggedVertex.id ? v1 : v0;
        ctx2d.moveTo(neighbor.x, neighbor.y);
        ctx2d.lineTo(invalidGhost.x, invalidGhost.y);
      }
      ctx2d.stroke();
      ctx2d.setLineDash([]);
    }

    ctx2d.beginPath();
    ctx2d.arc(invalidGhost.x, invalidGhost.y, 5 / zoom, 0, Math.PI * 2);
    ctx2d.fillStyle = INVALID_FILL;
    ctx2d.fill();
    ctx2d.lineWidth = 2 / zoom;
    ctx2d.strokeStyle = INVALID_COLOR;
    ctx2d.stroke();
  }

  drawExtrudePreview(ctx2d, mesh, zoom, transient, ui.symmetry);

  // Draw Face preview
  if (
    ui.activeTool === "draw" ||
    transient.drawDraft.points.length > 0 ||
    transient.drawDraft.snapTargetVertexId !== null
  ) {
    drawDrawPreview(ctx2d, mesh, zoom, transient);
  }
}

function drawMarquee(
  ctx2d: CanvasRenderingContext2D,
  { start, end }: MarqueeState,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  ctx2d.setLineDash([4 / zoom, 3 / zoom]);
  ctx2d.lineWidth = 1 / zoom;
  ctx2d.strokeStyle = palette.vertexHighlightFill;
  ctx2d.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
  ctx2d.setLineDash([]);
}

function drawSketchOverlay(
  ctx2d: CanvasRenderingContext2D,
  overlay: SketchOverlayModel,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  ctx2d.setLineDash([]);
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = 2 / zoom;
  overlay.strokes.forEach((points, i) => {
    ctx2d.strokeStyle = overlay.erased.has(i) ? INVALID_COLOR : VALID_DRAW_COLOR;
    drawPolyline(ctx2d, points);
  });
  for (const p of overlay.junctions) {
    ctx2d.beginPath();
    ctx2d.arc(p.x, p.y, 4 / zoom, 0, Math.PI * 2);
    ctx2d.fillStyle = palette.vertexFill;
    ctx2d.fill();
    ctx2d.strokeStyle = VALID_DRAW_COLOR;
    ctx2d.stroke();
  }
  ctx2d.lineWidth = 3 / zoom;
  ctx2d.strokeStyle = VALID_DRAW_COLOR;
  for (const points of overlay.drafts) {
    drawPolyline(ctx2d, points);
  }
}

/** Draw an image layer; one whose picture is missing or not decoded yet is drawn as a dashed frame. */
function drawImageLayer(
  ctx2d: CanvasRenderingContext2D,
  layer: ImageLayer,
  asset: ImageAsset | undefined,
  zoom: number,
  palette: MeshOverlayPalette,
): void {
  const { x, y, width, height, rotation, opacity } = layer;
  ctx2d.save();
  ctx2d.translate(x, y);
  ctx2d.rotate(rotation);
  ctx2d.globalAlpha = opacity;
  if (asset?.picture) {
    ctx2d.drawImage(asset.picture, -width / 2, -height / 2, width, height);
  } else {
    ctx2d.strokeStyle = palette.gizmo;
    ctx2d.lineWidth = 1 / zoom;
    ctx2d.setLineDash([6 / zoom, 4 / zoom]);
    ctx2d.strokeRect(-width / 2, -height / 2, width, height);
  }
  ctx2d.restore();
}

/** The frame of the active image layer, with a grip on each corner and one above it for rotating. */
function drawImageGrips(
  ctx2d: CanvasRenderingContext2D,
  layer: ImageLayer,
  zoom: number,
  palette: MeshOverlayPalette,
  backgroundColor: string,
): void {
  const corners = getImageCorners(layer);
  const rotateGrip = getImageRotateGrip(layer, zoom);
  const topMiddle = {
    x: (corners[0]!.x + corners[1]!.x) / 2,
    y: (corners[0]!.y + corners[1]!.y) / 2,
  };
  ctx2d.save();
  ctx2d.strokeStyle = palette.gizmo;
  ctx2d.fillStyle = backgroundColor;
  ctx2d.lineWidth = 1.5 / zoom;
  ctx2d.beginPath();
  corners.forEach((corner, i) => (i === 0 ? ctx2d.moveTo(corner.x, corner.y) : ctx2d.lineTo(corner.x, corner.y)));
  ctx2d.closePath();
  ctx2d.stroke();
  strokeSegment(ctx2d, topMiddle, rotateGrip);
  for (const grip of [...corners, rotateGrip]) {
    fillStrokeCircle(ctx2d, grip, 5 / zoom);
  }
  ctx2d.restore();
}

/**
 * Imperative Canvas 2D renderer subscribing directly to document, UI, and transient stores,
 * coalescing repaints with `requestAnimationFrame` without triggering React re-renders.
 */
export class Canvas2DRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: EditorContext;
  private readonly ctx2d: CanvasRenderingContext2D | null;
  private readonly pathCaches = new Map<string, Canvas2DPathCache>();
  /** Where a knot layer that is not opaque is drawn before it is blended in; null until one is needed. */
  private layerCanvas: HTMLCanvasElement | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly resizeObserver: ResizeObserver | null = null;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private rafId: number | null = null;
  private disposed = false;
  private stagedPreview: {
    readonly source: object;
    readonly ribbon: RibbonParams;
    readonly interlacedKey: string | null;
    readonly value: StagedPreview | null;
  } | null = null;

  /** The knot without the zone that is being changed. */
  private readonly restPipeline = new KnotPipeline();
  private readonly restPathCache = new Canvas2DPathCache();

  constructor(canvas: HTMLCanvasElement, ctx: EditorContext) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.ctx2d = canvas.getContext("2d");

    this.resize();

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.resize()) {
          this.scheduleRender();
        }
      });
      this.resizeObserver.observe(canvas);
    }

    const onStoreChange = (): void => {
      this.scheduleRender();
    };
    this.unsubscribers.push(
      ctx.doc.subscribe(onStoreChange),
      ctx.transient.subscribe(onStoreChange),
      ctx.ui.subscribe(onStoreChange),
      ctx.assets.subscribe(onStoreChange),
    );

    this.scheduleRender();
  }

  /** Synchronize canvas backing buffer size with CSS layout dimensions and `devicePixelRatio`. */
  resize(): boolean {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = rect.width > 0 ? rect.width : this.canvas.clientWidth;
    const cssHeight = rect.height > 0 ? rect.height : this.canvas.clientHeight;
    const rawDpr =
      typeof window !== "undefined" ? window.devicePixelRatio : globalThis.devicePixelRatio;
    const dpr = typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;

    const pixelWidth = Math.max(0, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(0, Math.round(cssHeight * dpr));

    const changed =
      this.cssWidth !== cssWidth ||
      this.cssHeight !== cssHeight ||
      this.dpr !== dpr ||
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight;

    if (this.cssWidth !== cssWidth || this.cssHeight !== cssHeight) {
      this.ctx.transient.getState().setViewportSize({ width: cssWidth, height: cssHeight });
    }
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    this.dpr = dpr;

    if (this.canvas.width !== pixelWidth) {
      this.canvas.width = pixelWidth;
    }
    if (this.canvas.height !== pixelHeight) {
      this.canvas.height = pixelHeight;
    }

    return changed;
  }

  /** Schedule a coalesced repaint on the next animation frame. */
  scheduleRender(): void {
    if (this.disposed || this.rafId !== null) {
      return;
    }
    const callback: FrameRequestCallback = () => {
      this.rafId = null;
      this.renderNow();
    };
    if (typeof requestAnimationFrame === "function") {
      this.rafId = requestAnimationFrame(callback);
    } else {
      this.rafId = setTimeout(() => callback(Date.now()), 0) as unknown as number;
    }
  }

  /** Immediately render the current document, UI, and transient state synchronously. */
  renderNow(): void {
    if (this.disposed || this.ctx2d === null) {
      return;
    }
    if (this.rafId !== null) {
      this.cancelScheduledFrame();
    }

    const ctx2d = this.ctx2d;
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const { zoneOutline } = transient;
    // The zone in the knot stays in sight until there is something to show in its place.
    const replaced =
      zoneOutline !== null && (zoneOutline.preview !== null || zoneOutline.problem !== null || zoneOutline.rings.length === 0)
        ? (zoneOutline.edited?.zone ?? null)
        : null;
    const rest = replaced === null ? null : this.restPipeline.evaluate(withoutProjectZone(doc.project, replaced));
    const derived = rest ?? doc.getDerived();
    const editedLayer = getEditedKnotLayer(doc.document);

    const colors = resolveUiCanvasColors(ui, derived.project.style);

    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    ctx2d.globalAlpha = 1;
    ctx2d.fillStyle = colors.backgroundColor;
    ctx2d.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const { camera } = transient;
    ctx2d.setTransform(
      this.dpr * camera.zoom,
      0,
      0,
      this.dpr * camera.zoom,
      this.dpr * camera.x,
      this.dpr * camera.y,
    );

    const overlayPalette = getMeshOverlayPalette(colors.resolvedTheme);
    const { layers } = doc.document;
    const { assets } = this.ctx.assets.getState();
    for (const id of this.pathCaches.keys()) {
      if (!layers.some((layer) => layer.id === id)) {
        this.pathCaches.delete(id);
      }
    }
    // The grid lies over the images at the bottom, so it stays visible on a picture that is being traced.
    let gridDrawn = !ui.showGrid;
    const drawGridOnce = (): void => {
      if (!gridDrawn) {
        gridDrawn = true;
        drawGrid(ctx2d, camera, this.cssWidth, this.cssHeight, ui.gridSpacing, colors.resolvedTheme);
      }
    };
    for (const layer of layers) {
      if (!layer.visible || layer.opacity <= 0) {
        continue;
      }
      if (layer.kind === "image") {
        drawImageLayer(ctx2d, layer, assets[layer.assetId], camera.zoom, overlayPalette);
        continue;
      }
      drawGridOnce();
      const layerDerived = layer === editedLayer ? derived : doc.getLayerDerived(layer.id);
      if (layerDerived === null) {
        continue;
      }
      const isEdited = layerDerived === derived;
      const layerColors = isEdited ? colors : resolveUiCanvasColors(ui, layer.project.style);
      const target = layer.opacity < 1 ? this.beginLayerCanvas(ctx2d) : null;
      const pathCache = layerDerived === rest ? this.restPathCache : this.pathCacheOf(layer.id);
      drawKnotRibbons(target ?? ctx2d, pathCache, layerDerived, ui, transient, layerColors, isEdited);
      if (target !== null) {
        this.blendLayerCanvas(ctx2d, layer.opacity);
      }
    }
    drawGridOnce();
    const viewBounds = getViewWorldBounds(camera, this.cssWidth, this.cssHeight);
    const { coonsDraft, stampDraft, zoneDraft } = transient;
    // Symmetry is suspended while something is staged, except that it copies the rings of a drawn zone.
    const symmetry = getZoneSymmetry(zoneOutline, ui);
    const symmetryActive = symmetry.mode !== "off" && (!isStaging(transient) || isZoneStaged(transient));
    // A hidden layer hides its helper geometry with it; feedback of a gesture in progress stays.
    const helpersShown = editedLayer.visible;
    const meshShown = helpersShown && isLayerMeshShown(ui, editedLayer.id);

    if (helpersShown && ui.showFabricationOutlines && coonsDraft === null) {
      drawFabricationOutlines(ctx2d, doc.getFabricationOutlines(), camera.zoom, overlayPalette);
    }

    if (symmetryActive) {
      drawSymmetryAxes(ctx2d, symmetry, viewBounds, camera.zoom, overlayPalette);
    }

    for (const layer of layers) {
      if (layer.kind !== "knot" || layer === editedLayer || !layer.visible || !isLayerMeshShown(ui, layer.id)) {
        continue;
      }
      const layerDerived = doc.getLayerDerived(layer.id);
      if (layerDerived !== null) {
        ctx2d.globalAlpha = OTHER_MESH_ALPHA;
        drawMeshOverlay(ctx2d, layerDerived.mesh, camera.zoom, null, overlayPalette);
        ctx2d.globalAlpha = 1;
      }
    }
    if (meshShown) {
      drawMeshOverlay(ctx2d, derived.mesh, camera.zoom, transient, overlayPalette);
    }
    const turnHandles = helpersShown ? getTurnHandleMarkers(derived, ui, transient) : [];
    if (helpersShown && shouldShowCornerIndicators(meshShown, ui.activeTool)) {
      const withGlyphs = turnHandles.length === 0;
      drawCornerIndicators(ctx2d, derived.mesh, camera.zoom, overlayPalette, colors.backgroundColor, withGlyphs);
      drawVertexCornerIndicators(ctx2d, derived.mesh, camera.zoom, overlayPalette, colors.backgroundColor);
    }
    drawTurnHandles(ctx2d, turnHandles, camera.zoom, transient.lastPointerType, overlayPalette, colors.backgroundColor);
    if (helpersShown) {
      drawVertexCornerHover(ctx2d, derived.mesh, camera.zoom, ui, transient, overlayPalette);
      drawPassHover(ctx2d, derived, camera.zoom, ui, transient, overlayPalette);
    }

    if (helpersShown && ui.showTaitGraph && coonsDraft === null) {
      drawTaitGraphOverlay(ctx2d, derived.invariants, camera.zoom, overlayPalette);
    }
    if (helpersShown && ui.showRedundantCrossings && coonsDraft === null) {
      drawRedundantCrossingsOverlay(ctx2d, derived.mesh, derived.invariants, camera.zoom, overlayPalette);
    }

    const widthPinch = helpersShown ? getVisibleWidthPinch(transient, derived) : null;
    if (widthPinch !== null && coonsDraft === null) {
      drawWidthPinch(ctx2d, widthPinch, camera.zoom, colors.backgroundColor);
    }

    if (helpersShown && coonsDraft === null) {
      drawLinkOverlaps(ctx2d, derived.linkOverlaps, camera.zoom, colors.backgroundColor);
    }

    drawToolOverlays(ctx2d, derived.mesh, camera.zoom, ui, transient, overlayPalette);
    drawLinkDraft(ctx2d, derived.mesh, camera.zoom, transient);
    if (transient.marquee !== null) {
      drawMarquee(ctx2d, transient.marquee, camera.zoom, overlayPalette);
    }

    if (helpersShown && ui.activeTool === "sketch" && !isStaging(transient)) {
      drawSketchOverlay(ctx2d, getSketchOverlayModel(derived.project, ui, transient), camera.zoom, overlayPalette);
    }

    if (symmetryActive && ui.activeTool === "select" && !isStaging(transient)) {
      drawSymmetryGizmo(
        ctx2d,
        ui.symmetry,
        camera,
        transient.symmetryGizmoDrag?.kind ?? null,
        overlayPalette,
      );
    }

    if (coonsDraft !== null) {
      const { project } = derived;
      drawCoonsStaging(
        ctx2d,
        coonsDraft,
        this.getStagedPreview(coonsDraft, () => buildCoonsPreviewGeometry(coonsDraft, project.ribbon), project),
        derived,
        viewBounds,
        camera.zoom,
        colors,
        overlayPalette,
      );
    }
    if (stampDraft !== null) {
      drawStampStaging(ctx2d, stampDraft, doc.project, camera, overlayPalette);
    }
    const zoneLayer = zoneDraft === null ? null : getStagedZoneLayer(this.ctx, zoneDraft);
    if (zoneDraft !== null && zoneLayer !== null) {
      drawVeil(ctx2d, viewBounds, colors.backgroundColor, 1);
      drawImageLayer(ctx2d, zoneLayer, assets[zoneLayer.assetId], camera.zoom, overlayPalette);
      drawZones(ctx2d, zoneDraft, zoneLayer, camera.zoom);
    }

    if (zoneOutline !== null) {
      const { project } = derived;
      const { preview: mesh } = zoneOutline;
      const build = (from: HalfEdgeMesh) => () => buildKnotGeometry(from, solveKnot(from), project.ribbon);
      const preview = mesh === null ? null : this.getStagedPreview(mesh, build(mesh), project);
      drawZoneOutline(ctx2d, zoneOutline, preview, project, colors, camera.zoom);
    }

    const activeLayer = getActiveLayer(doc.document);
    if (!isStaging(transient) && activeLayer.kind === "knot" && (ui.activeTool === "zone" || ui.activeTool === "select")) {
      const { pointerWorld } = transient;
      const open = ui.activeTool === "zone" && pointerWorld !== null ? findZoneToOpen(this.ctx, pointerWorld) : null;
      if (helpersShown && (ui.activeTool === "zone" || meshShown)) {
        drawAppliedZones(ctx2d, readProjectZones(doc.project), open, camera.zoom);
      }
    }
    if (ui.activeTool === "select" && (!isStaging(transient) || isZoneStaged(transient)) && activeLayer.kind === "knot") {
      const { pointerWorld, lastPointerType } = transient;
      const hovers = pointerWorld !== null && !isDirectInput(lastPointerType);
      const hovered = hovers ? findZoneCornerAt(this.ctx, pointerWorld, ZONE_CORNER_HOVER_PX) : null;
      drawZoneCorners(ctx2d, getZoneCorners(this.ctx), hovered?.position ?? null, camera.zoom, overlayPalette);
    }
    if (activeLayer.kind === "image" && activeLayer.visible && !isStaging(transient)) {
      drawImageGrips(ctx2d, activeLayer, camera.zoom, overlayPalette, colors.backgroundColor);
    }
  }

  private pathCacheOf(layerId: string): Canvas2DPathCache {
    let cache = this.pathCaches.get(layerId);
    if (!cache) {
      cache = new Canvas2DPathCache();
      this.pathCaches.set(layerId, cache);
    }
    return cache;
  }

  /** A cleared canvas of the same size and transform as `main`, or null where one cannot be made. */
  private beginLayerCanvas(main: CanvasRenderingContext2D): CanvasRenderingContext2D | null {
    if (typeof document === "undefined") {
      return null;
    }
    this.layerCanvas ??= document.createElement("canvas");
    const canvas = this.layerCanvas;
    const target = canvas.getContext("2d");
    if (target === null) {
      return null;
    }
    if (canvas.width !== this.canvas.width || canvas.height !== this.canvas.height) {
      canvas.width = this.canvas.width;
      canvas.height = this.canvas.height;
    }
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.clearRect(0, 0, canvas.width, canvas.height);
    target.setTransform(main.getTransform());
    return target;
  }

  private blendLayerCanvas(main: CanvasRenderingContext2D, opacity: number): void {
    if (this.layerCanvas === null) {
      return;
    }
    main.save();
    main.setTransform(1, 0, 0, 1, 0, 0);
    main.globalAlpha = opacity;
    main.drawImage(this.layerCanvas, 0, 0);
    main.restore();
  }

  /** Ribbons of what is staged, kept until `source` or the ribbon changes. */
  private getStagedPreview(
    source: object,
    buildGeometry: () => KnotGeometry | null,
    { ribbon, ribbonStroke }: Pick<ProjectData, "ribbon" | "ribbonStroke">,
  ): StagedPreview | null {
    const stroke = resolveRibbonStrokeStyle(ribbonStroke);
    const interlacedKey =
      stroke.ribbonStyle === "interlaced" ? `${stroke.doubleGapRatio}:${stroke.cornerJoin}:${stroke.miterLimit}` : null;
    const cached = this.stagedPreview;
    if (
      cached !== null &&
      cached.source === source &&
      cached.ribbon === ribbon &&
      cached.interlacedKey === interlacedKey
    ) {
      return cached.value;
    }
    const geometry = buildGeometry();
    const value =
      geometry === null
        ? null
        : {
            paths: buildKnotPaths(geometry),
            interlaced: interlacedKey === null ? null : buildInterlacedKnotPaths(geometry, stroke),
            geometry,
            pathCache: new Canvas2DPathCache(),
          };
    this.stagedPreview = { source, ribbon, interlacedKey, value };
    return value;
  }

  /** Disconnect ResizeObserver, cancel pending animation frames, and unsubscribe stores. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelScheduledFrame();
    this.resizeObserver?.disconnect();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.pathCaches.clear();
    this.layerCanvas = null;
    this.stagedPreview = null;
  }

  private cancelScheduledFrame(): void {
    if (this.rafId === null) {
      return;
    }
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    } else {
      clearTimeout(this.rafId as unknown as ReturnType<typeof setTimeout>);
    }
    this.rafId = null;
  }
}
