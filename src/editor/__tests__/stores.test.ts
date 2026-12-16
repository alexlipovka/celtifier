import { describe, expect, test } from "bun:test";
import { createDocumentStore } from "../documentStore.ts";
import { createEditorContext, defaultEditorContext } from "../index.ts";
import { createInitialProject } from "../pipeline.ts";
import {
  resolveCanvasColors,
  resolveStrandColors,
  resolveTheme,
  resolveUiCanvasColors,
} from "../theme.ts";
import { createCoonsDraft, createTransientStore } from "../transientStore.ts";
import {
  DEFAULT_INSPECTOR_SECTIONS,
  createUiStore,
  getPaintTarget,
  sanitizeInspectorSections,
} from "../uiStore.ts";

describe("theme", () => {
  test("resolveTheme resolves system, light, and dark preferences deterministically", () => {
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
  });

  test("resolveCanvasColors applies theme defaults and allows custom background/ink overrides", () => {
    expect(
      resolveCanvasColors({
        themePreference: "light",
        systemDark: true,
        customBackgroundColor: null,
        customInkColor: null,
      }),
    ).toEqual({
      resolvedTheme: "light",
      backgroundColor: "#f8fafc",
      inkColor: "#1e293b",
    });

    expect(
      resolveCanvasColors({
        themePreference: "system",
        systemDark: true,
        customBackgroundColor: null,
        customInkColor: null,
      }),
    ).toEqual({
      resolvedTheme: "dark",
      backgroundColor: "#0f172a",
      inkColor: "#e2e8f0",
    });

    expect(
      resolveCanvasColors({
        themePreference: "dark",
        systemDark: false,
        customBackgroundColor: "#111111",
        customInkColor: "#ffeedd",
      }),
    ).toEqual({
      resolvedTheme: "dark",
      backgroundColor: "#111111",
      inkColor: "#ffeedd",
    });

    const ui = createUiStore();
    ui.getState().setThemePreference("dark");
    const style = { ...createInitialProject().style, inkColor: "#abcdef" };
    expect(resolveUiCanvasColors(ui.getState(), style)).toEqual({
      resolvedTheme: "dark",
      backgroundColor: "#0f172a",
      inkColor: "#abcdef",
    });
  });
});

describe("resolveStrandColors", () => {
  test("uses ink in single mode, the palette otherwise, and per-strand overrides first", () => {
    const colors = { resolvedTheme: "dark" as const, inkColor: "#eeeeee", backgroundColor: "#000000" };
    const style = createInitialProject().style;
    expect(resolveStrandColors(style, 2, colors)).toEqual(["#eeeeee", "#eeeeee"]);
    expect(
      resolveStrandColors({ ...style, colorMode: "palette", strandColors: { "1": "#123456" } }, 3, colors),
    ).toEqual(["#38bdf8", "#123456", "#2dd4bf"]);
  });
});

