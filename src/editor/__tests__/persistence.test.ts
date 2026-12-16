import { describe, expect, test } from "bun:test";
import { STRAND_PALETTES, deserializeProject, generateMatrixMesh, meshToProjectData, serializeProject } from "../../core/index.ts";
import {
  exportProjectFabricationSvg,
  exportProjectJson,
  exportProjectSvg,
  importProjectJson,
} from "../exportController.ts";
import { createEditorContext } from "../index.ts";
import { createInitialProject } from "../pipeline.ts";
import { DEFAULT_INSPECTOR_SECTIONS } from "../uiStore.ts";
import {
  DARK_THEME_COLORS,
  LIGHT_THEME_COLORS,
} from "../theme.ts";
import {
  PROJECT_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  createAutosaveController,
  flushOnPageHide,
  loadWorkspace,
  resetWorkspace,
  clearCanvas,
} from "../persistence.ts";
import type { StorageAdapter } from "../persistence.ts";

interface MemoryStorage extends StorageAdapter {
  readonly data: Map<string, string>;
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("persistence - loadWorkspace", () => {
  test("returns a fresh initial project and empty prefs when storage is null or empty", () => {
    const expected = createInitialProject();

    const fromNull = loadWorkspace(null);
    expect(fromNull.warning).toBeNull();
    expect(fromNull.uiPrefs).toEqual({});
    expect(fromNull.project).toEqual(expected);

    const fromEmpty = loadWorkspace(createMemoryStorage());
    expect(fromEmpty.warning).toBeNull();
    expect(fromEmpty.uiPrefs).toEqual({});
    expect(fromEmpty.project).toEqual(expected);
  });

  test("restores a valid project and extracts only validated UI preferences", () => {
    const base = createInitialProject();
    const project = {
      ...base,
      ribbon: { ...base.ribbon, ribbonWidth: 18, cornerStyle: "pike" as const },
    };
    const storage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: serializeProject(project),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        themePreference: "dark",
        customInkColor: "#abcdef",
        customBackgroundColor: null,
        colorByStrand: true,
        vertexSnapEnabled: false,
        vertexSnapRadiusPx: 24,
        gridSnapEnabled: true,
        gridSpacing: 50,
        showMeshOverlay: false,
        showGrid: false,
        inspectorOpen: false,
        inspectorTab: "style",
        inspectorSections: { topology: false },
        symmetry: { mode: "cn", order: 8, origin: { x: 1, y: 2 }, angleDeg: 30 },
        unknownKey: "ignored",
      }),
    });

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    // A v2 project owns its colors, so legacy color prefs are ignored.
    expect(loaded.project).toEqual(deserializeProject(serializeProject(project)));
    expect(loaded.uiPrefs).toEqual({
      themePreference: "dark",
      symmetry: { mode: "cn", order: 8, origin: { x: 1, y: 2 }, angleDeg: 30 },
      vertexSnapEnabled: false,
      vertexSnapRadiusPx: 24,
      gridSnapEnabled: true,
      gridSpacing: 50,
      hiddenMeshLayers: ["knot-1"],
      showGrid: false,
      inspectorOpen: false,
      inspectorTab: "style",
      inspectorSections: { ...DEFAULT_INSPECTOR_SECTIONS, topology: false },
    });
  });

  test("reads the hidden meshes by layer, and ignores the old switch once they are saved", () => {
    const storage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: serializeProject(createInitialProject()),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({ showMeshOverlay: false, hiddenMeshLayers: ["knot-2", 7] }),
    });
    expect(loadWorkspace(storage).uiPrefs.hiddenMeshLayers).toEqual(["knot-2"]);
  });

  test("upgrades a v1 autosave and folds legacy color prefs into the project style", () => {
    const v2 = createInitialProject();
    const { cornerOverrides: _c, ribbonStroke: _r, style: _s, ...rest } = v2;
    const v1 = { ...rest, version: 1 };
    const storage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: JSON.stringify(v1),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        themePreference: "light",
        customInkColor: "#abcdef",
        customBackgroundColor: "#fefefe",
        colorByStrand: true,
      }),
    });

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project.version).toBe(2);
    expect(loaded.project.vertices).toEqual(v2.vertices);
    expect(loaded.project.cornerOverrides).toEqual([]);
    expect(loaded.project.ribbonStroke).toEqual(v2.ribbonStroke);
    expect(loaded.project.style).toEqual({
      ...v2.style,
      colorMode: "palette",
      paletteId: "studio",
      inkColor: "#abcdef",
      backgroundColor: "#fefefe",
    });
    expect(loaded.uiPrefs).toEqual({ themePreference: "light" });
  });

  test("upgrades a v1 autosave with default style when there are no legacy prefs", () => {
    const v2 = createInitialProject();
    const { cornerOverrides: _c, ribbonStroke: _r, style: _s, ...rest } = v2;
    const loaded = loadWorkspace(createMemoryStorage({ [PROJECT_STORAGE_KEY]: JSON.stringify({ ...rest, version: 1 }) }));
    expect(loaded.project).toEqual(v2);
  });

  test("falls back to initial project with a clear warning when project JSON is corrupt or invalid", () => {
    const expected = createInitialProject();

    const corruptJsonStorage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: "{not-valid-json",
    });
    const corruptResult = loadWorkspace(corruptJsonStorage);
    expect(corruptResult.project).toEqual(expected);
    expect(corruptResult.warning).toBeString();
    expect(corruptResult.warning!.length).toBeGreaterThan(0);

    const invalidProjectStorage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: JSON.stringify({ version: 99, vertices: [], faces: [] }),
    });
    const invalidResult = loadWorkspace(invalidProjectStorage);
    expect(invalidResult.project).toEqual(expected);
    expect(invalidResult.warning).toBeString();
    expect(invalidResult.warning!.length).toBeGreaterThan(0);
  });

  test("ignores corrupt or invalid UI prefs cleanly without throwing or losing valid project data", () => {
    const base = createInitialProject();
    const project = {
      ...base,
      ribbon: { ...base.ribbon, ribbonWidth: 20 },
    };

    const corruptPrefsStorage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: serializeProject(project),
      [UI_PREFS_STORAGE_KEY]: "{bad-prefs-json",
    });
    const res1 = loadWorkspace(corruptPrefsStorage);
    expect(res1.warning).toBeNull();
    expect(res1.project).toEqual(project);
    expect(res1.uiPrefs).toEqual({});

    const badFieldsStorage = createMemoryStorage({
      [PROJECT_STORAGE_KEY]: serializeProject(project),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        themePreference: "neon",
        customInkColor: 42,
        colorByStrand: "yes",
        symmetry: { mode: "c9" },
        vertexSnapRadiusPx: 999,
        gridSpacing: -10,
        showGrid: true,
      }),
    });
    const res2 = loadWorkspace(badFieldsStorage);
    expect(res2.warning).toBeNull();
    expect(res2.project).toEqual(project);
    expect(res2.uiPrefs).toEqual({
      vertexSnapRadiusPx: 40,
      showGrid: true,
    });
  });

  test("handles throwing storage.getItem gracefully", () => {
    const throwingStorage: StorageAdapter = {
      getItem: () => {
        throw new Error("SecurityError: storage denied");
      },
      setItem: () => {},
      removeItem: () => {},
    };

    const res = loadWorkspace(throwingStorage);
    expect(res.project).toEqual(createInitialProject());
    expect(res.uiPrefs).toEqual({});
    expect(res.warning).toBeString();
    expect(res.warning!.length).toBeGreaterThan(0);
  });
});

