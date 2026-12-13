import { HalfEdgeMesh, deserializeProject, resolveProjectStyle, serializeProject } from "../core/index.ts";
import type { ProjectStyle } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { createInitialProject } from "./pipeline.ts";
import { withMesh } from "./projectEdits.ts";
import type { ThemePreference } from "./theme.ts";
import { resolveSymmetryConfig } from "./tools/symmetry.ts";
import type { SymmetryConfig } from "./tools/symmetry.ts";
import {
  sanitizeExtrusion3dPreferences,
  sanitizeGridSpacing,
  sanitizeInspectorSections,
  sanitizeSnapRadius,
} from "./uiStore.ts";
import type { UiPreferences } from "./uiStore.ts";

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The page's local storage, or null where the browser blocks it (reading the property then throws). */
export function getBrowserStorage(): StorageAdapter | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const PROJECT_STORAGE_KEY = "celtifier:v2:project";
export const UI_PREFS_STORAGE_KEY = "celtifier:v2:ui-prefs";

export interface LoadedWorkspace {
  readonly project: ProjectData;
  readonly uiPrefs: Partial<UiPreferences>;
  readonly warning: string | null;
}

const VALID_THEME_PREFERENCES: ReadonlySet<string> = new Set<ThemePreference>([
  "system",
  "light",
  "dark",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableColor(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.trim().length > 0);
}

function parsePrefsRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeSymmetry(value: unknown): SymmetryConfig | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  try {
    return resolveSymmetryConfig(value as Partial<SymmetryConfig>);
  } catch {
    return null;
  }
}

/** Style patch from the legacy color keys of ui-prefs, which a v1 project adopts on load. */
function legacyStylePatch(parsed: Record<string, unknown>): Partial<ProjectStyle> {
  const patch: { -readonly [K in keyof ProjectStyle]?: ProjectStyle[K] } = {};
  if (isNullableColor(parsed.customInkColor)) {
    patch.inkColor = parsed.customInkColor;
  }
  if (isNullableColor(parsed.customBackgroundColor)) {
    patch.backgroundColor = parsed.customBackgroundColor;
  }
  if (typeof parsed.colorByStrand === "boolean") {
    patch.colorMode = parsed.colorByStrand ? "palette" : "single";
  }
  return patch;
}

function isV1ProjectJson(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) && parsed.version === 1;
  } catch {
    return false;
  }
}

function parseUiPreferences(parsed: Record<string, unknown>): Partial<UiPreferences> {
  const prefs: { -readonly [K in keyof UiPreferences]?: UiPreferences[K] } = {};

  if (typeof parsed.themePreference === "string" && VALID_THEME_PREFERENCES.has(parsed.themePreference)) {
    prefs.themePreference = parsed.themePreference as ThemePreference;
  }
  const symmetry = sanitizeSymmetry(parsed.symmetry);
  if (symmetry !== null) {
    prefs.symmetry = symmetry;
  }
  if (typeof parsed.vertexSnapEnabled === "boolean") {
    prefs.vertexSnapEnabled = parsed.vertexSnapEnabled;
  }
  const snapRadius = sanitizeSnapRadius(parsed.vertexSnapRadiusPx);
  if (snapRadius !== null) {
    prefs.vertexSnapRadiusPx = snapRadius;
  }
  if (typeof parsed.gridSnapEnabled === "boolean") {
    prefs.gridSnapEnabled = parsed.gridSnapEnabled;
  }
  const gridSpacing = sanitizeGridSpacing(parsed.gridSpacing);
  if (gridSpacing !== null) {
    prefs.gridSpacing = gridSpacing;
  }
  if (typeof parsed.showMeshOverlay === "boolean") {
    prefs.showMeshOverlay = parsed.showMeshOverlay;
  }
  if (typeof parsed.showGrid === "boolean") {
    prefs.showGrid = parsed.showGrid;
  }
  if (typeof parsed.showReferenceImage === "boolean") {
    prefs.showReferenceImage = parsed.showReferenceImage;
  }
  if (typeof parsed.showFabricationOutlines === "boolean") {
    prefs.showFabricationOutlines = parsed.showFabricationOutlines;
  }
  if (typeof parsed.showTaitGraph === "boolean") {
    prefs.showTaitGraph = parsed.showTaitGraph;
  }
  if (typeof parsed.showRedundantCrossings === "boolean") {
    prefs.showRedundantCrossings = parsed.showRedundantCrossings;
  }
  if (typeof parsed.inspectorOpen === "boolean") {
    prefs.inspectorOpen = parsed.inspectorOpen;
  }
  const inspectorSections = sanitizeInspectorSections(parsed.inspectorSections);
  if (inspectorSections !== null) {
    prefs.inspectorSections = inspectorSections;
  }
  if (typeof parsed.toolRailOpen === "boolean") {
    prefs.toolRailOpen = parsed.toolRailOpen;
  }
  if (typeof parsed.actionBarOpen === "boolean") {
    prefs.actionBarOpen = parsed.actionBarOpen;
  }
  const extrusion3d = sanitizeExtrusion3dPreferences(parsed.extrusion3d);
  if (extrusion3d !== null) {
    prefs.extrusion3d = extrusion3d;
  }

  return prefs;
}