describe("documentStore", () => {
  test("setProject and setRibbonParams record single undoable steps and evaluate derived state lazily", () => {
    const initial = createInitialProject();
    const store = createDocumentStore(initial);

    expect(store.getState().project).toBe(initial);
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().canRedo()).toBe(false);

    const derived1 = store.getState().getDerived();
    expect(store.getState().getDerived()).toBe(derived1);
    expect(derived1.meshVersion).toBe(1);

    // Same reference is a no-op with 0 history entries
    store.getState().setProject(initial);
    expect(store.getState().canUndo()).toBe(false);

    // Ribbon param change records 1 undo step and keeps mesh/topology cached
    store.getState().setRibbonParams({ ribbonWidth: 16 });
    expect(store.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(store.getState().canUndo()).toBe(true);
    expect(store.getState().canRedo()).toBe(false);

    const derived2 = store.getState().getDerived();
    expect(derived2.meshVersion).toBe(1);
    expect(derived2.topologyVersion).toBe(1);
    expect(derived2.geometryVersion).toBe(2);

    // Invalid ribbon param rejects without recording history or mutating project
    expect(() => store.getState().setRibbonParams({ ribbonWidth: -2 })).toThrow();
    expect(store.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().project).toBe(initial);
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().canRedo()).toBe(true);

    store.getState().redo();
    expect(store.getState().project.ribbon.ribbonWidth).toBe(16);
    expect(store.getState().canUndo()).toBe(true);
    expect(store.getState().canRedo()).toBe(false);
  });

  test("a smoothing drag coalesces into one undo step", () => {
    const initial = createInitialProject();
    const store = createDocumentStore(initial);
    store.getState().beginTransaction();
    for (const smoothing of [0.1, 0.4, 0.8]) {
      store.getState().updateRibbonParamsLive({ smoothing });
    }
    store.getState().commitTransaction();
    expect(store.getState().project.ribbon.smoothing).toBe(0.8);
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().project).toBe(initial);
  });

  test("atomic transactions coalesce multiple live updates into exactly one undo step", () => {
    const initial = createInitialProject();
    const store = createDocumentStore(initial);

    store.getState().beginTransaction();
    // Nested beginTransaction should be a no-op and preserve original txStartProject
    store.getState().beginTransaction();

    store.getState().updateRibbonParamsLive({ ribbonWidth: 14 });
    store.getState().updateRibbonParamsLive({ ribbonWidth: 18 });
    const liveVertexUpdate = {
      ...store.getState().project,
      vertices: store.getState().project.vertices.map((v, idx) =>
        idx === 0 ? { ...v, x: v.x + 12 } : v,
      ),
    };
    store.getState().updateProjectLive(liveVertexUpdate);

    // Zero history entries emitted during live updates
    expect(store.temporal.getState().pastStates).toHaveLength(0);
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().project.ribbon.ribbonWidth).toBe(18);

    store.getState().commitTransaction();
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    expect(store.getState().canUndo()).toBe(true);
    expect(store.getState().project).toBe(liveVertexUpdate);

    store.getState().undo();
    expect(store.getState().project).toBe(initial);
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().canRedo()).toBe(true);

    store.getState().redo();
    expect(store.getState().project).toBe(liveVertexUpdate);
  });

  test("unchanged commit and cancelTransaction emit zero undo steps and preserve history", () => {
    const initial = createInitialProject();
    const store = createDocumentStore(initial);

    // Seed one history step and one redo step
    store.getState().setRibbonParams({ ribbonWidth: 12 });
    store.getState().setRibbonParams({ ribbonWidth: 15 });
    store.getState().undo();
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    expect(store.temporal.getState().futureStates).toHaveLength(1);
    const beforeTx = store.getState().project;

    // No-op transaction commit
    store.getState().beginTransaction();
    store.getState().commitTransaction();
    expect(store.getState().project).toBe(beforeTx);
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    expect(store.temporal.getState().futureStates).toHaveLength(1);
    expect(store.temporal.getState().isTracking).toBe(true);

    // Cancelled transaction reverts without emitting undo steps
    store.getState().beginTransaction();
    store.getState().updateRibbonParamsLive({ ribbonWidth: 24 });
    expect(store.getState().project.ribbon.ribbonWidth).toBe(24);
    store.getState().cancelTransaction();
    expect(store.getState().project).toBe(beforeTx);
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    expect(store.temporal.getState().futureStates).toHaveLength(1);
    expect(store.temporal.getState().isTracking).toBe(true);

    // Out-of-transaction commit/cancel are safe no-ops
    store.getState().commitTransaction();
    store.getState().cancelTransaction();
    expect(store.getState().project).toBe(beforeTx);
  });

  test("replaceProjectAndClearHistory resets past/future history and clears any open transaction", () => {
    const initial = createInitialProject();
    const store = createDocumentStore(initial);

    store.getState().setRibbonParams({ ribbonWidth: 14 });
    store.getState().setRibbonParams({ ribbonWidth: 20 });
    store.getState().undo();
    store.getState().beginTransaction();
    store.getState().updateRibbonParamsLive({ ribbonWidth: 22 });

    const replacement = {
      ...createInitialProject(),
      ribbon: { ...initial.ribbon, ribbonWidth: 8 },
    };
    store.getState().replaceProjectAndClearHistory(replacement);

    expect(store.getState().project).toBe(replacement);
    expect(store.getState().canUndo()).toBe(false);
    expect(store.getState().canRedo()).toBe(false);
    expect(store.temporal.getState().isTracking).toBe(true);

    // Subsequent commitTransaction must be a no-op since transaction was cleared
    store.getState().commitTransaction();
    expect(store.getState().project).toBe(replacement);
    expect(store.getState().canUndo()).toBe(false);

    // Live vertex position updates preserve ribbon reference and topology loopCount
    const ribbonBefore = store.getState().project.ribbon;
    const loopCountBefore = store.getState().getDerived().topology.loopCount;
    store.getState().updateProjectLive({
      ...store.getState().project,
      vertices: store.getState().project.vertices.map((v, idx) =>
        idx === 0 ? { ...v, x: v.x + 5 } : v,
      ),
    });
    expect(store.getState().project.ribbon).toBe(ribbonBefore);
    expect(store.getState().getDerived().topology.loopCount).toBe(loopCountBefore);

    // Normal edits after replacement track history again
    store.getState().setRibbonParams({ ribbonWidth: 11 });
    expect(store.getState().canUndo()).toBe(true);
  });
});