describe("persistence - createAutosaveController", () => {
  test("debounces and coalesces project saves to PROJECT_STORAGE_KEY without UI prefs", async () => {
    const ctx = createEditorContext();
    let projectWrites = 0;
    const baseStorage = createMemoryStorage();
    const trackedStorage: StorageAdapter = {
      getItem: (key) => baseStorage.getItem(key),
      setItem: (key, value) => {
        if (key === PROJECT_STORAGE_KEY) {
          projectWrites += 1;
        }
        baseStorage.setItem(key, value);
      },
      removeItem: (key) => baseStorage.removeItem(key),
    };

    const controller = createAutosaveController(ctx, trackedStorage, { debounceMs: 25 });
    ctx.ui.getState().setThemePreference("dark");
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 16 });
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 22 });
    ctx.doc.getState().setRibbonParams({ cornerStyle: "sharp" });

    // Not written yet before debounce window expires
    expect(projectWrites).toBe(0);
    expect(baseStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    await Bun.sleep(60);

    expect(projectWrites).toBe(1);
    const savedRaw = baseStorage.getItem(PROJECT_STORAGE_KEY);
    expect(savedRaw).not.toBeNull();
    const parsedSaved = JSON.parse(savedRaw!) as Record<string, unknown>;
    expect(parsedSaved.themePreference).toBeUndefined();
    expect(parsedSaved.inspectorOpen).toBeUndefined();
    expect(deserializeProject(savedRaw!).ribbon).toEqual({
      ...createInitialProject().ribbon,
      ribbonWidth: 22,
      cornerStyle: "sharp",
    });

    controller.dispose();
  });

  test("flush writes pending project immediately and cancels scheduled timer", async () => {
    const ctx = createEditorContext();
    let projectWrites = 0;
    const baseStorage = createMemoryStorage();
    const trackedStorage: StorageAdapter = {
      getItem: (key) => baseStorage.getItem(key),
      setItem: (key, value) => {
        if (key === PROJECT_STORAGE_KEY) {
          projectWrites += 1;
        }
        baseStorage.setItem(key, value);
      },
      removeItem: (key) => baseStorage.removeItem(key),
    };

    const controller = createAutosaveController(ctx, trackedStorage, { debounceMs: 40 });
    ctx.doc.getState().setRibbonParams({ tension: 0.72 });
    expect(projectWrites).toBe(0);

    controller.flush();
    expect(projectWrites).toBe(1);
    expect(deserializeProject(baseStorage.getItem(PROJECT_STORAGE_KEY)!).ribbon.tension).toBe(0.72);

    // Waiting past debounceMs should NOT emit a second write
    await Bun.sleep(70);
    expect(projectWrites).toBe(1);

    // Flushing again with no further changes is a no-op
    controller.flush();
    expect(projectWrites).toBe(1);

    controller.dispose();
  });

  test("persists UI preferences separately to UI_PREFS_STORAGE_KEY and ignores transient UI state", () => {
    const ctx = createEditorContext();
    let uiPrefWrites = 0;
    const baseStorage = createMemoryStorage();
    const trackedStorage: StorageAdapter = {
      getItem: (key) => baseStorage.getItem(key),
      setItem: (key, value) => {
        if (key === UI_PREFS_STORAGE_KEY) {
          uiPrefWrites += 1;
        }
        baseStorage.setItem(key, value);
      },
      removeItem: (key) => baseStorage.removeItem(key),
    };

    const controller = createAutosaveController(ctx, trackedStorage, { debounceMs: 50 });

    // Non-persisted UI state changes should NOT write UI prefs
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setPinnedStrandId("strand-0");
    ctx.ui.getState().setWarningMessage("temp");
    ctx.ui.getState().setSystemDark(true);
    expect(uiPrefWrites).toBe(0);
    expect(baseStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    // Persisted UI preference change writes immediately to UI_PREFS_STORAGE_KEY
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    ctx.ui.getState().setGridSpacing(40);
    expect(uiPrefWrites).toBe(2);
    expect(baseStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    const savedPrefs = JSON.parse(baseStorage.getItem(UI_PREFS_STORAGE_KEY)!) as Record<string, unknown>;
    expect(savedPrefs.symmetry).toEqual({ mode: "d1", order: 6, origin: { x: 0, y: 0 }, angleDeg: 90 });
    expect(savedPrefs.gridSpacing).toBe(40);
    expect(savedPrefs.activeTool).toBeUndefined();
    expect(savedPrefs.pinnedStrandId).toBeUndefined();

    controller.dispose();
  });

  test("dispose cancels pending saves and unsubscribes from both stores", async () => {
    const ctx = createEditorContext();
    const storage = createMemoryStorage();
    const controller = createAutosaveController(ctx, storage, { debounceMs: 25 });

    ctx.doc.getState().setRibbonParams({ ribbonWidth: 25 });
    controller.dispose();

    await Bun.sleep(50);
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    // Post-dispose mutations and flush do nothing
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 30 });
    ctx.ui.getState().setThemePreference("dark");
    controller.flush();
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull();
  });

  test("catches storage.setItem exceptions gracefully without crashing", () => {
    const ctx = createEditorContext();
    const throwingStorage: StorageAdapter = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };

    const controller = createAutosaveController(ctx, throwingStorage, { debounceMs: 20 });
    expect(() => {
      ctx.ui.getState().setThemePreference("light");
      ctx.doc.getState().setRibbonParams({ ribbonWidth: 14 });
      controller.flush();
    }).not.toThrow();

    controller.dispose();
  });
});

