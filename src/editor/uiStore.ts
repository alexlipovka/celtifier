import { create } from "zustand";
import {
  DEFAULT_EXTRUSION_3D_OPTIONS,
  DEFAULT_STL_TARGET_WIDTH_MM,
  MAX_WIDTH_SCALE,
  MIN_WIDTH_SCALE,
  clamp,
  resolveExtrusion3dOptions,
  sanitizeExtrusion3dOptions,
} from "../core/index.ts";
import type {
  CornerJoin,
  CornerStyle,
  FabricationSvgAppearance,
  FabricationSvgUnit,
  ResolvedExtrusion3dOptions,
  VertexCornerStyle,
} from "../core/index.ts";
import type { ThemePreference } from "./theme.ts";
import { DEFAULT_SYMMETRY_CONFIG, resolveSymmetryConfig } from "./tools/symmetry.ts";
import type { SymmetryConfig } from "./tools/symmetry.ts";

export type ViewMode = "2d" | "3d";
export type ExportTabId = "visual" | "fabrication" | "mesh3d";
export type EditorTool = "select" | "draw" | "sketch" | "breakline" | "deleteFace" | "extrude" | "vertexCorner" | "pan";
export type DrawMode = "quad" | "polygon";
export type SketchMode = "freehand" | "line" | "erase";
/**
 * Edge-state modes, plus `"corner"` (wall corner overrides), `"width"` (strand widths), `"flip"` (crossing chirality),
 * `"cut"` (boundary cuts), and `"link"` (joining two cuts).
 */
export type BreaklineMode = "toggle" | "wall" | "cross" | "straight" | "corner" | "width" | "flip" | "cut" | "link";
/** Corner brush style; `"default"` clears the override so the edge follows the global corner style. */
export type CornerBrushStyle = "default" | CornerStyle;
/** Vertex Corner brush style; `"default"` clears the override so the vertex follows the global style. */
export type VertexCornerBrushStyle = "default" | VertexCornerStyle;

export const MIN_VERTEX_SNAP_RADIUS_PX = 4;
export const MAX_VERTEX_SNAP_RADIUS_PX = 40;

export type Extrusion3dPreferences = Omit<ResolvedExtrusion3dOptions, "ribbonStroke"> & {
  readonly wireframe: boolean;
};

const { ribbonStroke: _defaultRibbonStroke, ...DEFAULT_CORE_EXTRUSION_3D } =
  DEFAULT_EXTRUSION_3D_OPTIONS;

export const DEFAULT_EXTRUSION_3D_PREFERENCES: Extrusion3dPreferences = {
  ...DEFAULT_CORE_EXTRUSION_3D,
  wireframe: false,
};