describe("getPaintTarget", () => {
  test("follows the active tool and that tool's own mode", () => {
    const ui = createUiStore();
    const target = () => getPaintTarget(ui.getState());
    expect(target()).toBeNull();

    ui.getState().setActiveTool("breakline");
    expect(target()).toBe("edgeState");
    ui.getState().setBreaklineMode("flip");
    expect(target()).toBe("flip");

    ui.getState().setActiveTool("strand");
    expect(target()).toBe("width");
    ui.getState().setStrandMode("link");
    expect(target()).toBe("link");

    ui.getState().setActiveTool("shape");
    expect(target()).toBe("edgeCorner");
    ui.getState().setShapeMode("vertex");
    expect(target()).toBe("vertexCorner");

    ui.getState().setActiveTool("deleteFace");
    expect(target()).toBe("face");
  });
});

describe("inspector sections", () => {
  test("each section opens and closes on its own and survives a preferences round trip", () => {
    const ui = createUiStore();
    expect(ui.getState().inspectorSections).toEqual(DEFAULT_INSPECTOR_SECTIONS);
    ui.getState().setInspectorSectionOpen("generate", true);
    ui.getState().setInspectorSectionOpen("topology", false);
    ui.getState().setInspectorTab("info");
    const prefs = ui.getState().extractUiPreferences();
    expect(prefs.inspectorSections).toEqual({ ...DEFAULT_INSPECTOR_SECTIONS, generate: true, topology: false });

    const other = createUiStore();
    other.getState().applyUiPreferences(prefs);
    expect(other.getState().inspectorSections.generate).toBe(true);
    expect(other.getState().inspectorSections.topology).toBe(false);
    expect(other.getState().inspectorTab).toBe("info");
  });

  test("saved states are read over the defaults, ignoring unknown sections and wrong types", () => {
    expect(sanitizeInspectorSections(null)).toBeNull();
    expect(sanitizeInspectorSections([true])).toBeNull();
    expect(sanitizeInspectorSections({ ribbon: false, topology: "no", gone: true })).toEqual({
      ...DEFAULT_INSPECTOR_SECTIONS,
      ribbon: false,
    });
  });
});

