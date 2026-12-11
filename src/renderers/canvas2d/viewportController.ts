import type { Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import { screenToWorld } from "../../editor/tools/coords.ts";
import type { EditorToolController } from "../../editor/tools/toolController.ts";
import type { CameraState } from "../../editor/transientStore.ts";
import {
  computeFitToViewCamera,
  computeMeshVertexBounds,
  panByScreenDelta,
  zoomAtScreenPoint,
} from "./camera.ts";

const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const LINE_SCROLL_PX = 16;
const PAGE_SCROLL_PX = 400;

function normalizeWheelDeltaY(e: WheelEvent): number {
  if (e.deltaMode === 1) {
    return e.deltaY * LINE_SCROLL_PX;
  }
  if (e.deltaMode === 2) {
    return e.deltaY * PAGE_SCROLL_PX;
  }
  return e.deltaY;
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function pairDistance(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Attaches wheel zoom, multi-touch pinch/pan, single-pointer panning, and tool pointer routing
 * to a canvas element without causing React re-renders.
 */
export class ViewportController {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: EditorContext;
  private readonly tools: EditorToolController;
  private readonly activePointers = new Map<number, Vec2>();
  private panPointerId: number | null = null;
  private lastPanPt: Vec2 | null = null;
  private activeToolPointerId: number | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, ctx: EditorContext, tools: EditorToolController) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.tools = tools;

    canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerUp);
    canvas.addEventListener("pointercancel", this.handlePointerUp);
  }

  /** Fit the active knot (or mesh vertices fallback) cleanly inside the canvas viewport. */
  fitToView(): CameraState {
    const derived = this.ctx.doc.getState().getDerived();
    const bounds = derived.bounds ?? computeMeshVertexBounds(derived.mesh);
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : this.canvas.clientWidth;
    const height = rect.height > 0 ? rect.height : this.canvas.clientHeight;
    const camera = computeFitToViewCamera(bounds, width, height);
    this.ctx.transient.getState().setCamera(camera);
    return camera;
  }

  /** Remove all DOM event listeners attached by this controller. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.canvas.removeEventListener("wheel", this.handleWheel);
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    this.canvas.removeEventListener("pointercancel", this.handlePointerUp);
    this.activePointers.clear();
    this.panPointerId = null;
    this.lastPanPt = null;
    this.activeToolPointerId = null;
  }

  private clientToCanvas(clientX: number, clientY: number): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }

  private capturePointer(pointerId: number): void {
    try {
      this.canvas.setPointerCapture?.(pointerId);
    } catch {
      // Ignore synthetic events without an active browser pointer
    }
  }

  private releasePointer(pointerId: number): void {
    try {
      if (this.canvas.hasPointerCapture?.(pointerId) ?? true) {
        this.canvas.releasePointerCapture?.(pointerId);
      }
    } catch {
      // Ignore synthetic events without an active browser pointer
    }
  }

  private readonly handleWheel = (e: WheelEvent): void => {
    if (this.disposed) {
      return;
    }
    e.preventDefault();
    const deltaY = normalizeWheelDeltaY(e);
    if (!Number.isFinite(deltaY) || deltaY === 0) {
      return;
    }
    const factor = Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY);
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    const screenPt = this.clientToCanvas(e.clientX, e.clientY);
    const transient = this.ctx.transient.getState();
    const nextCamera = zoomAtScreenPoint(transient.camera, screenPt, factor);
    transient.setCamera(nextCamera);
    transient.setPointer(screenPt, screenToWorld(screenPt, nextCamera));
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    const pt = this.clientToCanvas(e.clientX, e.clientY);
    this.activePointers.set(e.pointerId, pt);

    if (this.activePointers.size >= 2) {
      if (this.activeToolPointerId !== null) {
        this.tools.cancelActiveTool();
        this.activeToolPointerId = null;
      }
      this.panPointerId = null;
      this.lastPanPt = null;
      this.capturePointer(e.pointerId);
      return;
    }

    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const isMiddleMouse = e.button === 1;
    const isPanTool = e.button === 0 && (ui.activeTool === "pan" || transient.spacePanning);

    if (isMiddleMouse || isPanTool) {
      if (isMiddleMouse) {
        e.preventDefault();
      }
      this.panPointerId = e.pointerId;
      this.lastPanPt = pt;
      this.capturePointer(e.pointerId);
      return;
    }

    if (e.button !== 0) {
      return;
    }

    this.activeToolPointerId = e.pointerId;
    this.capturePointer(e.pointerId);
    this.tools.onPointerDown(pt, { shiftKey: e.shiftKey });
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    const pt = this.clientToCanvas(e.clientX, e.clientY);

    if (this.activePointers.size >= 2 && this.activePointers.has(e.pointerId)) {
      const entries = Array.from(this.activePointers.entries());
      const first = entries[0];
      const second = entries[1];
      if (first && second && (first[0] === e.pointerId || second[0] === e.pointerId)) {
        const prevA = first[1];
        const prevB = second[1];
        const prevMid = midpoint(prevA, prevB);
        const prevDist = pairDistance(prevA, prevB);

        this.activePointers.set(e.pointerId, pt);
        const nextA = this.activePointers.get(first[0])!;
        const nextB = this.activePointers.get(second[0])!;
        const nextMid = midpoint(nextA, nextB);
        const nextDist = pairDistance(nextA, nextB);

        let nextCam = panByScreenDelta(
          this.ctx.transient.getState().camera,
          nextMid.x - prevMid.x,
          nextMid.y - prevMid.y,
        );
        if (prevDist > 1e-6 && nextDist > 1e-6) {
          nextCam = zoomAtScreenPoint(nextCam, nextMid, nextDist / prevDist);
        }
        this.ctx.transient.getState().setCamera(nextCam);
        return;
      }
      this.activePointers.set(e.pointerId, pt);
      return;
    }

    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, pt);
    }

    if (this.panPointerId === e.pointerId && this.lastPanPt !== null) {
      const dx = pt.x - this.lastPanPt.x;
      const dy = pt.y - this.lastPanPt.y;
      this.lastPanPt = pt;
      const transient = this.ctx.transient.getState();
      const nextCam = panByScreenDelta(transient.camera, dx, dy);
      transient.setCamera(nextCam);
      transient.setPointer(pt, screenToWorld(pt, nextCam));
      return;
    }

    this.tools.onPointerMove(pt, { shiftKey: e.shiftKey });
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    const pt = this.clientToCanvas(e.clientX, e.clientY);
    const wasMultiPointer = this.activePointers.size >= 2;
    this.activePointers.delete(e.pointerId);
    this.releasePointer(e.pointerId);

    if (this.panPointerId === e.pointerId) {
      this.panPointerId = null;
      this.lastPanPt = null;
      return;
    }

    if (wasMultiPointer) {
      if (this.activeToolPointerId === e.pointerId) {
        this.activeToolPointerId = null;
      }
      return;
    }

    if (this.activeToolPointerId === e.pointerId) {
      this.activeToolPointerId = null;
      this.tools.onPointerUp(pt, { shiftKey: e.shiftKey });
    }
  };
}
