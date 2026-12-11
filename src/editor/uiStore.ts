import { create } from "zustand";
import type { ThemePreference } from "./theme.ts";

export type EditorTool = "select" | "draw" | "breakline" | "deleteFace" | "pan";
export type DrawMode = "quad" | "polygon";
export type BreaklineMode = "toggle" | "wall" | "cross" | "straight";

export const MIN_VERTEX_SNAP_RADIUS_PX = 4;
export const MAX_VERTEX_SNAP_RADIUS_PX = 40;

export interface UiPreferences {
  readonly themePreference: ThemePreference;
  readonly customInkColor: string | null;
  readonly customBackgroundColor: string | null;
  readonly colorByStrand: boolean;
  readonly vertexSnapEnabled: boolean;
  readonly vertexSnapRadiusPx: number;
  readonly gridSnapEnabled: boolean;
  readonly gridSpacing: number;
  readonly showMeshOverlay: boolean;
  readonly showGrid: boolean;
  readonly inspectorOpen: boolean;
}

export interface UiStoreState extends UiPreferences {
  readonly activeTool: EditorTool;
  readonly drawMode: DrawMode;
  readonly breaklineMode: BreaklineMode;
  readonly pinnedStrandId: string | null;
  readonly systemDark: boolean;
  readonly warningMessage: string | null;
  setActiveTool: (tool: EditorTool) => void;
  setDrawMode: (mode: DrawMode) => void;
  setBreaklineMode: (mode: BreaklineMode) => void;
  setPinnedStrandId: (strandId: string | null) => void;
  togglePinnedStrandId: (strandId: string) => void;
  setThemePreference: (pref: ThemePreference) => void;
  setSystemDark: (systemDark: boolean) => void;
  setCustomInkColor: (color: string | null) => void;
  setCustomBackgroundColor: (color: string | null) => void;
  resetColorsToTheme: () => void;
  setColorByStrand: (enabled: boolean) => void;
  toggleColorByStrand: () => void;
  setVertexSnapEnabled: (enabled: boolean) => void;
  toggleVertexSnapEnabled: () => void;
  setVertexSnapRadiusPx: (radiusPx: number) => void;
  setGridSnapEnabled: (enabled: boolean) => void;
  toggleGridSnapEnabled: () => void;
  setGridSpacing: (spacing: number) => void;
  setShowMeshOverlay: (show: boolean) => void;
  toggleShowMeshOverlay: () => void;
  setShowGrid: (show: boolean) => void;
  toggleShowGrid: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspectorOpen: () => void;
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

/** Create the low-frequency studio UI store, completely outside undo history. */
export function createUiStore() {
  return create<UiStoreState>()((set, get) => ({
    activeTool: "select",
    drawMode: "quad",
    breaklineMode: "toggle",
    pinnedStrandId: null,
    themePreference: "system",
    systemDark: false,
    customInkColor: null,
    customBackgroundColor: null,
    colorByStrand: false,
    vertexSnapEnabled: true,
    vertexSnapRadiusPx: 12,
    gridSnapEnabled: false,
    gridSpacing: 25,
    showMeshOverlay: true,
    showGrid: true,
    inspectorOpen: true,
    warningMessage: null,

    setActiveTool: (activeTool) => set({ activeTool }),
    setDrawMode: (drawMode) => set({ drawMode }),
    setBreaklineMode: (breaklineMode) => set({ breaklineMode }),
    setPinnedStrandId: (pinnedStrandId) => set({ pinnedStrandId }),
    togglePinnedStrandId: (strandId) =>
      set((state) => ({
        pinnedStrandId: state.pinnedStrandId === strandId ? null : strandId,
      })),
    setThemePreference: (themePreference) => set({ themePreference }),
    setSystemDark: (systemDark) => set({ systemDark }),
    setCustomInkColor: (customInkColor) => set({ customInkColor }),
    setCustomBackgroundColor: (customBackgroundColor) => set({ customBackgroundColor }),
    resetColorsToTheme: () => set({ customInkColor: null, customBackgroundColor: null }),
    setColorByStrand: (colorByStrand) => set({ colorByStrand }),
    toggleColorByStrand: () => set((state) => ({ colorByStrand: !state.colorByStrand })),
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
    toggleShowGrid: () => set((state) => ({ showGrid: !state.showGrid })),
    setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
    toggleInspectorOpen: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
    setWarningMessage: (warningMessage) => set({ warningMessage }),
    clearWarning: () => set({ warningMessage: null }),

    extractUiPreferences: () => {
      const s = get();
      return {
        themePreference: s.themePreference,
        customInkColor: s.customInkColor,
        customBackgroundColor: s.customBackgroundColor,
        colorByStrand: s.colorByStrand,
        vertexSnapEnabled: s.vertexSnapEnabled,
        vertexSnapRadiusPx: s.vertexSnapRadiusPx,
        gridSnapEnabled: s.gridSnapEnabled,
        gridSpacing: s.gridSpacing,
        showMeshOverlay: s.showMeshOverlay,
        showGrid: s.showGrid,
        inspectorOpen: s.inspectorOpen,
      };
    },
    applyUiPreferences: (prefs) => {
      const next: { -readonly [K in keyof UiPreferences]?: UiPreferences[K] } = {};
      if (prefs.themePreference !== undefined) next.themePreference = prefs.themePreference;
      if (prefs.customInkColor !== undefined) next.customInkColor = prefs.customInkColor;
      if (prefs.customBackgroundColor !== undefined) {
        next.customBackgroundColor = prefs.customBackgroundColor;
      }
      if (prefs.colorByStrand !== undefined) next.colorByStrand = prefs.colorByStrand;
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
      if (prefs.inspectorOpen !== undefined) next.inspectorOpen = prefs.inspectorOpen;
      set(next);
    },
  }));
}

export type UiStore = ReturnType<typeof createUiStore>;

export const useUiStore = createUiStore();