describe("uiStore", () => {
  test("initializes defaults, clamps/validates snap settings, and supports setters/toggles", () => {
    const ui = createUiStore();
    const s = ui.getState();

    expect(s.activeTool).toBe("select");
    expect(s.drawMode).toBe("quad");
    expect(s.breaklineMode).toBe("toggle");
    expect(s.pinnedStrandId).toBeNull();
    expect(s.themePreference).toBe("system");
    expect(s.systemDark).toBe(false);
    expect(s.vertexSnapEnabled).toBe(true);
    expect(s.vertexSnapRadiusPx).toBe(12);
    expect(s.gridSnapEnabled).toBe(false);
    expect(s.gridSpacing).toBe(25);
    expect(s.showMeshOverlay).toBe(true);
    expect(s.showGrid).toBe(true);
    expect(s.inspectorOpen).toBe(true);
    expect(s.toolRailOpen).toBe(true);
    expect(s.actionBarOpen).toBe(true);
    expect(s.warningMessage).toBeNull();

    ui.getState().setActiveTool("draw");
    ui.getState().setDrawMode("polygon");
    ui.getState().setBreaklineMode("wall");
    ui.getState().setPinnedStrandId("strand-1");
    ui.getState().setThemePreference("dark");
    ui.getState().setSystemDark(true);
    ui.getState().toggleVertexSnapEnabled();
    ui.getState().toggleGridSnapEnabled();
    ui.getState().toggleShowMeshOverlay();
    ui.getState().toggleShowGrid();
    ui.getState().toggleInspectorOpen();
    ui.getState().setToolRailOpen(false);
    ui.getState().setActionBarOpen(false);
    ui.getState().setWarningMessage("Invalid polygon");

    expect(ui.getState().activeTool).toBe("draw");
    expect(ui.getState().drawMode).toBe("polygon");
    expect(ui.getState().breaklineMode).toBe("wall");
    expect(ui.getState().pinnedStrandId).toBe("strand-1");
    expect(ui.getState().themePreference).toBe("dark");
    expect(ui.getState().systemDark).toBe(true);
    expect(ui.getState().vertexSnapEnabled).toBe(false);
    expect(ui.getState().gridSnapEnabled).toBe(true);
    expect(ui.getState().showMeshOverlay).toBe(false);
    expect(ui.getState().showGrid).toBe(false);
    expect(ui.getState().inspectorOpen).toBe(false);
    expect(ui.getState().toolRailOpen).toBe(false);
    expect(ui.getState().actionBarOpen).toBe(false);
    expect(ui.getState().warningMessage).toBe("Invalid polygon");

    ui.getState().setVertexSnapRadiusPx(1);
    expect(ui.getState().vertexSnapRadiusPx).toBe(4);
    ui.getState().setVertexSnapRadiusPx(100);
    expect(ui.getState().vertexSnapRadiusPx).toBe(40);
    expect(() => ui.getState().setVertexSnapRadiusPx(Number.NaN)).toThrow();

    ui.getState().setGridSpacing(50);
    expect(ui.getState().gridSpacing).toBe(50);
    expect(() => ui.getState().setGridSpacing(0)).toThrow();
    expect(() => ui.getState().setGridSpacing(-10)).toThrow();
    expect(() => ui.getState().setGridSpacing(Number.POSITIVE_INFINITY)).toThrow();
  });

  test("extractUiPreferences and applyUiPreferences round-trip and clamp/validate", () => {
    const uiA = createUiStore();
    uiA.getState().setThemePreference("dark");
    uiA.getState().setSymmetry({ mode: "dn", order: 5, origin: { x: 3, y: -2 }, angleDeg: 15 });
    uiA.getState().setVertexSnapRadiusPx(24);
    uiA.getState().setGridSnapEnabled(true);
    uiA.getState().setGridSpacing(40);
    uiA.getState().setShowMeshOverlay(false);

    const prefs = uiA.getState().extractUiPreferences();
    const uiB = createUiStore();
    uiB.getState().applyUiPreferences(prefs);
    expect(uiB.getState().extractUiPreferences()).toEqual(prefs);

    uiB.getState().applyUiPreferences({ vertexSnapRadiusPx: 999 });
    expect(uiB.getState().vertexSnapRadiusPx).toBe(40);
    expect(() => uiB.getState().applyUiPreferences({ gridSpacing: -5 })).toThrow();
  });

  test("symmetry settings default to off at the origin, validate patches and reset", () => {
    const ui = createUiStore();
    expect(ui.getState().symmetry).toEqual({ mode: "off", order: 6, origin: { x: 0, y: 0 }, angleDeg: 0 });

    ui.getState().setSymmetry({ mode: "cn", order: 99 });
    expect(ui.getState().symmetry.mode).toBe("cn");
    expect(ui.getState().symmetry.order).toBe(16);

    ui.getState().setSymmetry({ origin: { x: 10, y: 20 }, angleDeg: 45 });
    expect(ui.getState().symmetry).toEqual({ mode: "cn", order: 16, origin: { x: 10, y: 20 }, angleDeg: 45 });
    expect(() => ui.getState().setSymmetry({ angleDeg: Number.NaN })).toThrow();

    ui.getState().resetSymmetry();
    expect(ui.getState().symmetry.origin).toEqual({ x: 0, y: 0 });
    expect(ui.getState().symmetry.angleDeg).toBe(0);
    expect(ui.getState().symmetry.mode).toBe("cn");
  });

  test("showFabricationOutlines defaults to false, toggles cleanly, and persists in UiPreferences", () => {
    const ui = createUiStore();
    expect(ui.getState().showFabricationOutlines).toBe(false);
    expect(ui.getState().extractUiPreferences().showFabricationOutlines).toBe(false);

    ui.getState().toggleShowFabricationOutlines();
    expect(ui.getState().showFabricationOutlines).toBe(true);
    expect(ui.getState().extractUiPreferences().showFabricationOutlines).toBe(true);

    ui.getState().setShowFabricationOutlines(false);
    expect(ui.getState().showFabricationOutlines).toBe(false);

    const uiB = createUiStore();
    uiB.getState().applyUiPreferences({ showFabricationOutlines: true });
    expect(uiB.getState().showFabricationOutlines).toBe(true);
  });

  test("showTaitGraph and showRedundantCrossings default to false, toggle cleanly, and persist in UiPreferences", () => {
    const ui = createUiStore();
    expect(ui.getState().showTaitGraph).toBe(false);
    expect(ui.getState().showRedundantCrossings).toBe(false);
    expect(ui.getState().extractUiPreferences().showTaitGraph).toBe(false);
    expect(ui.getState().extractUiPreferences().showRedundantCrossings).toBe(false);

    ui.getState().toggleShowTaitGraph();
    ui.getState().toggleShowRedundantCrossings();
    expect(ui.getState().showTaitGraph).toBe(true);
    expect(ui.getState().showRedundantCrossings).toBe(true);
    expect(ui.getState().extractUiPreferences().showTaitGraph).toBe(true);
    expect(ui.getState().extractUiPreferences().showRedundantCrossings).toBe(true);

    ui.getState().setShowTaitGraph(false);
    ui.getState().setShowRedundantCrossings(false);
    expect(ui.getState().showTaitGraph).toBe(false);
    expect(ui.getState().showRedundantCrossings).toBe(false);

    const uiB = createUiStore();
    uiB.getState().applyUiPreferences({ showTaitGraph: true, showRedundantCrossings: true });
    expect(uiB.getState().showTaitGraph).toBe(true);
    expect(uiB.getState().showRedundantCrossings).toBe(true);

    ui.getState().setBreaklineMode("flip");
    expect(ui.getState().breaklineMode).toBe("flip");
  });

  test("viewMode defaults to 2d and switches between 2d and 3d outside UiPreferences", () => {
    const ui = createUiStore();
    expect(ui.getState().viewMode).toBe("2d");
    expect(ui.getState().extractUiPreferences()).not.toHaveProperty("viewMode");

    ui.getState().setViewMode("3d");
    expect(ui.getState().viewMode).toBe("3d");
    expect(ui.getState().extractUiPreferences()).not.toHaveProperty("viewMode");

    ui.getState().setViewMode("2d");
    expect(ui.getState().viewMode).toBe("2d");
  });

  test("extrusion3d initializes with defaults, validates patches, and round-trips through UiPreferences", () => {
    const ui = createUiStore();
    expect(ui.getState().extrusion3d).toEqual({
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "none",
      baseplateThickness: 4,
      baseplateMargin: 8,
      quality: "standard",
      wireframe: false,
    });

    ui.getState().setExtrusion3d({
      profile: "beveled",
      thickness: 9.5,
      weaveHeight: 0,
      baseplate: "silhouette",
      baseplateThickness: 3,
      baseplateMargin: 12,
      quality: "fine",
      wireframe: true,
    });

    expect(ui.getState().extrusion3d).toEqual({
      profile: "beveled",
      thickness: 9.5,
      weaveHeight: 0,
      baseplate: "silhouette",
      baseplateThickness: 3,
      baseplateMargin: 12,
      quality: "fine",
      wireframe: true,
    });

    expect(() => ui.getState().setExtrusion3d({ thickness: 0 })).toThrow();
    expect(() => ui.getState().setExtrusion3d({ weaveHeight: -1 })).toThrow();
    expect(() => ui.getState().setExtrusion3d({ baseplateThickness: Number.NaN })).toThrow();
    expect(() => ui.getState().setExtrusion3d({ baseplateMargin: -2 })).toThrow();
    expect(() => ui.getState().setExtrusion3d({ profile: "invalid" as never })).toThrow();
    expect(() => ui.getState().setExtrusion3d({ wireframe: "yes" as never })).toThrow();

    const prefs = ui.getState().extractUiPreferences();
    expect(prefs.extrusion3d).toEqual(ui.getState().extrusion3d);

    const uiB = createUiStore();
    uiB.getState().applyUiPreferences(prefs);
    expect(uiB.getState().extrusion3d).toEqual(prefs.extrusion3d);

    uiB.getState().resetExtrusion3d();
    expect(uiB.getState().extrusion3d).toEqual({
      profile: "dome",
      thickness: 6,
      weaveHeight: 5,
      baseplate: "none",
      baseplateThickness: 4,
      baseplateMargin: 8,
      quality: "standard",
      wireframe: false,
    });
  });

  test("exportOptions initializes with defaults, updates partially via setExportOptions, and stays outside UiPreferences", () => {
    const ui = createUiStore();
    expect(ui.getState().exportOptions).toEqual({
      activeTab: "visual",
      padding: 16,
      transparentBackground: false,
      appearance: "hairline",
      cornerJoin: null,
      mergeSilhouette: false,
      unit: "px",
      targetWidthText: "",
      meshWidthText: "100",
    });
    expect(ui.getState().extractUiPreferences()).not.toHaveProperty("exportOptions");

    ui.getState().setExportOptions({
      activeTab: "fabrication",
      appearance: "filled",
      cornerJoin: "miter",
      mergeSilhouette: true,
      transparentBackground: true,
      padding: 8,
      unit: "mm",
      targetWidthText: "150",
    });
    expect(ui.getState().exportOptions).toEqual({
      activeTab: "fabrication",
      padding: 8,
      transparentBackground: true,
      appearance: "filled",
      cornerJoin: "miter",
      mergeSilhouette: true,
      unit: "mm",
      targetWidthText: "150",
      meshWidthText: "100",
    });

    ui.getState().setExportOptions({ activeTab: "mesh3d", meshWidthText: "225" });
    expect(ui.getState().exportOptions.activeTab).toBe("mesh3d");
    expect(ui.getState().exportOptions.meshWidthText).toBe("225");
    expect(ui.getState().exportOptions.unit).toBe("mm");
    expect(ui.getState().extractUiPreferences()).not.toHaveProperty("exportOptions");
  });

  test("generatorSettings keep the pattern and its options apart, and stay outside UiPreferences", () => {
    const ui = createUiStore();
    const { options, coons, image } = ui.getState().generatorSettings;
    ui.getState().setGeneratorSettings({ options: { ...options, polarRing: { ...options.polarRing, sectors: 12 } } });
    ui.getState().setGeneratorSettings({ pattern: "polarRing" });
    expect(ui.getState().generatorSettings).toEqual({
      pattern: "polarRing",
      options: { ...options, polarRing: { ...options.polarRing, sectors: 12 } },
      coons,
      image,
    });
    expect(ui.getState().extractUiPreferences()).not.toHaveProperty("generatorSettings");
  });
});