describe("persistence - resetWorkspace", () => {
  test("resets project, clears undo/redo history, clears transient interactions, clears warning/pin, and updates storage", () => {
    const ctx = createEditorContext();
    const storage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({ themePreference: "dark" }),
    });

    // Mutate doc (with undo/redo history), ui, and transient state
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 24 });
    ctx.doc.getState().setRibbonParams({ cornerStyle: "pike" });
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().canUndo()).toBe(true);
    expect(ctx.doc.getState().canRedo()).toBe(true);

    ctx.ui.getState().setPinnedStrandId("strand-0");
    ctx.ui.getState().setWarningMessage("Some error");
    ctx.ui.getState().setThemePreference("dark");

    ctx.transient.getState().setCamera({ x: 50, y: -30, zoom: 1.5 });
    ctx.transient.getState().setHover({ hoveredVertexId: "v0", hoveredStrandId: "strand-0" });
    ctx.transient.getState().setSpacePanning(true);

    resetWorkspace(ctx, storage);

    expect(ctx.doc.getState().project).toEqual(createInitialProject());
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().canRedo()).toBe(false);

    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(ctx.ui.getState().themePreference).toBe("dark");

    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
    expect(ctx.transient.getState().hoveredStrandId).toBeNull();
    expect(ctx.transient.getState().spacePanning).toBe(false);
    expect(ctx.transient.getState().camera).toEqual({ x: 50, y: -30, zoom: 1.5 });

    const persistedRaw = storage.getItem(PROJECT_STORAGE_KEY);
    expect(persistedRaw).not.toBeNull();
    expect(deserializeProject(persistedRaw!)).toEqual(createInitialProject());
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBe(JSON.stringify({ themePreference: "dark" }));
  });

  test("falls back to removeItem when setItem throws and works without storage", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 28 });

    const removedKeys: string[] = [];
    const throwingSetStorage: StorageAdapter = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: (key) => {
        removedKeys.push(key);
      },
    };

    expect(() => resetWorkspace(ctx, throwingSetStorage)).not.toThrow();
    expect(removedKeys).toEqual([PROJECT_STORAGE_KEY]);
    expect(ctx.doc.getState().project).toEqual(createInitialProject());

    expect(() => resetWorkspace(ctx, null)).not.toThrow();
    expect(() => resetWorkspace(ctx)).not.toThrow();
  });
});