export interface ExportOptionsState {
  readonly activeTab: ExportTabId;
  readonly padding: number;
  readonly transparentBackground: boolean;
  readonly appearance: FabricationSvgAppearance;
  /** `null` follows the project's ribbon corner join. */
  readonly cornerJoin: CornerJoin | null;
  readonly mergeSilhouette: boolean;
  readonly unit: FabricationSvgUnit;
  readonly targetWidthText: string;
  readonly meshWidthText: string;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptionsState = {
  activeTab: "visual",
  padding: 16,
  transparentBackground: false,
  appearance: "hairline",
  cornerJoin: null,
  mergeSilhouette: false,
  unit: "px",
  targetWidthText: "",
  meshWidthText: String(DEFAULT_STL_TARGET_WIDTH_MM),
};

export interface UiPreferences {
  readonly themePreference: ThemePreference;
  readonly vertexSnapEnabled: boolean;
  readonly vertexSnapRadiusPx: number;
  readonly gridSnapEnabled: boolean;
  readonly gridSpacing: number;
  readonly showMeshOverlay: boolean;
  readonly showGrid: boolean;
  readonly showReferenceImage: boolean;
  readonly showFabricationOutlines: boolean;
  readonly showTaitGraph: boolean;
  readonly showRedundantCrossings: boolean;
  readonly inspectorOpen: boolean;
  readonly toolRailOpen: boolean;
  readonly actionBarOpen: boolean;
  readonly symmetry: SymmetryConfig;
  readonly extrusion3d: Extrusion3dPreferences;
}

export interface UiStoreState extends UiPreferences {
  readonly viewMode: ViewMode;
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly sketchMode: SketchMode;
  readonly breaklineMode: BreaklineMode;
  readonly cornerBrushStyle: CornerBrushStyle;
  readonly vertexCornerBrushStyle: VertexCornerBrushStyle;
  /** Width the Width brush gives a strand, as a multiple of the global one; 1 clears the override. */
  readonly widthBrushScale: number;
  /** Symmetry-gizmo angle drags snap to 15 degrees; Shift inverts while held. */
  readonly snapAngle: boolean;
  /** Extrude drags lock to the edge's outward normal; Shift inverts while held. */
  readonly lockToNormal: boolean;
  readonly pinnedStrandId: string | null;
  readonly systemDark: boolean;
  readonly exportOptions: ExportOptionsState;
  readonly warningMessage: string | null;
  setViewMode: (mode: ViewMode) => void;
  setActiveTool: (tool: EditorTool) => void;
  setDrawMode: (mode: DrawMode) => void;
  setSketchMode: (mode: SketchMode) => void;
  setBreaklineMode: (mode: BreaklineMode) => void;
  setCornerBrushStyle: (style: CornerBrushStyle) => void;
  setVertexCornerBrushStyle: (style: VertexCornerBrushStyle) => void;
  setWidthBrushScale: (scale: number) => void;
  setSnapAngle: (snapAngle: boolean) => void;
  setLockToNormal: (lockToNormal: boolean) => void;
  setPinnedStrandId: (strandId: string | null) => void;
  togglePinnedStrandId: (strandId: string) => void;
  setThemePreference: (pref: ThemePreference) => void;
  setSystemDark: (systemDark: boolean) => void;
  setVertexSnapEnabled: (enabled: boolean) => void;
  toggleVertexSnapEnabled: () => void;
  setVertexSnapRadiusPx: (radiusPx: number) => void;
  setGridSnapEnabled: (enabled: boolean) => void;
  toggleGridSnapEnabled: () => void;
  setGridSpacing: (spacing: number) => void;
  setShowMeshOverlay: (show: boolean) => void;
  toggleShowMeshOverlay: () => void;
  setShowGrid: (show: boolean) => void;
  setShowReferenceImage: (show: boolean) => void;
  toggleShowGrid: () => void;
  setShowFabricationOutlines: (show: boolean) => void;
  toggleShowFabricationOutlines: () => void;
  setShowTaitGraph: (show: boolean) => void;
  toggleShowTaitGraph: () => void;
  setShowRedundantCrossings: (show: boolean) => void;
  toggleShowRedundantCrossings: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspectorOpen: () => void;
  setToolRailOpen: (open: boolean) => void;
  setActionBarOpen: (open: boolean) => void;
  setSymmetry: (patch: Partial<SymmetryConfig>) => void;
  /** Move the symmetry origin back to (0, 0) and the angle to 0, keeping mode and order. */
  resetSymmetry: () => void;
  setExtrusion3d: (patch: Partial<Extrusion3dPreferences>) => void;
  resetExtrusion3d: () => void;
  setExportOptions: (patch: Partial<ExportOptionsState>) => void;
  setWarningMessage: (message: string | null) => void;
  clearWarning: () => void;
  extractUiPreferences: () => UiPreferences;
  applyUiPreferences: (prefs: Partial<UiPreferences>) => void;
}

/** Return a clamped snap radius in `[MIN_VERTEX_SNAP_RADIUS_PX, MAX_VERTEX_SNAP_RADIUS_PX]`, or `null` if invalid. */
export function sanitizeSnapRadius(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(MAX_VERTEX_SNAP_RADIUS_PX, Math.max(MIN_VERTEX_SNAP_RADIUS_PX, value));
}

/** Clamp a finite vertex snap radius to allowed bounds, throwing on non-finite values. */
export function clampSnapRadius(radiusPx: number): number {
  const sanitized = sanitizeSnapRadius(radiusPx);
  if (sanitized === null) {
    throw new Error(`vertexSnapRadiusPx must be a finite number, received ${String(radiusPx)}`);
  }
  return sanitized;
}

/** Return `value` if it is a finite positive grid spacing, or `null` if invalid. */
export function sanitizeGridSpacing(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

/** Validate that `spacing` is a finite number > 0, throwing otherwise. */
export function validateGridSpacing(spacing: number): number {
  const sanitized = sanitizeGridSpacing(spacing);
  if (sanitized === null) {
    throw new Error(`gridSpacing must be a finite number > 0, received ${String(spacing)}`);
  }
  return sanitized;
}

/** Merge partial 3D extrusion preferences with defaults and validate all fields. */
export function resolveExtrusion3dPreferences(
  prefs?: Partial<Extrusion3dPreferences>,
): Extrusion3dPreferences {
  const { ribbonStroke: _ribbonStroke, ...core } = resolveExtrusion3dOptions(prefs);
  const wireframe = prefs?.wireframe ?? DEFAULT_EXTRUSION_3D_PREFERENCES.wireframe;
  if (typeof wireframe !== "boolean") {
    throw new Error(`wireframe must be a boolean, received ${String(wireframe)}`);
  }
  return { ...core, wireframe };
}

/** Sanitize untrusted persisted `extrusion3d` data field-by-field, falling back to defaults. */
export function sanitizeExtrusion3dPreferences(value: unknown): Extrusion3dPreferences | null {
  const sanitized = sanitizeExtrusion3dOptions(value);
  if (sanitized === null) {
    return null;
  }
  const { ribbonStroke: _ribbonStroke, ...core } = sanitized;
  const rec = value as Record<string, unknown>;
  return {
    ...core,
    wireframe:
      typeof rec.wireframe === "boolean"
        ? rec.wireframe
        : DEFAULT_EXTRUSION_3D_PREFERENCES.wireframe,
  };
}

/** Create the low-frequency studio UI store, completely outside undo history. */
export function createUiStore() {
  return create<UiStoreState>()((set, get) => ({
    viewMode: "2d",
    activeTool: "select",
    drawMode: "quad",
    sketchMode: "freehand",
    breaklineMode: "toggle",
    cornerBrushStyle: "default",
    vertexCornerBrushStyle: "default",
    widthBrushScale: 1.5,
    snapAngle: false,
    lockToNormal: false,
    pinnedStrandId: null,
    themePreference: "system",
    systemDark: false,
    vertexSnapEnabled: true,
    vertexSnapRadiusPx: 12,
    gridSnapEnabled: false,
    gridSpacing: 25,
    showMeshOverlay: true,
    showGrid: true,
    showReferenceImage: true,
    showFabricationOutlines: false,
    showTaitGraph: false,
    showRedundantCrossings: false,
    inspectorOpen: true,
    toolRailOpen: true,
    actionBarOpen: true,
    symmetry: DEFAULT_SYMMETRY_CONFIG,
    extrusion3d: DEFAULT_EXTRUSION_3D_PREFERENCES,
    exportOptions: DEFAULT_EXPORT_OPTIONS,
    warningMessage: null,

    setViewMode: (viewMode) => set({ viewMode }),
    setActiveTool: (activeTool) => set({ activeTool }),
    setDrawMode: (drawMode) => set({ drawMode }),
    setSketchMode: (sketchMode) => set({ sketchMode }),
    setBreaklineMode: (breaklineMode) => set({ breaklineMode }),
    setCornerBrushStyle: (cornerBrushStyle) => set({ cornerBrushStyle }),
    setVertexCornerBrushStyle: (vertexCornerBrushStyle) => set({ vertexCornerBrushStyle }),
    setWidthBrushScale: (scale) => set({ widthBrushScale: clamp(scale, MIN_WIDTH_SCALE, MAX_WIDTH_SCALE) }),
    setSnapAngle: (snapAngle) => set({ snapAngle }),
    setLockToNormal: (lockToNormal) => set({ lockToNormal }),
    setPinnedStrandId: (pinnedStrandId) => set({ pinnedStrandId }),
    togglePinnedStrandId: (strandId) =>
      set((state) => ({
        pinnedStrandId: state.pinnedStrandId === strandId ? null : strandId,
      })),
    setThemePreference: (themePreference) => set({ themePreference }),
    setSystemDark: (systemDark) => set({ systemDark }),
    setVertexSnapEnabled: (vertexSnapEnabled) => set({ vertexSnapEnabled }),
    toggleVertexSnapEnabled: () =>
      set((state) => ({ vertexSnapEnabled: !state.vertexSnapEnabled })),
    setVertexSnapRadiusPx: (radiusPx) => set({ vertexSnapRadiusPx: clampSnapRadius(radiusPx) }),
    setGridSnapEnabled: (gridSnapEnabled) => set({ gridSnapEnabled }),
    toggleGridSnapEnabled: () => set((state) => ({ gridSnapEnabled: !state.gridSnapEnabled })),
    setGridSpacing: (spacing) => set({ gridSpacing: validateGridSpacing(spacing) }),
    setShowMeshOverlay: (showMeshOverlay) => set({ showMeshOverlay }),
    toggleShowMeshOverlay: () => set((state) => ({ showMeshOverlay: !state.showMeshOverlay })),
    setShowGrid: (showGrid) => set({ showGrid }),
    setShowReferenceImage: (showReferenceImage) => set({ showReferenceImage }),
    toggleShowGrid: () => set((state) => ({ showGrid: !state.showGrid })),
    setShowFabricationOutlines: (showFabricationOutlines) => set({ showFabricationOutlines }),
    toggleShowFabricationOutlines: () =>
      set((state) => ({ showFabricationOutlines: !state.showFabricationOutlines })),
    setShowTaitGraph: (showTaitGraph) => set({ showTaitGraph }),
    toggleShowTaitGraph: () => set((state) => ({ showTaitGraph: !state.showTaitGraph })),
    setShowRedundantCrossings: (showRedundantCrossings) => set({ showRedundantCrossings }),
    toggleShowRedundantCrossings: () =>
      set((state) => ({ showRedundantCrossings: !state.showRedundantCrossings })),
    setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
    toggleInspectorOpen: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
    setToolRailOpen: (toolRailOpen) => set({ toolRailOpen }),
    setActionBarOpen: (actionBarOpen) => set({ actionBarOpen }),
    setSymmetry: (patch) => set({ symmetry: resolveSymmetryConfig({ ...get().symmetry, ...patch }) }),
    resetSymmetry: () =>
      set({
        symmetry: {
          ...get().symmetry,
          origin: DEFAULT_SYMMETRY_CONFIG.origin,
          angleDeg: DEFAULT_SYMMETRY_CONFIG.angleDeg,
        },
      }),
    setExtrusion3d: (patch) =>
      set({ extrusion3d: resolveExtrusion3dPreferences({ ...get().extrusion3d, ...patch }) }),
    resetExtrusion3d: () => set({ extrusion3d: DEFAULT_EXTRUSION_3D_PREFERENCES }),
    setExportOptions: (patch) =>
      set((state) => {
        const nextPadding =
          patch.padding !== undefined && Number.isFinite(patch.padding) && patch.padding >= 0
            ? patch.padding
            : state.exportOptions.padding;
        return {
          exportOptions: {
            ...state.exportOptions,
            ...patch,
            padding: nextPadding,
          },
        };
      }),
    setWarningMessage: (warningMessage) => set({ warningMessage }),
    clearWarning: () => set({ warningMessage: null }),

    extractUiPreferences: () => {
      const s = get();
      return {
        themePreference: s.themePreference,
        vertexSnapEnabled: s.vertexSnapEnabled,
        vertexSnapRadiusPx: s.vertexSnapRadiusPx,
        gridSnapEnabled: s.gridSnapEnabled,
        gridSpacing: s.gridSpacing,
        showMeshOverlay: s.showMeshOverlay,
        showGrid: s.showGrid,
        showReferenceImage: s.showReferenceImage,
        showFabricationOutlines: s.showFabricationOutlines,
        showTaitGraph: s.showTaitGraph,
        showRedundantCrossings: s.showRedundantCrossings,
        inspectorOpen: s.inspectorOpen,
        toolRailOpen: s.toolRailOpen,
        actionBarOpen: s.actionBarOpen,
        symmetry: s.symmetry,
        extrusion3d: s.extrusion3d,
      };
    },
    applyUiPreferences: (prefs) => {
      const next: { -readonly [K in keyof UiPreferences]?: UiPreferences[K] } = {};
      if (prefs.themePreference !== undefined) next.themePreference = prefs.themePreference;
      if (prefs.vertexSnapEnabled !== undefined) next.vertexSnapEnabled = prefs.vertexSnapEnabled;
      if (prefs.vertexSnapRadiusPx !== undefined) {
        next.vertexSnapRadiusPx = clampSnapRadius(prefs.vertexSnapRadiusPx);
      }
      if (prefs.gridSnapEnabled !== undefined) next.gridSnapEnabled = prefs.gridSnapEnabled;
      if (prefs.gridSpacing !== undefined) {
        next.gridSpacing = validateGridSpacing(prefs.gridSpacing);
      }
      if (prefs.showMeshOverlay !== undefined) next.showMeshOverlay = prefs.showMeshOverlay;
      if (prefs.showGrid !== undefined) next.showGrid = prefs.showGrid;
      if (prefs.showReferenceImage !== undefined) next.showReferenceImage = prefs.showReferenceImage;
      if (prefs.showFabricationOutlines !== undefined) {
        next.showFabricationOutlines = prefs.showFabricationOutlines;
      }
      if (prefs.showTaitGraph !== undefined) next.showTaitGraph = prefs.showTaitGraph;
      if (prefs.showRedundantCrossings !== undefined) {
        next.showRedundantCrossings = prefs.showRedundantCrossings;
      }
      if (prefs.inspectorOpen !== undefined) next.inspectorOpen = prefs.inspectorOpen;
      if (prefs.toolRailOpen !== undefined) next.toolRailOpen = prefs.toolRailOpen;
      if (prefs.actionBarOpen !== undefined) next.actionBarOpen = prefs.actionBarOpen;
      if (prefs.symmetry !== undefined) next.symmetry = resolveSymmetryConfig(prefs.symmetry);
      if (prefs.extrusion3d !== undefined) {
        next.extrusion3d = resolveExtrusion3dPreferences(prefs.extrusion3d);
      }
      set(next);
    },
  }));
}

export type UiStore = ReturnType<typeof createUiStore>;

export const useUiStore = createUiStore();