describe("transientStore", () => {
  test("manages camera, hover, drag, drawDraft, brushStroke, and resets interactions while keeping camera", () => {
    const transient = createTransientStore();
    const initial = transient.getState();

    expect(initial.camera).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(initial.pointerScreen).toBeNull();
    expect(initial.pointerWorld).toBeNull();
    expect(initial.hoveredVertexId).toBeNull();
    expect(initial.hoveredEdgeId).toBeNull();
    expect(initial.hoveredFaceId).toBeNull();
    expect(initial.hoveredStrandId).toBeNull();
    expect(initial.vertexDrag).toBeNull();
    expect(initial.drawDraft.points).toEqual([]);
    expect(initial.drawDraft.cursorPos).toBeNull();
    expect(initial.brushStroke).toBeNull();
    expect(initial.spacePanning).toBe(false);

    transient.getState().setCamera({ x: 120, y: -40, zoom: 2 });
    transient.getState().setPointer({ x: 300, y: 200 }, { x: 90, y: 120 });
    transient.getState().setHover({
      hoveredVertexId: "v1",
      hoveredEdgeId: "e1",
      hoveredFaceId: "f1",
      hoveredStrandId: "s1",
    });
    transient.getState().setVertexDrag({
      vertexId: "v1",
      originalPos: { x: 0, y: 0 },
      lastValidPos: { x: 10, y: 15 },
      invalidGhostPos: { x: 50, y: 50 },
      mergeTargetId: null,
    });
    transient.getState().setDrawDraft({
      points: [{ position: { x: 0, y: 0 }, snappedVertexId: "v1" }],
      cursorPos: { x: 10, y: 10 },
      snapTargetVertexId: null,
      snappedToGrid: true,
      previewValid: false,
      previewError: "Need at least 3 vertices",
    });
    transient.getState().setBrushStroke({
      kind: "edgeState",
      visitedIds: new Set(["e1", "e2"]),
      latchedEdgeState: "wall",
      latchedChirality: "right",
    });
    transient.getState().setSpacePanning(true);

    expect(transient.getState().camera).toEqual({ x: 120, y: -40, zoom: 2 });
    expect(transient.getState().pointerScreen).toEqual({ x: 300, y: 200 });
    expect(transient.getState().pointerWorld).toEqual({ x: 90, y: 120 });
    expect(transient.getState().hoveredVertexId).toBe("v1");
    expect(transient.getState().brushStroke?.latchedEdgeState).toBe("wall");
    expect(transient.getState().brushStroke?.latchedChirality).toBe("right");
    expect(transient.getState().spacePanning).toBe(true);

    expect(() => transient.getState().setCamera({ x: 0, y: 0, zoom: 0 })).toThrow();
    expect(() => transient.getState().setCamera({ x: Number.NaN, y: 0, zoom: 1 })).toThrow();

    transient.getState().resetTransientInteractions();
    expect(transient.getState().camera).toEqual({ x: 120, y: -40, zoom: 2 });
    expect(transient.getState().hoveredVertexId).toBeNull();
    expect(transient.getState().hoveredEdgeId).toBeNull();
    expect(transient.getState().hoveredFaceId).toBeNull();
    expect(transient.getState().hoveredStrandId).toBeNull();
    expect(transient.getState().vertexDrag).toBeNull();
    expect(transient.getState().drawDraft.points).toEqual([]);
    expect(transient.getState().drawDraft.cursorPos).toBeNull();
    expect(transient.getState().brushStroke).toBeNull();
    expect(transient.getState().spacePanning).toBe(false);
  });
});