describe("exportController - JSON export and import", () => {
  test("exportProjectJson emits valid versioned JSON with zero UI preferences", () => {
    const project = createInitialProject();
    const json = exportProjectJson(project);
    const parsed = JSON.parse(json) as Record<string, unknown>;

    expect(parsed.version).toBe(2);
    expect(parsed.themePreference).toBeUndefined();
    expect(parsed.customInkColor).toBeUndefined();
    expect(parsed.colorByStrand).toBeUndefined();
    expect(parsed.inspectorOpen).toBeUndefined();
    expect(deserializeProject(json)).toEqual(project);
  });

  test("importProjectJson loads valid project, clears history and transient/UI flags, and returns ok: true", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 16 });
    ctx.doc.getState().setRibbonParams({ cornerStyle: "sharp" });
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().canUndo()).toBe(true);
    expect(ctx.doc.getState().canRedo()).toBe(true);

    ctx.ui.getState().setPinnedStrandId("strand-0");
    ctx.ui.getState().setWarningMessage("Stale warning");
    ctx.transient.getState().setHover({ hoveredFaceId: "f0" });
    ctx.transient.getState().setSpacePanning(true);

    const importedMesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
    const importedProject = meshToProjectData(importedMesh);
    const raw = exportProjectJson(importedProject);

    const result = importProjectJson(ctx, raw);
    expect(result).toEqual({ ok: true });
    expect(ctx.doc.getState().project).toEqual(importedProject);
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().canRedo()).toBe(false);
    expect(ctx.ui.getState().pinnedStrandId).toBeNull();
    expect(ctx.ui.getState().warningMessage).toBeNull();
    expect(ctx.transient.getState().hoveredFaceId).toBeNull();
    expect(ctx.transient.getState().spacePanning).toBe(false);
  });

  test("importProjectJson rejects invalid JSON without mutating project or undo history and sets warning", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 18 });
    const beforeProject = ctx.doc.getState().project;
    expect(ctx.doc.getState().canUndo()).toBe(true);

    const res = importProjectJson(ctx, "{not-json");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.length).toBeGreaterThan(0);
      expect(ctx.ui.getState().warningMessage).toBe(res.error);
    }

    expect(ctx.doc.getState().project).toBe(beforeProject);
    expect(ctx.doc.getState().canUndo()).toBe(true);
    expect(ctx.doc.getState().canRedo()).toBe(false);
  });

  test("persists and restores interlaced ribbonStroke across autosave, loadWorkspace, and JSON export/import", () => {
    const storage = createMemoryStorage();
    const ctx = createEditorContext();
    const autosave = createAutosaveController(ctx, storage, { debounceMs: 0 });
    ctx.doc.getState().setRibbonStroke({
      ribbonStyle: "interlaced",
      doubleGapRatio: 0.35,
      cornerJoin: "miter",
    });
    autosave.flush();
    autosave.dispose();

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project.ribbonStroke).toEqual({
      ...ctx.doc.getState().project.ribbonStroke,
      ribbonStyle: "interlaced",
      doubleGapRatio: 0.35,
      cornerJoin: "miter",
    });

    const reimported = createEditorContext();
    expect(importProjectJson(reimported, exportProjectJson(loaded.project))).toEqual({ ok: true });
    expect(reimported.doc.getState().project.ribbonStroke).toEqual(loaded.project.ribbonStroke);
  });
});

