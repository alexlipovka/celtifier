import { describe, expect, test } from "bun:test";
import { createDocumentStore } from "./documentStore.ts";
import { createEditorContext, defaultEditorContext } from "./index.ts";
import { createInitialProject } from "./pipeline.ts";
import {
  getStrandColor,
  getStrandPalette,
  resolveCanvasColors,
  resolveTheme,
  resolveUiCanvasColors,
} from "./theme.ts";
import { createTransientStore } from "./transientStore.ts";
import { createUiStore } from "./uiStore.ts";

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
    ui.getState().setCustomInkColor("#abcdef");
    expect(resolveUiCanvasColors(ui.getState())).toEqual({
      resolvedTheme: "dark",
      backgroundColor: "#0f172a",
      inkColor: "#abcdef",
    });
  });

  test("getStrandPalette and getStrandColor return deterministic 8-10 studio colors with wrap-around", () => {
    const lightPalette = getStrandPalette("light");
    const darkPalette = getStrandPalette("dark");

    expect(lightPalette.length).toBeGreaterThanOrEqual(8);
    expect(lightPalette.length).toBeLessThanOrEqual(10);
    expect(darkPalette.length).toBeGreaterThanOrEqual(8);
    expect(darkPalette.length).toBeLessThanOrEqual(10);
    expect(new Set(lightPalette).size).toBe(lightPalette.length);
    expect(new Set(darkPalette).size).toBe(darkPalette.length);

    expect(getStrandColor(0, "light")).toBe(lightPalette[0]!);
    expect(getStrandColor(lightPalette.length, "light")).toBe(lightPalette[0]!);
    expect(getStrandColor(-1, "dark")).toBe(darkPalette[darkPalette.length - 1]!);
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
    expect(s.customInkColor).toBeNull();
    expect(s.customBackgroundColor).toBeNull();
    expect(s.colorByStrand).toBe(false);
    expect(s.vertexSnapEnabled).toBe(true);
    expect(s.vertexSnapRadiusPx).toBe(12);
    expect(s.gridSnapEnabled).toBe(false);
    expect(s.gridSpacing).toBe(25);
    expect(s.showMeshOverlay).toBe(true);
    expect(s.showGrid).toBe(true);
    expect(s.inspectorOpen).toBe(true);
    expect(s.warningMessage).toBeNull();

    ui.getState().setActiveTool("draw");
    ui.getState().setDrawMode("polygon");
    ui.getState().setBreaklineMode("wall");
    ui.getState().setPinnedStrandId("strand-1");
    ui.getState().setThemePreference("dark");
    ui.getState().setSystemDark(true);
    ui.getState().setCustomInkColor("#ffffff");
    ui.getState().setCustomBackgroundColor("#000000");
    ui.getState().toggleColorByStrand();
    ui.getState().toggleVertexSnapEnabled();
    ui.getState().toggleGridSnapEnabled();
    ui.getState().toggleShowMeshOverlay();
    ui.getState().toggleShowGrid();
    ui.getState().toggleInspectorOpen();
    ui.getState().setWarningMessage("Invalid polygon");

    expect(ui.getState().activeTool).toBe("draw");
    expect(ui.getState().drawMode).toBe("polygon");
    expect(ui.getState().breaklineMode).toBe("wall");
    expect(ui.getState().pinnedStrandId).toBe("strand-1");
    expect(ui.getState().themePreference).toBe("dark");
    expect(ui.getState().systemDark).toBe(true);
    expect(ui.getState().customInkColor).toBe("#ffffff");
    expect(ui.getState().customBackgroundColor).toBe("#000000");
    expect(ui.getState().colorByStrand).toBe(true);
    expect(ui.getState().vertexSnapEnabled).toBe(false);
    expect(ui.getState().gridSnapEnabled).toBe(true);
    expect(ui.getState().showMeshOverlay).toBe(false);
    expect(ui.getState().showGrid).toBe(false);
    expect(ui.getState().inspectorOpen).toBe(false);
    expect(ui.getState().warningMessage).toBe("Invalid polygon");

    ui.getState().resetColorsToTheme();
    expect(ui.getState().customInkColor).toBeNull();
    expect(ui.getState().customBackgroundColor).toBeNull();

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
    uiA.getState().setCustomInkColor("#abcdef");
    uiA.getState().setColorByStrand(true);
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
      kind: "breakline",
      visitedIds: new Set(["e1", "e2"]),
      latchedEdgeState: "wall",
    });
    transient.getState().setSpacePanning(true);

    expect(transient.getState().camera).toEqual({ x: 120, y: -40, zoom: 2 });
    expect(transient.getState().pointerScreen).toEqual({ x: 300, y: 200 });
    expect(transient.getState().pointerWorld).toEqual({ x: 90, y: 120 });
    expect(transient.getState().hoveredVertexId).toBe("v1");
    expect(transient.getState().brushStroke?.latchedEdgeState).toBe("wall");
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
    ctx.ui.getState().setCustomBackgroundColor("#101010");
    ctx.ui.getState().toggleColorByStrand();
    ctx.ui.getState().setPinnedStrandId("strand-0");
    ctx.ui.getState().setWarningMessage("Watch out");

    ctx.transient.getState().setCamera({ x: 50, y: 75, zoom: 1.5 });
    ctx.transient.getState().setPointer({ x: 10, y: 20 }, { x: 30, y: 40 });
    ctx.transient.getState().setHover({ hoveredEdgeId: "e1", hoveredStrandId: "strand-0" });
    ctx.transient.getState().setSpacePanning(true);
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