describe("transientStore staging drafts", () => {
  test("holds Coons, extrude and symmetry-gizmo drafts and clears them on reset", () => {
    const transient = createTransientStore();
    const s = transient.getState();
    expect(s.coonsDraft).toBeNull();
    expect(s.extrudeDraft).toBeNull();
    expect(s.symmetryGizmoDrag).toBeNull();

    const coons = createCoonsDraft("arch", 3, 5);
    expect(coons.rows).toBe(3);
    expect(coons.cols).toBe(5);
    expect(coons.preset).toBe("arch");
    expect(coons.controls.corners[0]).toEqual({ x: -200, y: -150 });
    expect(coons.activeHandle).toBeNull();
    expect(() => createCoonsDraft("rectangle", 0, 2)).toThrow();

    s.setCoonsDraft(coons);
    s.setExtrudeDraft({
      edgeId: "e0",
      v0Id: "v0",
      v1Id: "v1",
      anchor: { x: 0, y: 0 },
      offset: { x: 0, y: 10 },
      normalLocked: false,
      p0: { x: 0, y: 10 },
      p1: { x: 10, y: 10 },
      weldV0Id: null,
      weldV1Id: null,
      valid: true,
      error: null,
    });
    s.setSymmetryGizmoDrag({ kind: "angle", startPointer: { x: 1, y: 1 }, startOrigin: { x: 0, y: 0 }, startAngleDeg: 0 });
    expect(transient.getState().coonsDraft).toBe(coons);
    expect(transient.getState().extrudeDraft?.edgeId).toBe("e0");
    expect(transient.getState().symmetryGizmoDrag?.kind).toBe("angle");

    transient.getState().resetTransientInteractions();
    expect(transient.getState().coonsDraft).toBeNull();
    expect(transient.getState().extrudeDraft).toBeNull();
    expect(transient.getState().symmetryGizmoDrag).toBeNull();
  });
});