describe("exportController - SVG export", () => {
  test("uses resolved theme background and ink colors with default padding 16", () => {
    const ctx = createEditorContext();
    const lightSvg = exportProjectSvg(ctx);

    expect(lightSvg).toContain(`fill="${LIGHT_THEME_COLORS.background}"`);
    expect(lightSvg).toContain(`stroke="${LIGHT_THEME_COLORS.ink}"`);
    expect(lightSvg).toContain(`class="bridge-halo"`);
    expect(lightSvg).toContain(`class="bridge-stroke"`);
    expect(lightSvg).not.toContain("<mask");

    // Verify padding=16 default vs custom padding=32 shifts width by 2*(32-16) = 32
    const widthMatchDefault = lightSvg.match(/width="([^"]+)"/);
    const paddedSvg = exportProjectSvg(ctx, { padding: 32 });
    const widthMatchPadded = paddedSvg.match(/width="([^"]+)"/);
    expect(widthMatchDefault).not.toBeNull();
    expect(widthMatchPadded).not.toBeNull();
    expect(Number(widthMatchPadded![1]) - Number(widthMatchDefault![1])).toBeCloseTo(32, 6);

    ctx.ui.getState().setSystemDark(true);
    const darkSvg = exportProjectSvg(ctx);
    expect(darkSvg).toContain(`fill="${DARK_THEME_COLORS.background}"`);
    expect(darkSvg).toContain(`stroke="${DARK_THEME_COLORS.ink}"`);
  });

  test("applies project ink/background colors, palette and per-strand overrides", () => {
    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const ctx = createEditorContext(meshToProjectData(mesh2x2));

    ctx.doc.getState().setProjectStyle({ backgroundColor: "#102030", inkColor: "#fefefe" });
    const customSvg = exportProjectSvg(ctx);
    expect(customSvg).toContain('fill="#102030"');
    expect(customSvg).toContain('stroke="#102030"');
    expect(customSvg).toContain('stroke="#fefefe"');

    ctx.ui.getState().setThemePreference("dark");
    ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
    ctx.doc.getState().setStrandColorOverride(1, "#00ff00");
    const palette = STRAND_PALETTES.studio.dark;
    const coloredSvg = exportProjectSvg(ctx);
    expect(coloredSvg).toContain(`stroke="${palette[0]}"`);
    expect(coloredSvg).not.toContain(`stroke="${palette[1]}"`);
    expect(coloredSvg).toContain('stroke="#00ff00"');
  });

  test("emits the project's ribbon stroke layers", () => {
    const ctx = createEditorContext();
    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "outlined", outlineColor: "#aa0000" });
    const svg = exportProjectSvg(ctx);
    expect(svg).toContain('class="ribbon-outline"');
    expect(svg).toContain('class="ribbon-fill"');
    expect(svg).toContain('stroke="#aa0000"');

    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "double" });
    expect(exportProjectSvg(ctx)).toContain('class="ribbon-slit"');
  });

  test("transparentBackground: true omits <rect> and emits #ffffff halos with two-pass paths and no <mask>", () => {
    const ctx = createEditorContext();
    ctx.ui.getState().setThemePreference("dark");
    ctx.doc.getState().setProjectStyle({ backgroundColor: "#112233" });

    const svg = exportProjectSvg(ctx, { transparentBackground: true });
    expect(svg).not.toContain("<rect");
    expect(svg).not.toContain("<mask");
    expect(svg).toContain('class="bridge-halo"');
    expect(svg).toContain('stroke="#ffffff"');
    expect(svg).toContain('class="bridge-stroke"');
  });

  test("exportProjectFabricationSvg exports hairline and filled fabrication SVGs with physical units and project style", () => {
    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 100 });
    const ctx = createEditorContext(meshToProjectData(mesh2x2));
    ctx.doc.getState().setProjectStyle({ colorMode: "palette", backgroundColor: "#fafafa" });
    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "outlined", outlineColor: "#111111" });

    const hairline = exportProjectFabricationSvg(ctx, {
      appearance: "hairline",
      unit: "mm",
      targetWidth: 150,
    });
    expect(hairline).toContain('width="150mm"');
    expect(hairline).not.toContain("<rect ");
    expect(hairline).toContain('class="hairline-cut"');

    const filled = exportProjectFabricationSvg(ctx, {
      appearance: "filled",
      unit: "in",
      targetWidth: 5,
      mergeSilhouette: true,
    });
    expect(filled).toContain('width="5in"');
    expect(filled).toContain('<rect ');
    expect(filled).toContain('fill="#fafafa"');
    expect(filled).toContain('<g id="silhouette">');
    expect(filled).toContain('class="contour-outline"');
    expect(filled).toContain('class="contour-fill"');
  });

  test("exportProjectFabricationSvg and the outlines overlay join corners like the project stroke", () => {
    const ctx = createEditorContext(meshToProjectData(generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 100 })));
    expect(exportProjectFabricationSvg(ctx)).toContain('stroke-linejoin="round"');

    ctx.doc.getState().setRibbonStroke({ cornerJoin: "miter" });
    expect(exportProjectFabricationSvg(ctx)).toContain('stroke-linejoin="miter"');
    ctx.doc.getState().setRibbonStroke({ miterLimit: 6 });
    const { options } = ctx.doc.getState().getFabricationOutlines();
    expect([options.cornerJoin, options.miterLimit]).toEqual(["miter", 6]);
  });

  test("loadWorkspace restores showFabricationOutlines from UiPreferences without altering ProjectData schema v2", () => {
    const storage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        showFabricationOutlines: true,
      }),
    });
    const loaded = loadWorkspace(storage);
    expect(loaded.uiPrefs.showFabricationOutlines).toBe(true);
    expect(loaded.project.version).toBe(2);
    expect(loaded.project).not.toHaveProperty("showFabricationOutlines");
  });

  test("loadWorkspace and autosave persist showTaitGraph and showRedundantCrossings in UiPreferences", () => {
    const storage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        showTaitGraph: true,
        showRedundantCrossings: true,
      }),
    });
    const loaded = loadWorkspace(storage);
    expect(loaded.uiPrefs.showTaitGraph).toBe(true);
    expect(loaded.uiPrefs.showRedundantCrossings).toBe(true);
    expect(loaded.project).not.toHaveProperty("showTaitGraph");
    expect(loaded.project).not.toHaveProperty("showRedundantCrossings");

    // Non-boolean values are ignored cleanly
    const badStorage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        showTaitGraph: "yes",
        showRedundantCrossings: 1,
      }),
    });
    const badLoaded = loadWorkspace(badStorage);
    expect(badLoaded.uiPrefs.showTaitGraph).toBeUndefined();
    expect(badLoaded.uiPrefs.showRedundantCrossings).toBeUndefined();

    const ctx = createEditorContext();
    const saveStorage = createMemoryStorage();
    const controller = createAutosaveController(ctx, saveStorage, { debounceMs: 50 });
    ctx.ui.getState().setShowTaitGraph(true);
    ctx.ui.getState().setShowRedundantCrossings(true);

    const saved = JSON.parse(saveStorage.getItem(UI_PREFS_STORAGE_KEY)!) as Record<string, unknown>;
    expect(saved.showTaitGraph).toBe(true);
    expect(saved.showRedundantCrossings).toBe(true);
    expect(saveStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();
    controller.dispose();
  });

  test("loadWorkspace restores and sanitizes extrusion3d in UiPreferences without altering ProjectData schema v2", () => {
    const storage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        viewMode: "3d",
        extrusion3d: {
          profile: "tube",
          thickness: 10,
          weaveHeight: 7.5,
          baseplate: "circle",
          baseplateThickness: 5,
          baseplateMargin: 14,
          quality: "fine",
          wireframe: true,
        },
      }),
    });

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project.version).toBe(2);
    expect(loaded.project).not.toHaveProperty("extrusion3d");
    expect(loaded.project).not.toHaveProperty("viewMode");
    expect(loaded.uiPrefs).not.toHaveProperty("viewMode");
    expect(loaded.uiPrefs.extrusion3d).toEqual({
      profile: "tube",
      thickness: 10,
      weaveHeight: 7.5,
      baseplate: "circle",
      baseplateThickness: 5,
      baseplateMargin: 14,
      quality: "fine",
      wireframe: true,
    });

    // Partially corrupt extrusion3d fields fall back to defaults per field
    const partialCorruptStorage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        extrusion3d: {
          profile: "flat",
          thickness: -5,
          weaveHeight: "bad",
          baseplate: "unknown",
          baseplateThickness: 0,
          baseplateMargin: 10,
          quality: "draft",
          wireframe: "nope",
        },
      }),
    });

    const loadedCorrupt = loadWorkspace(partialCorruptStorage);
    expect(loadedCorrupt.warning).toBeNull();
    expect(loadedCorrupt.uiPrefs.extrusion3d).toEqual({
      profile: "flat",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "none",
      baseplateThickness: 4,
      baseplateMargin: 10,
      quality: "draft",
      wireframe: false,
    });

    // Non-object extrusion3d is ignored cleanly
    const badTypeStorage = createMemoryStorage({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({ extrusion3d: "invalid" }),
    });
    expect(loadWorkspace(badTypeStorage).uiPrefs.extrusion3d).toBeUndefined();
  });

  test("autosave persists extrusion3d changes to UI_PREFS_STORAGE_KEY without touching PROJECT_STORAGE_KEY or viewMode", () => {
    const ctx = createEditorContext();
    const storage = createMemoryStorage();
    const controller = createAutosaveController(ctx, storage, { debounceMs: 50 });

    ctx.ui.getState().setViewMode("3d");
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull();

    ctx.ui.getState().setExtrusion3d({ profile: "tube", baseplate: "rectangle", wireframe: true });
    const rawPrefs = storage.getItem(UI_PREFS_STORAGE_KEY);
    expect(rawPrefs).not.toBeNull();
    const parsed = JSON.parse(rawPrefs!) as Record<string, unknown>;
    expect(parsed.viewMode).toBeUndefined();
    expect(parsed.extrusion3d).toEqual({
      profile: "tube",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "rectangle",
      baseplateThickness: 4,
      baseplateMargin: 8,
      quality: "standard",
      wireframe: true,
    });
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    controller.dispose();
  });
});


