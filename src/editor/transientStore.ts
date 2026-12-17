import { createStore } from "zustand/vanilla";
import { createCoonsPatchPreset } from "../core/index.ts";
import type {
  CoonsPatchControls,
  CoonsPatchPreset,
  CrossingChirality,
  DrawnZoneOptions,
  EdgeState,
  HalfEdgeMesh,
  ImageRaster,
  PictureZones,
  ProjectData,
  RibbonPinch,
  StampPlacement,
  Vec2,
  VertexPair,
  ZoneArea,
  ZoneEdit,
  ZonePicture,
} from "../core/index.ts";
import type { AppliedZone } from "./projectZones.ts";
import type { SymmetryConfig } from "./tools/symmetry.ts";
import type { ImageGeneratorOptions } from "./tools/generators.ts";
import type { PaintTarget } from "./uiStore.ts";

export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface VertexDragState {
  readonly vertexId: string;
  readonly originalPos: Vec2;
  readonly lastValidPos: Vec2;
  readonly invalidGhostPos: Vec2 | null;
  /** The vertex the dragged one will merge into on release, while snapped onto it. */
  readonly mergeTargetId: string | null;
}

/** A turn being dragged in the Shape tool's Adjust mode, by the half-edge on its side. */
export interface TurnDragState {
  readonly halfEdgeId: string;
  readonly snap: TurnSnap | null;
}

/** What a dragged turn handle is snapped to: the turn's rest position, or the line straight out from the middle of its edge. */
export type TurnSnap = "rest" | "middle";

