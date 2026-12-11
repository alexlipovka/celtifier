import { deserializeProject, serializeProject } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import type { EditorContext } from "./index.ts";
import { createInitialProject } from "./pipeline.ts";
import type { ThemePreference } from "./theme.ts";
import {
  MAX_VERTEX_SNAP_RADIUS_PX,
  MIN_VERTEX_SNAP_RADIUS_PX,
} from "./uiStore.ts";
import type { UiPreferences } from "./uiStore.ts";

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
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

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseUiPreferences(raw: string | null): Partial<UiPreferences> {
  if (raw === null) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!isPlainRecord(parsed)) {
    return {};
  }

  const prefs: { -readonly [K in keyof UiPreferences]?: UiPreferences[K] } = {};

  if (typeof parsed.themePreference === "string" && VALID_THEME_PREFERENCES.has(parsed.themePreference)) {
    prefs.themePreference = parsed.themePreference as ThemePreference;
  }
  if (isNullableString(parsed.customInkColor)) {
    prefs.customInkColor = parsed.customInkColor;
  }
  if (isNullableString(parsed.customBackgroundColor)) {
    prefs.customBackgroundColor = parsed.customBackgroundColor;
  }
  if (typeof parsed.colorByStrand === "boolean") {
    prefs.colorByStrand = parsed.colorByStrand;
  }
  if (typeof parsed.vertexSnapEnabled === "boolean") {
    prefs.vertexSnapEnabled = parsed.vertexSnapEnabled;
  }
  if (isFiniteNumber(parsed.vertexSnapRadiusPx)) {
    prefs.vertexSnapRadiusPx = Math.min(
      MAX_VERTEX_SNAP_RADIUS_PX,
      Math.max(MIN_VERTEX_SNAP_RADIUS_PX, parsed.vertexSnapRadiusPx),
    );
  }
  if (typeof parsed.gridSnapEnabled === "boolean") {
    prefs.gridSnapEnabled = parsed.gridSnapEnabled;
  }
  if (isFiniteNumber(parsed.gridSpacing) && parsed.gridSpacing > 0) {
    prefs.gridSpacing = parsed.gridSpacing;
  }
  if (typeof parsed.showMeshOverlay === "boolean") {
    prefs.showMeshOverlay = parsed.showMeshOverlay;
  }
  if (typeof parsed.showGrid === "boolean") {
    prefs.showGrid = parsed.showGrid;
  }
  if (typeof parsed.inspectorOpen === "boolean") {
    prefs.inspectorOpen = parsed.inspectorOpen;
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
  const uiPrefs = prefsRead.ok ? parseUiPreferences(prefsRead.value) : {};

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
    const project = deserializeProject(projectRead.value);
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
