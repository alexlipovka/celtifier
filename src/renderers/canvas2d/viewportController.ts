import { midpoint } from "../../core/index.ts";
import type { Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../../editor/index.ts";
import { getImageCorners } from "../../editor/tools/imageTransform.ts";
import { screenToWorld } from "../../editor/tools/coords.ts";
import { CLICK_DRAG_THRESHOLD_PX, type EditorToolController } from "../../editor/tools/toolController.ts";
import { isPenMode, toPointerKind, type CameraState, type PointerKind } from "../../editor/transientStore.ts";
import { isLayerMeshShown } from "../../editor/uiStore.ts";
import {
  computeFitBounds,
  computeMeshVertexBounds,
  computeFitToViewCamera,
  panByScreenDelta,
  zoomAtScreenPoint,
} from "./camera.ts";
import { NO_INSETS } from "../viewportInsets.ts";
import type { ViewportInsets } from "../viewportInsets.ts";
import { TapGestureRecognizer } from "./tapGesture.ts";

const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const LINE_SCROLL_PX = 16;
const PAGE_SCROLL_PX = 400;
const FIT_PADDING_PX = 24;
const TOUCH_HOLD_MS = 100;
/** A touch landing this soon after the last pen event is taken for the palm of the hand holding the pen. */
const PALM_GUARD_MS = 300;

interface PendingTouch {
  readonly pointerId: number;
  readonly downPt: Vec2;
  readonly shiftKey: boolean;
  readonly timer: ReturnType<typeof setTimeout>;
}

function normalizeWheelDeltaY(e: WheelEvent): number {
  if (e.deltaMode === 1) {
    return e.deltaY * LINE_SCROLL_PX;
  }
  if (e.deltaMode === 2) {
    return e.deltaY * PAGE_SCROLL_PX;
  }
  return e.deltaY;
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
  private readonly getInsets: () => ViewportInsets;
  private readonly activePointers = new Map<number, Vec2>();
  private panPointerId: number | null = null;
  private lastPanPt: Vec2 | null = null;
  /** A pen-mode finger pans only once it moves past the drag threshold, so a resting palm stays still. */
  private panAwaitsDrag = false;
  private activeToolPointerId: number | null = null;
  private activeToolPointerType: PointerKind = "mouse";
  private pendingTouch: PendingTouch | null = null;
  /** Two-finger pan/zoom owns every pointer until all of them lift. */
  private pinching = false;
  /** Pointers pressed after the tool started; they hold Shift and pinch stays off until all lift. */
  private readonly modifierPointerIds = new Set<number>();
  private readonly tap = new TapGestureRecognizer();
  private readonly touchIds = new Set<number>();
  private readonly penIds = new Set<number>();
  /** Touches taken for a palm; nothing they do counts until they lift. */
  private readonly palmIds = new Set<number>();
  private lastPenAt = -Infinity;
  private fittedCamera: CameraState | null = null;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    ctx: EditorContext,
    tools: EditorToolController,
    getInsets: () => ViewportInsets = () => NO_INSETS,
  ) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.tools = tools;
    this.getInsets = getInsets;

    canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerUp);
    canvas.addEventListener("pointercancel", this.handlePointerCancel);
  }

  /** Fit the staged Coons Patch, else every visible layer with any mesh it shows and a staged stamp, in the uncovered part of the canvas. */
  fitToView(): CameraState {
    const { coonsDraft, stampDraft, zoneOutline } = this.ctx.transient.getState();
    const doc = this.ctx.doc.getState();
    const ui = this.ctx.ui.getState();
    const edited = doc.getDerived();
    const otherPoints = doc.document.layers.flatMap((layer) => {
      if (!layer.visible) {
        return [];
      }
      if (layer.kind === "image") {
        return getImageCorners(layer);
      }
      const derived = doc.getLayerDerived(layer.id);
      if (derived === null) {
        return [];
      }
      const meshBounds = computeMeshVertexBounds(derived.mesh);
      const drawn = [
        derived === edited ? null : (derived.bounds ?? meshBounds),
        isLayerMeshShown(ui, layer.id) ? meshBounds : null,
      ];
      return drawn.flatMap((b) => (b === null ? [] : [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }]));
    });
    const bounds = computeFitBounds(edited, coonsDraft, stampDraft, [...otherPoints, ...(zoneOutline?.rings.flat() ?? [])]);
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : this.canvas.clientWidth;
    const height = rect.height > 0 ? rect.height : this.canvas.clientHeight;
    const insets = this.getInsets();
    const camera = panByScreenDelta(
      computeFitToViewCamera(
        bounds,
        width - insets.left - insets.right,
        height - insets.top - insets.bottom,
        FIT_PADDING_PX,
      ),
      insets.left,
      insets.top,
    );
    this.ctx.transient.getState().setCamera(camera);
    this.fittedCamera = camera;
    return camera;
  }

  /** Fit again after the panels moved, unless the user has panned or zoomed since the last fit. */
  refitIfUntouched(): void {
    const { camera } = this.ctx.transient.getState();
    const fitted = this.fittedCamera;
    if (fitted !== null && camera.x === fitted.x && camera.y === fitted.y && camera.zoom === fitted.zoom) {
      this.fitToView();
    }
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
    this.canvas.removeEventListener("pointercancel", this.handlePointerCancel);
    this.activePointers.clear();
    this.panPointerId = null;
    this.lastPanPt = null;
    this.activeToolPointerId = null;
    this.dropPendingTouch();
    this.tap.dispose();
    this.pinching = false;
    this.modifierPointerIds.clear();
    this.touchIds.clear();
    this.penIds.clear();
    this.palmIds.clear();
    this.publishToolDrag();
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
    const kind = toPointerKind(e.pointerType);
    if (kind === "pen") {
      this.penIds.add(e.pointerId);
      this.lastPenAt = e.timeStamp;
      this.ctx.transient.getState().notePenPress();
      // Any pen button: a lift missed off canvas would leave the pen down and every touch ignored.
      this.capturePointer(e.pointerId);
      this.rejectActiveTouches();
    } else if (kind === "touch") {
      if (this.penIds.size > 0 || e.timeStamp - this.lastPenAt < PALM_GUARD_MS) {
        this.palmIds.add(e.pointerId);
        return;
      }
      this.touchIds.add(e.pointerId);
    }
    this.activePointers.set(e.pointerId, pt);
    this.tap.pointerDown(e.pointerId, kind, pt);

    if (this.pinching) {
      this.capturePointer(e.pointerId);
      return;
    }

    if (this.activeToolPointerId !== null || this.modifierPointerIds.size > 0) {
      this.modifierPointerIds.add(e.pointerId);
      this.capturePointer(e.pointerId);
      return;
    }

    if (this.activePointers.size >= 2) {
      this.dropPendingTouch();
      this.pinching = true;
      this.panPointerId = null;
      this.lastPanPt = null;
      this.capturePointer(e.pointerId);
      return;
    }

    const ui = this.ctx.ui.getState();
    const transient = this.ctx.transient.getState();
    const isMiddleMouse = e.button === 1;
    const isPanTool = e.button === 0 && (ui.activeTool === "pan" || transient.spacePanning);
    const isPenModeFinger = kind === "touch" && isPenMode(transient);

    if (isMiddleMouse || isPanTool || isPenModeFinger) {
      if (isMiddleMouse) {
        e.preventDefault();
      }
      this.panPointerId = e.pointerId;
      this.lastPanPt = pt;
      this.panAwaitsDrag = isPenModeFinger;
      this.capturePointer(e.pointerId);
      return;
    }

    if (e.button !== 0) {
      return;
    }

    this.capturePointer(e.pointerId);
    if (e.pointerType === "touch") {
      const timer = setTimeout(() => this.startPendingTouch(), TOUCH_HOLD_MS);
      this.pendingTouch = { pointerId: e.pointerId, downPt: pt, shiftKey: e.shiftKey, timer };
      return;
    }
    this.startTool(e.pointerId, kind, pt, e.shiftKey);
  };

  /** Abandon whatever the touches now down are doing, so that a pen press starts clean. */
  private rejectActiveTouches(): void {
    if (this.touchIds.size === 0) {
      return;
    }
    this.dropPendingTouch();
    this.tap.dispose();
    for (const id of this.touchIds) {
      this.palmIds.add(id);
      this.activePointers.delete(id);
      this.modifierPointerIds.delete(id);
      if (this.panPointerId === id) {
        this.panPointerId = null;
        this.lastPanPt = null;
      }
      if (this.activeToolPointerId === id) {
        this.activeToolPointerId = null;
        this.publishToolDrag();
        this.tools.onPointerCancel({ pointerType: "touch" });
      }
    }
    this.touchIds.clear();
    if (this.activePointers.size === 0) {
      this.pinching = false;
    }
  }

  private startTool(pointerId: number, pointerType: PointerKind, pt: Vec2, shiftKey: boolean): void {
    this.activeToolPointerId = pointerId;
    this.activeToolPointerType = pointerType;
    this.publishToolDrag();
    this.tools.onPointerDown(pt, { shiftKey, pointerType });
  }

  private publishToolDrag(): void {
    const toolDrag = this.activeToolPointerId === null ? null : { pointerType: this.activeToolPointerType };
    this.ctx.transient.getState().setToolDrag(toolDrag);
  }

  private dropPendingTouch(): void {
    if (this.pendingTouch !== null) {
      clearTimeout(this.pendingTouch.timer);
      this.pendingTouch = null;
    }
  }

  private startPendingTouch(): void {
    const pending = this.pendingTouch;
    if (pending === null) {
      return;
    }
    this.dropPendingTouch();
    this.startTool(pending.pointerId, "touch", pending.downPt, pending.shiftKey);
  }

  private pinchMove(pointerId: number, pt: Vec2): void {
    const entries = Array.from(this.activePointers.entries());
    const first = entries[0];
    const second = entries[1];
    if (!first || !second || (first[0] !== pointerId && second[0] !== pointerId)) {
      this.activePointers.set(pointerId, pt);
      return;
    }
    const prevMid = midpoint(first[1], second[1]);
    const prevDist = pairDistance(first[1], second[1]);

    this.activePointers.set(pointerId, pt);
    const nextA = this.activePointers.get(first[0])!;
    const nextB = this.activePointers.get(second[0])!;
    const nextMid = midpoint(nextA, nextB);
    const nextDist = pairDistance(nextA, nextB);

    let nextCam = panByScreenDelta(this.ctx.transient.getState().camera, nextMid.x - prevMid.x, nextMid.y - prevMid.y);
    if (prevDist > 1e-6 && nextDist > 1e-6) {
      nextCam = zoomAtScreenPoint(nextCam, nextMid, nextDist / prevDist);
    }
    this.ctx.transient.getState().setCamera(nextCam);
  }

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    if (this.palmIds.has(e.pointerId)) {
      return;
    }
    if (e.pointerType === "pen") {
      this.lastPenAt = e.timeStamp;
    }
    const pt = this.clientToCanvas(e.clientX, e.clientY);
    const tracked = this.activePointers.has(e.pointerId);
    this.tap.pointerMove(e.pointerId, pt);

    if (this.pinching) {
      if (tracked && this.tap.pending) {
        // The fingers may still be tapping: follow them without moving the camera.
        this.activePointers.set(e.pointerId, pt);
      } else if (tracked) {
        this.pinchMove(e.pointerId, pt);
      }
      return;
    }

    if (tracked) {
      this.activePointers.set(e.pointerId, pt);
    }
    if (this.modifierPointerIds.has(e.pointerId)) {
      return;
    }

    const pending = this.pendingTouch;
    if (pending !== null && pending.pointerId === e.pointerId) {
      if (pairDistance(pending.downPt, pt) <= CLICK_DRAG_THRESHOLD_PX) {
        return;
      }
      this.startPendingTouch();
    }

    if (this.panPointerId === e.pointerId && this.lastPanPt !== null) {
      if (this.panAwaitsDrag && pairDistance(this.lastPanPt, pt) <= CLICK_DRAG_THRESHOLD_PX) {
        return;
      }
      this.panAwaitsDrag = false;
      const dx = pt.x - this.lastPanPt.x;
      const dy = pt.y - this.lastPanPt.y;
      this.lastPanPt = pt;
      const transient = this.ctx.transient.getState();
      const nextCam = panByScreenDelta(transient.camera, dx, dy);
      transient.setCamera(nextCam);
      transient.setPointer(pt, screenToWorld(pt, nextCam));
      return;
    }

    if (this.activeToolPointerId !== null && this.activeToolPointerId !== e.pointerId) {
      return;
    }

    this.tools.onPointerMove(pt, {
      shiftKey: e.shiftKey || this.modifierPointerIds.size > 0,
      pointerType: toPointerKind(e.pointerType),
    });
  };

  private readonly handlePointerCancel = (e: PointerEvent): void => {
    if (this.palmIds.delete(e.pointerId)) {
      return;
    }
    if (this.pendingTouch?.pointerId === e.pointerId) {
      this.dropPendingTouch();
    }
    this.tap.pointerCancel(e.pointerId);
    this.endPointer(e, "cancel");
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    if (this.palmIds.delete(e.pointerId)) {
      return;
    }
    // While a tap is possible, the press that started the tool is its first finger, not an edit.
    const how = this.tap.pending ? "cancel" : "up";
    const tapFingers = this.tap.pointerUp(e.pointerId);
    this.endPointer(e, how);
    if (tapFingers !== null) {
      this.tools.onHistoryTap(tapFingers === 2 ? "undo" : "redo");
    }
  };

  /** A cancel ends the pointer like a lift but abandons the tool action instead of committing it. */
  private endPointer(e: PointerEvent, how: "up" | "cancel"): void {
    if (this.disposed) {
      return;
    }
    const pt = this.clientToCanvas(e.clientX, e.clientY);
    this.activePointers.delete(e.pointerId);
    this.touchIds.delete(e.pointerId);
    if (this.penIds.delete(e.pointerId)) {
      this.lastPenAt = e.timeStamp;
    }
    this.releasePointer(e.pointerId);

    if (this.modifierPointerIds.delete(e.pointerId)) {
      return;
    }

    if (this.pinching) {
      if (this.activePointers.size === 0) {
        this.pinching = false;
      }
      return;
    }

    if (this.panPointerId === e.pointerId) {
      this.panPointerId = null;
      this.lastPanPt = null;
      return;
    }

    if (this.pendingTouch?.pointerId === e.pointerId) {
      this.startPendingTouch();
    }

    if (this.activeToolPointerId === e.pointerId) {
      this.activeToolPointerId = null;
      this.publishToolDrag();
      if (how === "cancel") {
        this.tools.onPointerCancel({ pointerType: toPointerKind(e.pointerType) });
      } else {
        this.tools.onPointerUp(pt, { pointerType: toPointerKind(e.pointerType) });
      }
    }
  }
}
