import { create } from "zustand";
import {
  DEFAULT_DRAWN_ZONE_OPTIONS,
  DEFAULT_EXTRUSION_3D_OPTIONS,
  DEFAULT_STL_TARGET_WIDTH_MM,
  MAX_WIDTH_SCALE,
  MIN_WIDTH_SCALE,
  clamp,
  resolveExtrusion3dOptions,
  sanitizeExtrusion3dOptions,
} from "../core/index.ts";
import type {
  CoonsPatchPreset,
  CornerStyle,
  DrawnZoneOptions,
  FabricationSvgAppearance,
  FabricationSvgUnit,
  ResolvedExtrusion3dOptions,
  VertexCornerStyle,
} from "../core/index.ts";
import type { ThemePreference } from "./theme.ts";
import { DEFAULT_GENERATOR_OPTIONS, DEFAULT_IMAGE_GENERATOR_OPTIONS } from "./tools/generators.ts";
import type { GeneratorKind, GeneratorOptionsMap, ImageGeneratorOptions } from "./tools/generators.ts";
import { DEFAULT_SYMMETRY_CONFIG, resolveSymmetryConfig } from "./tools/symmetry.ts";
import type { SymmetryConfig } from "./tools/symmetry.ts";

export type ViewMode = "2d" | "3d";
export type ExportTabId = "visual" | "fabrication" | "mesh3d";
export type EditorTool = "select" | "draw" | "zone" | "sketch" | "breakline" | "strand" | "shape" | "deleteFace" | "extrude" | "pan";
export type DrawMode = "quad" | "polygon";
export type SketchMode = "freehand" | "line" | "erase";
/** Edge-state modes, plus `"flip"` (crossing chirality). */
export type BreaklineMode = "toggle" | "wall" | "cross" | "straight" | "flip";
/** `"width"` paints strand widths, `"cut"` cuts boundary edges, `"link"` joins two cuts. */
export type StrandMode = "width" | "cut" | "link";
/** `"edge"` paints the style of a wall edge (a Bend), `"vertex"` that of a wall corner (a Corner), `"adjust"` drags turns. */
export type ShapeMode = "edge" | "vertex" | "adjust";
/** What the active tool changes when it is pressed on the canvas. */
export type PaintTarget = "edgeState" | "flip" | "width" | "cut" | "link" | "edgeCorner" | "vertexCorner" | "face";
/** Bend (edge corner) brush style; `"default"` clears the override so the edge follows the global corner style. */
export type CornerBrushStyle = "default" | CornerStyle;
/** Corner (vertex corner) brush style; `"default"` clears the override so the vertex follows the global style. */
export type VertexCornerBrushStyle = "default" | VertexCornerStyle;

export const INSPECTOR_TABS = ["design", "style", "info"] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];

export const INSPECTOR_SECTION_IDS = [
  "layers",
  "extrusion3d",
  "stamp",
  "zone",
  "generate",
  "motifs",
  "ribbon",
  "shape",
  "appearance",
  "topology",
  "symmetry",
  "mesh",
] as const;
export type InspectorSectionId = (typeof INSPECTOR_SECTION_IDS)[number];
export type InspectorSections = Readonly<Record<InspectorSectionId, boolean>>;

export const DEFAULT_INSPECTOR_SECTIONS: InspectorSections = {
  layers: true,
  extrusion3d: true,
  stamp: true,
  zone: true,
  generate: false,
  motifs: false,
  ribbon: true,
  shape: true,
  appearance: true,
  topology: true,
  symmetry: true,
  mesh: true,
};

/** For a phone's bottom sheet: only what a task in progress needs starts expanded. */
export const COMPACT_INSPECTOR_SECTIONS: InspectorSections = {
  ...DEFAULT_INSPECTOR_SECTIONS,
  appearance: false,
  symmetry: false,
  mesh: false,
};

/** Read untrusted persisted section states over the defaults, or `null` if `value` is not a record. */
export function sanitizeInspectorSections(value: unknown): InspectorSections | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const sections = { ...DEFAULT_INSPECTOR_SECTIONS };
  for (const id of INSPECTOR_SECTION_IDS) {
    if (typeof rec[id] === "boolean") {
      sections[id] = rec[id];
    }
  }
  return sections;
}

export function isLayerMeshShown(ui: Pick<UiPreferences, "hiddenMeshLayers">, layerId: string): boolean {
  return !ui.hiddenMeshLayers.includes(layerId);
}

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
  mergeSilhouette: false,
  unit: "px",
  targetWidthText: "",
  meshWidthText: String(DEFAULT_STL_TARGET_WIDTH_MM),
};