describe("persistence - flushOnPageHide", () => {
  function createPage() {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const win = Object.assign(new EventTarget(), { document: doc });
    let flushes = 0;
    const stop = flushOnPageHide({ flush: () => void (flushes += 1), dispose: () => {} }, win as unknown as Window);
    return { doc, win, stop, flushes: () => flushes };
  }

  test("saves when the page is hidden or left, but not when it comes back", () => {
    const { doc, win, flushes } = createPage();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(flushes()).toBe(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(flushes()).toBe(1);
    win.dispatchEvent(new Event("pagehide"));
    expect(flushes()).toBe(2);
  });

  test("stops listening once released", () => {
    const { doc, win, stop, flushes } = createPage();
    stop();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("pagehide"));
    expect(flushes()).toBe(0);
  });
});

describe("clearCanvas", () => {
  test("empties the mesh as one undo step and keeps ribbon and style", () => {
    const ctx = createEditorContext();
    const before = ctx.doc.getState().project;
    clearCanvas(ctx);
    const cleared = ctx.doc.getState().project;
    expect(cleared.faces).toHaveLength(0);
    expect(cleared.vertices).toHaveLength(0);
    expect(cleared.generator).toBeUndefined();
    expect(cleared.ribbon).toEqual(before.ribbon);
    expect(cleared.style).toEqual(before.style);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project).toBe(before);
  });
});