/** The selection rectangle being dragged with Select, in world coordinates. */
export interface MarqueeState {
  readonly start: Vec2;
  readonly end: Vec2;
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

/** A zone of the knot that has been opened to change it. The knot keeps it until the change is applied. */
export interface EditedZone {
  readonly zone: AppliedZone;
  readonly options: DrawnZoneOptions;
  readonly symmetry: SymmetryConfig;
  /** Set when only a corner is dragged, so that there is nothing to confirm. */
  readonly appliesItself: boolean;
}

/** A corner of a closed ring being dragged. */
export interface ZoneCornerDrag {
  readonly ring: number;
  readonly corner: number;
  readonly startPointer: Vec2;
  readonly startRings: ZoneOutlineState["rings"];
}

/** A zone being outlined with the Zone tool, with a preview of its knot once it has a ring. */
export interface ZoneOutlineState {
  readonly rings: readonly (readonly Vec2[])[];
  /** Corners of the ring that is still open. */
  readonly corners: readonly Vec2[];
  readonly cursor: Vec2 | null;
  /** Whether a press would close the open ring. */
  readonly isClosing: boolean;
  /** What the rings enclose, holes and the knot that is there already left out. */
  readonly areas: readonly ZoneArea[];
  /** The woven zone; while it is being woven anew, the one from before. */
  readonly preview: HalfEdgeMesh | null;
  readonly isWeaving: boolean;
  /** Why there is no preview, or what it is missing. */
  readonly problem: string | null;
  /** Null for a new zone, which follows the tool's options and the symmetry that is set. */
  readonly edited: EditedZone | null;
  readonly drag: ZoneCornerDrag | null;
  /** Rings before each corner that was moved since a ring was last closed. */
  readonly moves: readonly (readonly (readonly Vec2[])[])[];
}

export const EMPTY_ZONE_OUTLINE: ZoneOutlineState = {
  rings: [],
  corners: [],
  cursor: null,
  isClosing: false,
  areas: [],
  preview: null,
  isWeaving: false,
  problem: null,
  edited: null,
  drag: null,
  moves: [],
};

/** Whether a drawn zone has a closed ring or was opened from the knot, so that it waits to be applied or cancelled. */
export function isZoneStaged({ zoneOutline }: Pick<TransientStoreState, "zoneOutline">): boolean {
  return zoneOutline !== null && (zoneOutline.rings.length > 0 || zoneOutline.edited !== null);
}

/** A stroke being drawn with Sketch; the last point follows the pointer. */
export interface SketchDraftState {
  readonly points: readonly Vec2[];
}

export type BrushKind = Exclude<PaintTarget, "link">;

export interface BrushStrokeState {
  readonly kind: BrushKind;
  readonly visitedIds: ReadonlySet<string>;
  readonly latchedEdgeState: EdgeState | null;
  readonly latchedChirality?: CrossingChirality | null;
  readonly latchedCut?: boolean | null;
}

export type CoonsHandleRef =
  | { readonly kind: "corner"; readonly index: 0 | 1 | 2 | 3 }
  | { readonly kind: "handle"; readonly side: "top" | "right" | "bottom" | "left"; readonly index: 0 | 1 };

/** Coons Patch staging: the patch being shaped on canvas before Apply. */
export interface CoonsDraftState {
  readonly rows: number;
  readonly cols: number;
  /** Preset the controls started from; `null` once a handle has been edited by hand. */
  readonly preset: CoonsPatchPreset | null;
  readonly controls: CoonsPatchControls;
  readonly activeHandle: CoonsHandleRef | null;
}

export type StampDragKind = "move" | "rotate" | "scale";

/** Stamp staging: a project shown as a movable ghost on canvas before Apply welds it in. */
export interface StampDraftState {
  readonly source: ProjectData;
  /** Where the ghost is now, snapping included. */
  readonly placement: StampPlacement;
  readonly drag: {
    readonly kind: StampDragKind;
    readonly startPointer: Vec2;
    readonly start: StampPlacement;
  } | null;
}

/** Whether something is staged on canvas, taking every pointer event and the staging keys. */
export function isStaging(
  transient: Pick<TransientStoreState, "coonsDraft" | "stampDraft" | "zoneDraft" | "zoneOutline">,
): boolean {
  return (
    transient.coonsDraft !== null || transient.stampDraft !== null || transient.zoneDraft !== null || isZoneStaged(transient)
  );
}

/** Whether a zone has corners or rings, which undo takes back one by one. */
export function isDrawingZone({ zoneOutline }: Pick<TransientStoreState, "zoneOutline">): boolean {
  return isZoneStaged({ zoneOutline }) || (zoneOutline !== null && zoneOutline.corners.length > 0);
}

/** Whether undo and redo of the document are off: they would change it under a staged stamp or zones being edited or drawn. */
export function isHistoryLocked(transient: Pick<TransientStoreState, "stampDraft" | "zoneDraft" | "zoneOutline">): boolean {
  return transient.stampDraft !== null || transient.zoneDraft !== null || isDrawingZone(transient);
}

/** Zones of an image layer while they are hidden, shown and merged by hand. */
export interface ZoneDraftState {
  readonly imageId: string;
  readonly raster: ImageRaster;
  readonly picture: ZonePicture;
  /** The generator's settings, with the edits from before. */
  readonly options: ImageGeneratorOptions;
  readonly edits: readonly ZoneEdit[];
  /** The picture split with `edits` applied. */
  readonly zones: PictureZones;
  readonly hoveredZone: number | null;
  readonly isMerging: boolean;
  /** The zone to merge into the next one pressed. */
  readonly pickedZone: number | null;
}

/** Face Extrude preview: quad `[v0, v1, p1, p0]` pulled off boundary edge `edgeId`. */
export interface ExtrudeDraftState {
  readonly edgeId: string;
  readonly v0Id: string;
  readonly v1Id: string;
  readonly anchor: Vec2;
  readonly offset: Vec2;
  readonly normalLocked: boolean;
  readonly p0: Vec2;
  readonly p1: Vec2;
  /** Existing vertices `p0` / `p1` snap-weld onto, if any. */
  readonly weldV0Id: string | null;
  readonly weldV1Id: string | null;
  readonly valid: boolean;
  readonly error: string | null;
}

export interface SymmetryGizmoDragState {
  readonly kind: "origin" | "angle";
  readonly startPointer: Vec2;
  readonly startOrigin: Vec2;
  readonly startAngleDeg: number;
}

export interface HoverState {
  readonly hoveredVertexId: string | null;
  readonly hoveredEdgeId: string | null;
  readonly hoveredFaceId: string | null;
  readonly hoveredStrandId: string | null;
  /** The strand pass a click of the Width brush would paint. */
  readonly hoveredPassId: string | null;
  /** The half-edge on the side of the turn whose handle a press in Adjust mode would grab. */
  readonly hoveredTurnHalfEdgeId: string | null;
}

export const NO_HOVER: HoverState = {
  hoveredVertexId: null,
  hoveredEdgeId: null,
  hoveredFaceId: null,
  hoveredStrandId: null,
  hoveredPassId: null,
  hoveredTurnHalfEdgeId: null,
};

export type PointerKind = "mouse" | "touch" | "pen";

/** Missing or unknown `PointerEvent.pointerType` (synthetic events) counts as mouse. */
export function toPointerKind(pointerType: string | undefined): PointerKind {
  return pointerType === "touch" || pointerType === "pen" ? pointerType : "mouse";
}

/** Touch and pen have no hover: a press stands in for it and the release is the click. */
export function isDirectInput(pointerType: PointerKind | undefined): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

/** Whether the pen does the editing and fingers only pan, zoom and tap for undo or redo. */
export function isPenMode(transient: Pick<TransientStoreState, "penUsed" | "fingerDrawing">): boolean {
  return transient.penUsed && !transient.fingerDrawing;
}

/** Pointer driving the active tool on canvas. */
export interface ToolDragState {
  readonly pointerType: PointerKind;
}

/** What limited the last Fit Width, tied to the geometry it was measured on. */
export interface WidthPinchState {
  readonly pinch: RibbonPinch;
  readonly geometryVersion: number;
}

/** The last Fit Width pinch, or null once the knot has changed since. */
export function getVisibleWidthPinch(
  { widthPinch }: Pick<TransientStoreState, "widthPinch">,
  { geometryVersion }: { readonly geometryVersion: number },
): RibbonPinch | null {
  return widthPinch !== null && widthPinch.geometryVersion === geometryVersion ? widthPinch.pinch : null;
}

export interface TransientStoreState extends HoverState {
  readonly camera: CameraState;
  /** CSS size of the 2D canvas, null before its first layout. */
  readonly viewportSize: ViewportSize | null;
  /** `pointerType` of the latest pointerdown on the page, skipping touches in pen mode; drives input-aware hints. */
  readonly lastPointerType: PointerKind;
  /** Whether a pen has pressed the canvas since the page loaded. */
  readonly penUsed: boolean;
  /** Lets fingers use the tools even though a pen has been used. */
  readonly fingerDrawing: boolean;
  readonly pointerScreen: Vec2 | null;
  readonly pointerWorld: Vec2 | null;
  readonly vertexDrag: VertexDragState | null;
  readonly turnDrag: TurnDragState | null;
  /** Vertices picked with Select, which drag together; ids may be stale after an undo. */
  readonly selectedVertexIds: readonly string[];
  readonly marquee: MarqueeState | null;
  readonly drawDraft: DrawDraftState;
  readonly zoneOutline: ZoneOutlineState | null;
  readonly sketchDraft: SketchDraftState | null;
  readonly brushStroke: BrushStrokeState | null;
  readonly spacePanning: boolean;
  readonly coonsDraft: CoonsDraftState | null;
  readonly stampDraft: StampDraftState | null;
  readonly zoneDraft: ZoneDraftState | null;
  readonly extrudeDraft: ExtrudeDraftState | null;
  /** The edge picked first in Link mode, waiting for the second. */
  readonly linkStart: VertexPair | null;
  readonly symmetryGizmoDrag: SymmetryGizmoDragState | null;
  readonly toolDrag: ToolDragState | null;
  readonly widthPinch: WidthPinchState | null;
  /** The image layer whose zones are being woven in the background. */
  readonly weavingImageId: string | null;
  setCamera: (camera: CameraState) => void;
  setViewportSize: (viewportSize: ViewportSize) => void;
  setPointer: (pointerScreen: Vec2 | null, pointerWorld: Vec2 | null) => void;
  setLastPointerType: (lastPointerType: PointerKind) => void;
  notePenPress: () => void;
  setFingerDrawing: (fingerDrawing: boolean) => void;
  setHover: (patch: Partial<HoverState>) => void;
  clearHover: () => void;
  setVertexDrag: (vertexDrag: VertexDragState | null) => void;
  setTurnDrag: (turnDrag: TurnDragState | null) => void;
  setSelectedVertexIds: (selectedVertexIds: readonly string[]) => void;
  setMarquee: (marquee: MarqueeState | null) => void;
  setDrawDraft: (drawDraft: DrawDraftState) => void;
  resetDrawDraft: () => void;
  setZoneOutline: (zoneOutline: ZoneOutlineState | null) => void;
  setSketchDraft: (sketchDraft: SketchDraftState | null) => void;
  setBrushStroke: (brushStroke: BrushStrokeState | null) => void;
  setSpacePanning: (spacePanning: boolean) => void;
  setCoonsDraft: (coonsDraft: CoonsDraftState | null) => void;
  setStampDraft: (stampDraft: StampDraftState | null) => void;
  setZoneDraft: (zoneDraft: ZoneDraftState | null) => void;
  setExtrudeDraft: (extrudeDraft: ExtrudeDraftState | null) => void;
  setLinkStart: (linkStart: VertexPair | null) => void;
  setSymmetryGizmoDrag: (symmetryGizmoDrag: SymmetryGizmoDragState | null) => void;
  setToolDrag: (toolDrag: ToolDragState | null) => void;
  setWidthPinch: (widthPinch: WidthPinchState | null) => void;
  setWeavingImageId: (weavingImageId: string | null) => void;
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

const DEFAULT_COONS_WIDTH = 400;
const DEFAULT_COONS_HEIGHT = 300;

/** Start a Coons Patch draft from `preset`, centered on the world origin. */
export function createCoonsDraft(preset: CoonsPatchPreset = "rectangle", rows = 4, cols = 4): CoonsDraftState {
  for (const [label, value] of [["rows", rows], ["cols", cols]] as const) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`${label} must be a positive integer, received ${String(value)}`);
    }
  }
  return {
    rows,
    cols,
    preset,
    controls: createCoonsPatchPreset(preset, {
      width: DEFAULT_COONS_WIDTH,
      height: DEFAULT_COONS_HEIGHT,
      origin: { x: -DEFAULT_COONS_WIDTH / 2, y: -DEFAULT_COONS_HEIGHT / 2 },
    }),
    activeHandle: null,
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
    viewportSize: null,
    lastPointerType: "mouse",
    penUsed: false,
    fingerDrawing: false,
    pointerScreen: null,
    pointerWorld: null,
    ...NO_HOVER,
    vertexDrag: null,
    turnDrag: null,
    selectedVertexIds: [],
    marquee: null,
    drawDraft: createEmptyDrawDraft(),
    zoneOutline: null,
    sketchDraft: null,
    brushStroke: null,
    spacePanning: false,
    coonsDraft: null,
    stampDraft: null,
    zoneDraft: null,
    extrudeDraft: null,
    linkStart: null,
    symmetryGizmoDrag: null,
    toolDrag: null,
    widthPinch: null,
    weavingImageId: null,

    setCamera: (camera) => set({ camera: assertValidCamera(camera) }),
    setViewportSize: (viewportSize) => set({ viewportSize }),
    setPointer: (pointerScreen, pointerWorld) => set({ pointerScreen, pointerWorld }),
    setLastPointerType: (lastPointerType) =>
      set((state) => (lastPointerType === "touch" && isPenMode(state) ? state : { lastPointerType })),
    notePenPress: () => set((state) => (state.penUsed ? state : { penUsed: true })),
    setFingerDrawing: (fingerDrawing) => set({ fingerDrawing }),
    setHover: (patch) => set(patch),
    clearHover: () => set(NO_HOVER),
    setVertexDrag: (vertexDrag) => set({ vertexDrag }),
    setTurnDrag: (turnDrag) => set({ turnDrag }),
    setSelectedVertexIds: (selectedVertexIds) => set({ selectedVertexIds }),
    setMarquee: (marquee) => set({ marquee }),
    setDrawDraft: (drawDraft) => set({ drawDraft }),
    resetDrawDraft: () => set({ drawDraft: createEmptyDrawDraft() }),
    setZoneOutline: (zoneOutline) => set({ zoneOutline }),
    setSketchDraft: (sketchDraft) => set({ sketchDraft }),
    setBrushStroke: (brushStroke) => set({ brushStroke }),
    setSpacePanning: (spacePanning) => set({ spacePanning }),
    setCoonsDraft: (coonsDraft) => set({ coonsDraft }),
    setStampDraft: (stampDraft) => set({ stampDraft }),
    setZoneDraft: (zoneDraft) => set({ zoneDraft }),
    setExtrudeDraft: (extrudeDraft) => set({ extrudeDraft }),
    setLinkStart: (linkStart) => set({ linkStart }),
    setSymmetryGizmoDrag: (symmetryGizmoDrag) => set({ symmetryGizmoDrag }),
    setToolDrag: (toolDrag) => set({ toolDrag }),
    setWidthPinch: (widthPinch) => set({ widthPinch }),
    setWeavingImageId: (weavingImageId) => set({ weavingImageId }),
    resetTransientInteractions: () =>
      set({
        ...NO_HOVER,
        vertexDrag: null,
        turnDrag: null,
        selectedVertexIds: [],
        marquee: null,
        drawDraft: createEmptyDrawDraft(),
        zoneOutline: null,
        sketchDraft: null,
        brushStroke: null,
        spacePanning: false,
        coonsDraft: null,
        stampDraft: null,
        zoneDraft: null,
        extrudeDraft: null,
        linkStart: null,
        symmetryGizmoDrag: null,
        widthPinch: null,
      }),
  }));
}

export type TransientStore = ReturnType<typeof createTransientStore>;

export const useTransientStore = createTransientStore();