export type PatternKind = GeneratorKind | "coonsPatch" | "image";

export interface CoonsSetup {
  readonly rows: number;
  readonly cols: number;
  readonly preset: CoonsPatchPreset;
}

/** What the Generate panel is set to, for every pattern. */
export interface GeneratorSettings {
  readonly pattern: PatternKind;
  readonly options: GeneratorOptionsMap;
  readonly coons: CoonsSetup;
  readonly image: ImageGeneratorOptions;
}

export const DEFAULT_GENERATOR_SETTINGS: GeneratorSettings = {
  pattern: "matrix",
  options: DEFAULT_GENERATOR_OPTIONS,
  coons: { rows: 4, cols: 6, preset: "rectangle" },
  image: DEFAULT_IMAGE_GENERATOR_OPTIONS,
};

export interface UiPreferences {
  readonly themePreference: ThemePreference;
  readonly vertexSnapEnabled: boolean;
  readonly vertexSnapRadiusPx: number;
  readonly gridSnapEnabled: boolean;
  readonly gridSpacing: number;
  /** Ids of the knot layers whose mesh is not drawn. */
  readonly hiddenMeshLayers: readonly string[];
  readonly showGrid: boolean;
  readonly allLayers3d: boolean;
  readonly showFabricationOutlines: boolean;
  readonly showTaitGraph: boolean;
  readonly showRedundantCrossings: boolean;
  readonly inspectorOpen: boolean;
  readonly inspectorTab: InspectorTab;
  readonly inspectorSections: InspectorSections;
  readonly symmetry: SymmetryConfig;
  readonly extrusion3d: Extrusion3dPreferences;
}