describe("EditorContext isolation", () => {
  test("UI and transient store mutations never create undo entries or increment pipeline versions", () => {
    const initial = createInitialProject();
    const ctx = createEditorContext(initial);

    expect(defaultEditorContext.doc).toBeDefined();
    expect(defaultEditorContext.ui).toBeDefined();
    expect(defaultEditorContext.transient).toBeDefined();

    const baselineDerived = ctx.doc.getState().getDerived();
    let docNotifications = 0;
    const unsubscribe = ctx.doc.subscribe(() => {
      docNotifications += 1;
    });

    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("wall");
    ctx.ui.getState().setThemePreference("dark");
    ctx.ui.getState().setSystemDark(true);
    ctx.ui.getState().setSymmetry({ mode: "d2", origin: { x: 5, y: 5 } });
    ctx.ui.getState().setPinnedStrandId("strand-0");
    ctx.ui.getState().setWarningMessage("Watch out");

    ctx.transient.getState().setCamera({ x: 50, y: 75, zoom: 1.5 });
    ctx.transient.getState().setPointer({ x: 10, y: 20 }, { x: 30, y: 40 });
    ctx.transient.getState().setHover({ hoveredEdgeId: "e1", hoveredStrandId: "strand-0" });
    ctx.transient.getState().setSpacePanning(true);
    ctx.transient.getState().setCoonsDraft(createCoonsDraft("wave"));
    ctx.transient.getState().resetTransientInteractions();

    unsubscribe();

    expect(docNotifications).toBe(0);
    expect(ctx.doc.getState().canUndo()).toBe(false);
    expect(ctx.doc.getState().canRedo()).toBe(false);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(0);

    const afterDerived = ctx.doc.getState().getDerived();
    expect(afterDerived).toBe(baselineDerived);
    expect(afterDerived.meshVersion).toBe(baselineDerived.meshVersion);
    expect(afterDerived.topologyVersion).toBe(baselineDerived.topologyVersion);
    expect(afterDerived.geometryVersion).toBe(baselineDerived.geometryVersion);
  });
});
