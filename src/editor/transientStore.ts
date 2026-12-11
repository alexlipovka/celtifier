import { createStore } from "zustand/vanilla";
import type { EdgeState, Vec2 } from "../core/index.ts";

export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface VertexDragState {
  readonly vertexId: string;
  readonly originalPos: Vec2;
  readonly lastValidPos: Vec2;
  readonly invalidGhostPos: Vec2 | null;
}

export interface DrawDraftPoint {
  readonly position: Vec2;
  readonly snappedVertexId: string | null;
}

export interface DrawDraftState {
  readonly points: readonly DrawDraftPoint[];
  readonly cursorPos: Vec2 | null;
  readonly snapTargetVertexId: string | null;
  readonly snappedToGrid: boolean;
  readonly previewValid: boolean;
  readonly previewError: string | null;
}

export interface BrushStrokeState {
  readonly kind: "breakline" | "deleteFace";
  readonly visitedIds: ReadonlySet<string>;
  readonly latchedEdgeState: EdgeState | null;
}

export interface HoverState {
  readonly hoveredVertexId: string | null;
  readonly hoveredEdgeId: string | null;
  readonly hoveredFaceId: string | null;
  readonly hoveredStrandId: string | null;
}

export interface TransientStoreState extends HoverState {
  readonly camera: CameraState;
  readonly pointerScreen: Vec2 | null;
  readonly pointerWorld: Vec2 | null;
  readonly vertexDrag: VertexDragState | null;
  readonly drawDraft: DrawDraftState;
  readonly brushStroke: BrushStrokeState | null;
  readonly spacePanning: boolean;
  setCamera: (camera: CameraState) => void;
  setPointer: (pointerScreen: Vec2 | null, pointerWorld: Vec2 | null) => void;
  setHover: (patch: Partial<HoverState>) => void;
  clearHover: () => void;
  setVertexDrag: (vertexDrag: VertexDragState | null) => void;
  setDrawDraft: (drawDraft: DrawDraftState) => void;
  resetDrawDraft: () => void;
  setBrushStroke: (brushStroke: BrushStrokeState | null) => void;
  setSpacePanning: (spacePanning: boolean) => void;
  resetTransientInteractions: () => void;
}

function createEmptyDrawDraft(): DrawDraftState {
  return {
    points: [],
    cursorPos: null,
    snapTargetVertexId: null,
    snappedToGrid: false,
    previewValid: false,
    previewError: null,
  };
}

/** Collapse IEEE-754 negative zero (`-0`) to canonical `+0`. */
export function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Validate that `camera` has finite coordinates and strictly positive finite zoom. */
export function assertValidCamera(camera: CameraState): CameraState {
  if (
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    throw new Error(
      `Camera must have finite x, y and zoom > 0, received (${String(camera.x)}, ${String(camera.y)}, ${String(camera.zoom)})`,
    );
  }
  return camera;
}

/** Create a vanilla Zustand store for high-frequency pointer, camera, hover, and interaction state. */
export function createTransientStore() {
  return createStore<TransientStoreState>()((set) => ({
    camera: { x: 0, y: 0, zoom: 1 },
    pointerScreen: null,
    pointerWorld: null,
    hoveredVertexId: null,
    hoveredEdgeId: null,
    hoveredFaceId: null,
    hoveredStrandId: null,
    vertexDrag: null,
    drawDraft: createEmptyDrawDraft(),
    brushStroke: null,
    spacePanning: false,

    setCamera: (camera) => set({ camera: assertValidCamera(camera) }),
    setPointer: (pointerScreen, pointerWorld) => set({ pointerScreen, pointerWorld }),
    setHover: (patch) => set(patch),
    clearHover: () =>
      set({
        hoveredVertexId: null,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
      }),
    setVertexDrag: (vertexDrag) => set({ vertexDrag }),
    setDrawDraft: (drawDraft) => set({ drawDraft }),
    resetDrawDraft: () => set({ drawDraft: createEmptyDrawDraft() }),
    setBrushStroke: (brushStroke) => set({ brushStroke }),
    setSpacePanning: (spacePanning) => set({ spacePanning }),
    resetTransientInteractions: () =>
      set({
        hoveredVertexId: null,
        hoveredEdgeId: null,
        hoveredFaceId: null,
        hoveredStrandId: null,
        vertexDrag: null,
        drawDraft: createEmptyDrawDraft(),
        brushStroke: null,
        spacePanning: false,
      }),
  }));
}

export type TransientStore = ReturnType<typeof createTransientStore>;

export const useTransientStore = createTransientStore();