function safeReadStorage(
  storage: StorageAdapter,
  key: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  try {
    return { ok: true, value: storage.getItem(key) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

/**
 * Load the persisted project and UI preferences from storage, falling back
 * to a fresh initial project with a recoverable warning if the project is unreadable or corrupt.
 */
export function loadWorkspace(storage: StorageAdapter | null): LoadedWorkspace {
  if (!storage) {
    return {
      project: createInitialProject(),
      uiPrefs: {},
      warning: null,
    };
  }

  const prefsRead = safeReadStorage(storage, UI_PREFS_STORAGE_KEY);
  const prefsRecord = prefsRead.ok ? parsePrefsRecord(prefsRead.value) : {};
  const uiPrefs = parseUiPreferences(prefsRecord);

  const projectRead = safeReadStorage(storage, PROJECT_STORAGE_KEY);
  if (!projectRead.ok) {
    return {
      project: createInitialProject(),
      uiPrefs,
      warning: `Could not read saved project from storage (${projectRead.error}). Loaded a fresh workspace.`,
    };
  }

  if (projectRead.value === null) {
    return {
      project: createInitialProject(),
      uiPrefs,
      warning: null,
    };
  }

  try {
    let project = deserializeProject(projectRead.value);
    if (isV1ProjectJson(projectRead.value)) {
      project = { ...project, style: resolveProjectStyle({ ...project.style, ...legacyStylePatch(prefsRecord) }) };
    }
    return {
      project,
      uiPrefs,
      warning: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      project: createInitialProject(),
      uiPrefs,
      warning: `Saved project data could not be restored (${message}). Loaded a fresh workspace.`,
    };
  }
}

export interface AutosaveOptions {
  readonly debounceMs?: number;
}

export interface AutosaveController {
  flush(): void;
  dispose(): void;
}

const DEFAULT_AUTOSAVE_DEBOUNCE_MS = 300;

function safeWriteStorage(storage: StorageAdapter, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore storage write failures (e.g. quota exceeded or private browsing restrictions).
  }
}

/**
 * Subscribe to document and UI stores to persist project JSON (debounced) and UI preferences
 * into separate storage keys without ever embedding UI preferences in project data.
 */
export function createAutosaveController(
  ctx: EditorContext,
  storage: StorageAdapter | null,
  options?: AutosaveOptions,
): AutosaveController {
  if (!storage) {
    return {
      flush: () => {},
      dispose: () => {},
    };
  }

  const rawDebounce = options?.debounceMs ?? DEFAULT_AUTOSAVE_DEBOUNCE_MS;
  const debounceMs = Number.isFinite(rawDebounce) && rawDebounce >= 0 ? rawDebounce : DEFAULT_AUTOSAVE_DEBOUNCE_MS;

  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSavedProject: ProjectData = ctx.doc.getState().project;
  let lastSavedPrefsJson: string = JSON.stringify(ctx.ui.getState().extractUiPreferences());

  const clearPendingTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const writeProjectIfChanged = (): void => {
    if (disposed) {
      return;
    }
    const current = ctx.doc.getState().project;
    if (current === lastSavedProject) {
      return;
    }
    try {
      const json = serializeProject(current);
      safeWriteStorage(storage, PROJECT_STORAGE_KEY, json);
    } catch {
      // Ignore serialization errors during live edits; next valid commit/flush can persist.
      return;
    }
    lastSavedProject = current;
  };

  const unsubDoc = ctx.doc.subscribe((state) => {
    if (disposed) {
      return;
    }
    if (state.project === lastSavedProject) {
      clearPendingTimer();
      return;
    }
    clearPendingTimer();
    timer = setTimeout(() => {
      timer = null;
      writeProjectIfChanged();
    }, debounceMs);
  });

  const unsubUi = ctx.ui.subscribe((state) => {
    if (disposed) {
      return;
    }
    const nextPrefsJson = JSON.stringify(state.extractUiPreferences());
    if (nextPrefsJson === lastSavedPrefsJson) {
      return;
    }
    safeWriteStorage(storage, UI_PREFS_STORAGE_KEY, nextPrefsJson);
    lastSavedPrefsJson = nextPrefsJson;
  });

  return {
    flush: (): void => {
      if (disposed) {
        return;
      }
      clearPendingTimer();
      writeProjectIfChanged();
    },
    dispose: (): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      clearPendingTimer();
      unsubDoc();
      unsubUi();
    },
  };
}

/**
 * Save pending edits when the page is hidden or left; returns a function that stops this.
 * Hiding counts because iPadOS closes a swiped-away app without any later event.
 */
export function flushOnPageHide(autosave: AutosaveController, win: Window): () => void {
  const onPageHide = (): void => autosave.flush();
  const onVisibilityChange = (): void => {
    if (win.document.visibilityState === "hidden") {
      autosave.flush();
    }
  };
  win.addEventListener("pagehide", onPageHide);
  win.document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    win.removeEventListener("pagehide", onPageHide);
    win.document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

/** Empty the canvas as one undo step, keeping ribbon and appearance. */
export function clearCanvas(ctx: EditorContext): void {
  const doc = ctx.doc.getState();
  if (doc.inTransaction) {
    doc.cancelTransaction();
  }
  const { generator: _generator, ...project } = withMesh(doc.project, new HalfEdgeMesh());
  doc.setProject(project);
  ctx.transient.getState().resetTransientInteractions();
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();
}

/**
 * Reset the workspace to a fresh initial project, clearing undo history, transient interactions,
 * pinned strand, and warnings, and updating persisted project storage.
 */
export function resetWorkspace(ctx: EditorContext, storage?: StorageAdapter | null): void {
  const initial = createInitialProject();
  ctx.doc.getState().replaceProjectAndClearHistory(initial);
  ctx.transient.getState().resetTransientInteractions();
  ctx.ui.getState().setPinnedStrandId(null);
  ctx.ui.getState().clearWarning();

  if (!storage) {
    return;
  }

  try {
    storage.setItem(PROJECT_STORAGE_KEY, serializeProject(initial));
  } catch {
    try {
      storage.removeItem(PROJECT_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors.
    }
  }
}
