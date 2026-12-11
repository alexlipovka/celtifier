import type { HalfEdgeMesh, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import type { DerivedKnotState } from "../../editor/pipeline.ts";
import { resolveStrandColors, resolveUiCanvasColors } from "../../editor/theme.ts";
import type { ResolvedCanvasColors, ResolvedTheme } from "../../editor/theme.ts";
import type { CameraState, TransientStoreState } from "../../editor/transientStore.ts";
import type { UiStoreState } from "../../editor/uiStore.ts";
import { Canvas2DPathCache } from "./pathCache.ts";

const DIMMED_STRAND_ALPHA = 0.22;
const INVALID_COLOR = "#ef4444";
const INVALID_FILL = "rgba(239, 68, 68, 0.16)";
const DELETE_FACE_FILL = "rgba(239, 68, 68, 0.28)";
const VALID_DRAW_COLOR = "#0ea5e9";
const VALID_DRAW_FILL = "rgba(14, 165, 233, 0.14)";

interface MeshOverlayPalette {
  readonly boundaryEdge: string;
  readonly crossEdge: string;
  readonly wallEdge: string;
  readonly straightEdge: string;
  readonly vertexFill: string;
  readonly vertexStroke: string;
  readonly vertexHighlightFill: string;
  readonly edgeHover: string;
}

function getMeshOverlayPalette(theme: ResolvedTheme): MeshOverlayPalette {
  if (theme === "dark") {
    return {
      boundaryEdge: "rgba(148, 163, 184, 0.45)",
      crossEdge: "rgba(148, 163, 184, 0.28)",
      wallEdge: "#fbbf24",
      straightEdge: "#38bdf8",
      vertexFill: "#0f172a",
      vertexStroke: "#94a3b8",
      vertexHighlightFill: "#38bdf8",
      edgeHover: "#f43f5e",
    };
  }
  return {
    boundaryEdge: "rgba(71, 85, 105, 0.45)",
    crossEdge: "rgba(100, 116, 139, 0.32)",
    wallEdge: "#d97706",
    straightEdge: "#0284c7",
    vertexFill: "#ffffff",
    vertexStroke: "#475569",
    vertexHighlightFill: "#0284c7",
    edgeHover: "#e11d48",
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

function drawKnotRibbons(
  ctx2d: CanvasRenderingContext2D,
  pathCache: Canvas2DPathCache,
  derived: DerivedKnotState,
  ui: UiStoreState,
  transient: TransientStoreState,
  colors: ResolvedCanvasColors,
): void {
  const cached = pathCache.getPaths(derived);
  const { ribbonWidth, crossingGap } = derived.geometry.params;
  const highlightedStrandId =
    ui.activeTool === "select" ? (ui.pinnedStrandId ?? transient.hoveredStrandId) : null;

  const strandColorById = new Map<string, string>();
  const strandColors = resolveStrandColors(derived.project.style, cached.strands.length, colors);
  for (let i = 0; i < cached.strands.length; i++) {
    strandColorById.set(cached.strands[i]!.strandId, strandColors[i]!);
  }

  ctx2d.setLineDash([]);

  // Pass 1: all closed strand paths
  ctx2d.lineCap = "round";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = ribbonWidth;
  for (const strand of cached.strands) {
    ctx2d.strokeStyle = strandColorById.get(strand.strandId) ?? colors.inkColor;
    ctx2d.globalAlpha =
      highlightedStrandId !== null && highlightedStrandId !== strand.strandId
        ? DIMMED_STRAND_ALPHA
        : 1;
    ctx2d.stroke(strand.path);
  }

  const highlightedStrand =
    highlightedStrandId !== null
      ? cached.strands.find((s) => s.strandId === highlightedStrandId) ?? null
      : null;
  const centerlineWidth = Math.max(1.5, Math.min(3, ribbonWidth * 0.22));
  let centerlineColor = "";
  if (highlightedStrand !== null) {
    const baseColor = (
      strandColorById.get(highlightedStrand.strandId) ?? colors.inkColor
    ).toLowerCase();
    const preferredAccent = colors.resolvedTheme === "dark" ? "#0284c7" : "#38bdf8";
    centerlineColor = baseColor === preferredAccent ? "#f59e0b" : preferredAccent;

    ctx2d.lineCap = "round";
    ctx2d.lineJoin = "round";
    ctx2d.lineWidth = centerlineWidth;
    ctx2d.strokeStyle = centerlineColor;
    ctx2d.globalAlpha = 1;
    ctx2d.stroke(highlightedStrand.path);
  }

  // Pass 2a: crossing bridge halos
  ctx2d.lineCap = "butt";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = ribbonWidth + 2 * crossingGap;
  ctx2d.strokeStyle = colors.backgroundColor;
  ctx2d.globalAlpha = 1;
  for (const bridge of cached.bridges) {
    ctx2d.stroke(bridge.path);
  }

  // Pass 2b: crossing bridge over-strokes
  ctx2d.lineCap = "butt";
  ctx2d.lineJoin = "round";
  ctx2d.lineWidth = ribbonWidth;
  for (const bridge of cached.bridges) {
    ctx2d.strokeStyle = strandColorById.get(bridge.overStrandId) ?? colors.inkColor;
    ctx2d.globalAlpha =
      highlightedStrandId !== null && highlightedStrandId !== bridge.overStrandId
        ? DIMMED_STRAND_ALPHA
        : 1;
    ctx2d.stroke(bridge.path);
  }

  // Pass 2c: restore contrasting centerline over highlighted strand's over-bridges
  if (highlightedStrand !== null) {
    ctx2d.lineCap = "butt";
    ctx2d.lineJoin = "round";
    ctx2d.lineWidth = centerlineWidth;
    ctx2d.strokeStyle = centerlineColor;
    ctx2d.globalAlpha = 1;
    for (const bridge of cached.bridges) {
      if (bridge.overStrandId === highlightedStrand.strandId) {
        ctx2d.stroke(bridge.path);
      }
    }
  }

  ctx2d.globalAlpha = 1;
}

function drawMeshOverlay(
  ctx2d: CanvasRenderingContext2D,
  mesh: HalfEdgeMesh,
  zoom: number,
  transient: TransientStoreState,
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

    if (isBoundary) {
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
    } else {
      ctx2d.setLineDash([]);
      ctx2d.lineWidth = 1 / zoom;
      ctx2d.strokeStyle = palette.crossEdge;
    }
    ctx2d.stroke();
  }

  ctx2d.setLineDash([]);

  const activeVertexId = transient.vertexDrag?.vertexId ?? transient.hoveredVertexId;
  for (const v of mesh.getVertices()) {
    const highlighted = activeVertexId === v.id;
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
  const first = pts[0];
  if (!first) {
    return;
  }
  ctx2d.beginPath();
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

  // Vertex snap ring
  if (draft.snapTargetVertexId !== null) {
    const snapVertex = mesh.getVertex(draft.snapTargetVertexId);
    const snapPos =
      snapVertex ??
      (points[0]?.snappedVertexId === draft.snapTargetVertexId ? points[0].position : null);
    if (snapPos !== null) {
      ctx2d.setLineDash([]);
      ctx2d.beginPath();
      ctx2d.arc(snapPos.x, snapPos.y, 9 / zoom, 0, Math.PI * 2);
      ctx2d.lineWidth = 2 / zoom;
      ctx2d.strokeStyle = VALID_DRAW_COLOR;
      ctx2d.stroke();
    }
  }

  // Grid snap crosshair
  if (draft.snappedToGrid && cursorPos !== null) {
    const arm = 8 / zoom;
    ctx2d.setLineDash([]);
    ctx2d.lineWidth = 1.5 / zoom;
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
  // Breakline hover highlight
  if (transient.hoveredEdgeId !== null) {
    const edge = mesh.getEdge(transient.hoveredEdgeId);
    if (edge !== undefined) {
      const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
      ctx2d.setLineDash([]);
      ctx2d.lineCap = "round";
      ctx2d.lineWidth = 5 / zoom;
      ctx2d.strokeStyle = palette.edgeHover;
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

  // Draw Face preview
  if (
    ui.activeTool === "draw" ||
    transient.drawDraft.points.length > 0 ||
    transient.drawDraft.snapTargetVertexId !== null
  ) {
    drawDrawPreview(ctx2d, mesh, zoom, transient);
  }
}

/**
 * Imperative Canvas 2D renderer subscribing directly to document, UI, and transient stores,
 * coalescing repaints with `requestAnimationFrame` without triggering React re-renders.
 */
export class Canvas2DRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: EditorContext;
  private readonly ctx2d: CanvasRenderingContext2D | null;
  private readonly pathCache = new Canvas2DPathCache();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly resizeObserver: ResizeObserver | null = null;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private rafId: number | null = null;
  private disposed = false;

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
    const derived = doc.getDerived();

    const colors = resolveUiCanvasColors(ui, derived.project.style);

    // 1. Background fill
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    ctx2d.globalAlpha = 1;
    ctx2d.fillStyle = colors.backgroundColor;
    ctx2d.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // 2. Camera transform
    const { camera } = transient;
    ctx2d.setTransform(
      this.dpr * camera.zoom,
      0,
      0,
      this.dpr * camera.zoom,
      this.dpr * camera.x,
      this.dpr * camera.y,
    );

    // 3. Optional background grid
    if (ui.showGrid) {
      drawGrid(ctx2d, camera, this.cssWidth, this.cssHeight, ui.gridSpacing, colors.resolvedTheme);
    }

    // 4. Two-pass knot ribbons
    drawKnotRibbons(ctx2d, this.pathCache, derived, ui, transient, colors);

    const overlayPalette = getMeshOverlayPalette(colors.resolvedTheme);

    // 5. Optional mesh overlay
    if (ui.showMeshOverlay) {
      drawMeshOverlay(ctx2d, derived.mesh, camera.zoom, transient, overlayPalette);
    }

    // 6. Tool overlays
    drawToolOverlays(ctx2d, derived.mesh, camera.zoom, ui, transient, overlayPalette);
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
    this.pathCache.clear();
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