export interface UiStoreState extends UiPreferences {
  readonly viewMode: ViewMode;
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly sketchMode: SketchMode;
  readonly breaklineMode: BreaklineMode;
  readonly strandMode: StrandMode;
  readonly shapeMode: ShapeMode;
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
  readonly generatorSettings: GeneratorSettings;
  /** How the Zone tool weaves what it outlines. */
  readonly drawnZoneOptions: DrawnZoneOptions;
  readonly warningMessage: string | null;
  setViewMode: (mode: ViewMode) => void;
  setActiveTool: (tool: EditorTool) => void;
  setDrawMode: (mode: DrawMode) => void;
  setSketchMode: (mode: SketchMode) => void;
  setBreaklineMode: (mode: BreaklineMode) => void;
  setStrandMode: (mode: StrandMode) => void;
  setShapeMode: (mode: ShapeMode) => void;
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
  setLayerMeshShown: (layerId: string, shown: boolean) => void;
  toggleLayerMesh: (layerId: string) => void;
  setShowGrid: (show: boolean) => void;
  setAllLayers3d: (show: boolean) => void;
  toggleShowGrid: () => void;
  setShowFabricationOutlines: (show: boolean) => void;
  toggleShowFabricationOutlines: () => void;
  setShowTaitGraph: (show: boolean) => void;
  toggleShowTaitGraph: () => void;
  setShowRedundantCrossings: (show: boolean) => void;
  toggleShowRedundantCrossings: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspectorOpen: () => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setInspectorSections: (sections: InspectorSections) => void;
  setInspectorSectionOpen: (id: InspectorSectionId, open: boolean) => void;
  setSymmetry: (patch: Partial<SymmetryConfig>) => void;
  /** Move the symmetry origin back to (0, 0) and the angle to 0, keeping mode and order. */
  resetSymmetry: () => void;
  setExtrusion3d: (patch: Partial<Extrusion3dPreferences>) => void;
  resetExtrusion3d: () => void;
  setExportOptions: (patch: Partial<ExportOptionsState>) => void;
  setGeneratorSettings: (patch: Partial<GeneratorSettings>) => void;
  setDrawnZoneOptions: (patch: Partial<DrawnZoneOptions>) => void;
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

/** What the active tool and its mode paint, or `null` for a tool that does not paint. */
export function getPaintTarget(
  ui: Pick<UiStoreState, "activeTool" | "breaklineMode" | "strandMode" | "shapeMode">,
): PaintTarget | null {
  switch (ui.activeTool) {
    case "breakline":
      return ui.breaklineMode === "flip" ? "flip" : "edgeState";
    case "strand":
      return ui.strandMode;
    case "shape":
      return ui.shapeMode === "adjust" ? null : ui.shapeMode === "edge" ? "edgeCorner" : "vertexCorner";
    case "deleteFace":
      return "face";
    default:
      return null;
  }
}

/** Create the low-frequency studio UI store, completely outside undo history. */
export function createUiStore() {
  return create<UiStoreState>()((set, get) => ({
    viewMode: "2d",
    activeTool: "select",
    drawMode: "quad",
    sketchMode: "freehand",
    breaklineMode: "toggle",
    strandMode: "width",
    shapeMode: "edge",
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
    hiddenMeshLayers: [],
    showGrid: true,
    allLayers3d: true,
    showFabricationOutlines: false,
    showTaitGraph: false,
    showRedundantCrossings: false,
    inspectorOpen: true,
    inspectorTab: "design",
    inspectorSections: DEFAULT_INSPECTOR_SECTIONS,
    symmetry: DEFAULT_SYMMETRY_CONFIG,
    extrusion3d: DEFAULT_EXTRUSION_3D_PREFERENCES,
    exportOptions: DEFAULT_EXPORT_OPTIONS,
    generatorSettings: DEFAULT_GENERATOR_SETTINGS,
    drawnZoneOptions: DEFAULT_DRAWN_ZONE_OPTIONS,
    warningMessage: null,

    setViewMode: (viewMode) => set({ viewMode }),
    setActiveTool: (activeTool) => set({ activeTool }),
    setDrawMode: (drawMode) => set({ drawMode }),
    setSketchMode: (sketchMode) => set({ sketchMode }),
    setBreaklineMode: (breaklineMode) => set({ breaklineMode }),
    setStrandMode: (strandMode) => set({ strandMode }),
    setShapeMode: (shapeMode) => set({ shapeMode }),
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
    setLayerMeshShown: (layerId, shown) =>
      set((state) => {
        if (isLayerMeshShown(state, layerId) === shown) {
          return state;
        }
        const others = state.hiddenMeshLayers.filter((id) => id !== layerId);
        return { hiddenMeshLayers: shown ? others : [...others, layerId] };
      }),
    toggleLayerMesh: (layerId) => get().setLayerMeshShown(layerId, !isLayerMeshShown(get(), layerId)),
    setShowGrid: (showGrid) => set({ showGrid }),
    setAllLayers3d: (allLayers3d) => set({ allLayers3d }),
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
    setInspectorTab: (inspectorTab) => set({ inspectorTab }),
    setInspectorSections: (inspectorSections) => set({ inspectorSections }),
    setInspectorSectionOpen: (id, open) =>
      set((state) => ({ inspectorSections: { ...state.inspectorSections, [id]: open } })),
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
    setGeneratorSettings: (patch) =>
      set((state) => ({ generatorSettings: { ...state.generatorSettings, ...patch } })),
    setDrawnZoneOptions: (patch) => set((state) => ({ drawnZoneOptions: { ...state.drawnZoneOptions, ...patch } })),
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
        hiddenMeshLayers: s.hiddenMeshLayers,
        showGrid: s.showGrid,
        allLayers3d: s.allLayers3d,
        showFabricationOutlines: s.showFabricationOutlines,
        showTaitGraph: s.showTaitGraph,
        showRedundantCrossings: s.showRedundantCrossings,
        inspectorOpen: s.inspectorOpen,
        inspectorTab: s.inspectorTab,
        inspectorSections: s.inspectorSections,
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
      if (prefs.hiddenMeshLayers !== undefined) next.hiddenMeshLayers = prefs.hiddenMeshLayers;
      if (prefs.showGrid !== undefined) next.showGrid = prefs.showGrid;
      if (prefs.allLayers3d !== undefined) next.allLayers3d = prefs.allLayers3d;
      if (prefs.showFabricationOutlines !== undefined) {
        next.showFabricationOutlines = prefs.showFabricationOutlines;
      }
      if (prefs.showTaitGraph !== undefined) next.showTaitGraph = prefs.showTaitGraph;
      if (prefs.showRedundantCrossings !== undefined) {
        next.showRedundantCrossings = prefs.showRedundantCrossings;
      }
      if (prefs.inspectorOpen !== undefined) next.inspectorOpen = prefs.inspectorOpen;
      if (prefs.inspectorTab !== undefined) next.inspectorTab = prefs.inspectorTab;
      if (prefs.inspectorSections !== undefined) next.inspectorSections = prefs.inspectorSections;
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
