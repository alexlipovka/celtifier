import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  deserializeProject,
  generateMatrixMesh,
  meshToProjectData,
} from "../../core/index.ts";
import type { ProjectData, Vec2 } from "../../core/index.ts";
import { centerSymmetryOnMesh, makeSingleStrand, subdivideMesh } from "../../ui/inspectorActions.ts";
import {
  EditorToolController,
  PROJECT_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  applyCoonsStaging,
  createAutosaveController,
  createEditorContext,
  exportProjectSvg,
  getCoonsDraftPreview,
  loadWorkspace,
  setCoonsPreset,
  startCoonsStaging,
} from "../index.ts";
import type { EditorContext, StorageAdapter } from "../index.ts";
import { click, edgeAt, hasVertex, makeGridContext } from "../tools/__tests__/toolTestFixtures.ts";

class MemoryStorage implements StorageAdapter {
  private readonly map = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.map.set(k, v);
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function emptyContext() {
  const project: ProjectData = {
    version: 2,
    vertices: [],
    faces: [],
    edgeStates: [],
    cornerOverrides: [],
    ribbon: { ...DEFAULT_RIBBON_PARAMS },
    ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
    style: DEFAULT_PROJECT_STYLE,
  };
  const ctx = createEditorContext(project);
  return { ctx, controller: new EditorToolController(ctx) };
}

function drawQuad(ctx: EditorContext, controller: EditorToolController, pts: Vec2[]): void {
  ctx.ui.getState().setActiveTool("draw");
  ctx.ui.getState().setDrawMode("quad");
  for (const p of pts) click(controller, p);
}

function versions(ctx: EditorContext) {
  const d = ctx.doc.getState().getDerived();
  return { mesh: d.meshVersion, topology: d.topologyVersion, geometry: d.geometryVersion };
}

const undoDepth = (ctx: EditorContext) => ctx.doc.temporal.getState().pastStates.length;
const faceCount = (ctx: EditorContext) => ctx.doc.getState().project.faces.length;

describe("Seam 2 Phase 3 — styling, corners and caching", () => {
  test("style and stroke edits skip mesh/topology/geometry work, reach the SVG export, and undo one step each", () => {
    const { ctx } = makeGridContext({ x: -100, y: -100 });
    const before = versions(ctx);
    const derived = ctx.doc.getState().getDerived();
    const doc = () => ctx.doc.getState();

    doc().setRibbonStroke({ ribbonStyle: "outlined", outlineWidth: 2 });
    doc().setProjectStyle({ colorMode: "palette", paletteId: "nordic" });
    doc().setStrandColorOverride(0, "#ff00aa");
    expect(versions(ctx)).toEqual(before);
    expect(doc().getDerived().geometry).toBe(derived.geometry);
    expect(undoDepth(ctx)).toBe(3);

    const svg = exportProjectSvg(ctx);
    expect(svg).toContain('class="ribbon-outline"');
    expect(svg).toContain('stroke="#ff00aa"');
    doc().setRibbonStroke({ ribbonStyle: "double" });
    expect(exportProjectSvg(ctx, { transparentBackground: true })).toMatch(/class="ribbon-slit"[^>]*stroke="#ffffff"/);

    for (let i = 0; i < 4; i++) doc().undo();
    expect(doc().project.ribbonStroke).toEqual(DEFAULT_RIBBON_STROKE_STYLE);
    expect(doc().project.style).toEqual(DEFAULT_PROJECT_STYLE);
    expect(versions(ctx)).toEqual(before);
  });

  test("interlaced ribbonStyle and doubleGapRatio skip geometry rebuilds, persist via autosave, and undo/redo cleanly", () => {
    const { ctx } = makeGridContext({ x: -100, y: -100 });
    const before = versions(ctx);
    const derivedBefore = ctx.doc.getState().getDerived();
    const storage = new MemoryStorage();
    const autosave = createAutosaveController(ctx, storage, { debounceMs: 0 });

    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "interlaced", doubleGapRatio: 0.35, cornerJoin: "miter" });
    expect(versions(ctx)).toEqual(before);
    expect(ctx.doc.getState().getDerived().geometry).toBe(derivedBefore.geometry);

    ctx.doc.getState().setRibbonStroke({ doubleGapRatio: 0.45 });
    expect(versions(ctx)).toEqual(before);
    expect(undoDepth(ctx)).toBe(2);

    autosave.flush();
    autosave.dispose();
    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project.ribbonStroke).toMatchObject({
      ribbonStyle: "interlaced",
      doubleGapRatio: 0.45,
      cornerJoin: "miter",
    });

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(ctx.doc.getState().project.ribbonStroke.doubleGapRatio).toBe(0.35);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.ribbonStroke).toEqual(DEFAULT_RIBBON_STROKE_STYLE);

    ctx.doc.getState().redo();
    expect(ctx.doc.getState().project.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(ctx.doc.getState().project.ribbonStroke.doubleGapRatio).toBe(0.35);
  });

  test("corner painting re-curves without re-solving topology, inherits on interior walls, and clears when the wall goes away", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, { x: 0, y: -50 });
    const afterWall = versions(ctx);

    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("pinched");
    click(controller, { x: 0, y: -50 });
    const afterCorner = versions(ctx);
    expect(afterCorner.topology).toBe(afterWall.topology);
    expect(afterCorner.geometry).toBe(afterWall.geometry + 1);
    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 0, y: -100 }, { x: 0, y: 0 }))).toBe("pinched");

    ui.setActiveTool("breakline");
    ui.setBreaklineMode("cross");
    click(controller, { x: 0, y: -50 });
    expect(ctx.doc.getState().project.cornerOverrides).toEqual([]);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(1);
  });

  test("Reset all corners clears every override in one undo step", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setSymmetry({ mode: "d2" });
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("edge");
    ctx.ui.getState().setCornerBrushStyle("sharp");
    click(controller, { x: -50, y: -100 }); // D2: four boundary edges at once
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(4);
    const depth = undoDepth(ctx);
    ctx.doc.getState().resetAllCornerOverrides();
    expect(ctx.doc.getState().project.cornerOverrides).toEqual([]);
    expect(undoDepth(ctx)).toBe(depth + 1);
  });
});

describe("Seam 2 Phase 3 — v1 autosave migration", () => {
  test("a v1 autosave with legacy colour prefs loads as v2 and autosaves back as lossless v2", () => {
    const v2 = meshToProjectData(generateMatrixMesh({ rows: 2, cols: 2 }), DEFAULT_RIBBON_PARAMS);
    const { cornerOverrides: _c, ribbonStroke: _r, style: _s, ...rest } = v2;
    const storage = new MemoryStorage({
      [PROJECT_STORAGE_KEY]: JSON.stringify({ ...rest, version: 1 }),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({ themePreference: "dark", customInkColor: "#abcdef", colorByStrand: true }),
    });
    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project.style).toMatchObject({ colorMode: "palette", inkColor: "#abcdef" });

    const ctx = createEditorContext(loaded.project);
    const autosave = createAutosaveController(ctx, storage, { debounceMs: 0 });
    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "double" });
    autosave.flush();
    autosave.dispose();
    const saved = deserializeProject(storage.getItem(PROJECT_STORAGE_KEY)!);
    expect(JSON.parse(storage.getItem(PROJECT_STORAGE_KEY)!).version).toBe(2);
    expect(saved).toEqual(ctx.doc.getState().project);
    expect(loadWorkspace(storage).project).toEqual(saved);
  });
});

describe("Seam 2 Phase 3 — single-strand solver", () => {
  test("Make Single Strand ignores symmetry, drops overrides on flipped walls, and undoes in one step", () => {
    const { ctx, controller } = makeGridContext({ x: -150, y: -150 }, 3, 3);
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    for (const p of [{ x: -50, y: 0 }, { x: 50, y: 0 }, { x: 0, y: -50 }, { x: 0, y: 50 }]) click(controller, p);
    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("pike");
    click(controller, { x: -50, y: 0 });
    const before = ctx.doc.getState().getDerived().topology.loopCount;
    expect(before).toBeGreaterThan(1);
    ui.setSymmetry({ mode: "dn", order: 4 });
    const depth = undoDepth(ctx);

    makeSingleStrand(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(1);
    expect(undoDepth(ctx)).toBe(depth + 1);
    const mesh = ctx.doc.getState().getDerived().mesh;
    for (const o of ctx.doc.getState().project.cornerOverrides) {
      expect(mesh.getEffectiveEdgeState(mesh.findEdgeBetween(o.vertices[0], o.vertices[1])!.id)).toBe("wall");
    }

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(before);
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(1);
  });

  test("a disconnected mesh solves to one strand per component with a status note", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 }, 1, 3);
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: 50, y: -50 }); // drop the middle cell -> two 1x1 islands
    ctx.ui.getState().setActiveTool("draw");
    drawQuad(ctx, controller, [{ x: 300, y: -100 }, { x: 400, y: -100 }, { x: 400, y: 0 }, { x: 300, y: 0 }]);
    drawQuad(ctx, controller, [{ x: 400, y: -100 }, { x: 500, y: -100 }, { x: 500, y: 0 }, { x: 400, y: 0 }]);
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("wall");
    click(controller, { x: 400, y: -50 });
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBeGreaterThan(3);

    makeSingleStrand(ctx);
    expect(ctx.doc.getState().getDerived().topology.loopCount).toBe(3);
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
  });
});

describe("Seam 2 Phase 3 — symmetry across tools", () => {
  test("D2 and Cn draw replicate in one undo step; a straddling face is deduplicated", () => {
    const d2 = emptyContext();
    d2.ctx.ui.getState().setSymmetry({ mode: "d2" });
    drawQuad(d2.ctx, d2.controller, [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 150 }, { x: 50, y: 150 }]);
    expect(faceCount(d2.ctx)).toBe(4);
    expect(undoDepth(d2.ctx)).toBe(1);

    const cn = emptyContext();
    cn.ctx.ui.getState().setSymmetry({ mode: "cn", order: 3 });
    drawQuad(cn.ctx, cn.controller, [{ x: 100, y: -20 }, { x: 200, y: -20 }, { x: 200, y: 20 }, { x: 100, y: 20 }]);
    expect(faceCount(cn.ctx)).toBe(3);
    cn.ctx.doc.getState().undo();
    expect(faceCount(cn.ctx)).toBe(0);

    const d1 = emptyContext();
    d1.ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    drawQuad(d1.ctx, d1.controller, [{ x: -50, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: -50, y: 50 }]);
    expect(faceCount(d1.ctx)).toBe(1);
  });

  test("Dn delete removes all partner faces; Cn extrude replicates on every rotated boundary edge", () => {
    const del = makeGridContext({ x: -200, y: -200 }, 4, 4);
    del.ctx.ui.getState().setSymmetry({ mode: "dn", order: 4 });
    del.ctx.ui.getState().setActiveTool("deleteFace");
    click(del.controller, { x: -150, y: -50 }); // 8 partners in D4
    expect(faceCount(del.ctx)).toBe(8);
    del.ctx.doc.getState().undo();
    expect(faceCount(del.ctx)).toBe(16);

    const ext = makeGridContext({ x: -100, y: -100 }, 2, 2);
    ext.ctx.ui.getState().setSymmetry({ mode: "cn", order: 4 });
    ext.ctx.ui.getState().setActiveTool("extrude");
    ext.controller.onPointerDown({ x: -50, y: -100 });
    ext.controller.onPointerMove({ x: -40, y: -170 }, { shiftKey: true });
    ext.controller.onPointerUp({ x: -40, y: -170 });
    expect(faceCount(ext.ctx)).toBe(8);
    expect(undoDepth(ext.ctx)).toBe(1);
    for (const p of [{ x: -100, y: -170 }, { x: 170, y: -100 }, { x: 100, y: 170 }, { x: -170, y: 100 }]) {
      expect(hasVertex(ext.ctx, p)).toBe(true);
    }
  });

  test("Move Vertex is best-effort on a partially symmetric mesh and pins the Center on Mesh origin", () => {
    const { ctx, controller } = makeGridContext({ x: 0, y: 0 }, 2, 2);
    centerSymmetryOnMesh(ctx);
    expect(ctx.ui.getState().symmetry.origin).toEqual({ x: 100, y: 100 });
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    ctx.ui.getState().setActiveTool("deleteFace");
    ctx.ui.getState().setSymmetry({ mode: "off" });
    click(controller, { x: 150, y: 150 }); // break the symmetry
    ctx.ui.getState().setSymmetry({ mode: "d1" });
    ctx.ui.getState().setActiveTool("select");

    // (200,200) is gone, so moving (0,200) has no partner and moves alone.
    controller.onPointerDown({ x: 0, y: 200 });
    controller.onPointerMove({ x: -20, y: 210 });
    controller.onPointerUp({ x: -20, y: 210 });
    expect(hasVertex(ctx, { x: -20, y: 210 })).toBe(true);
    expect(hasVertex(ctx, { x: 220, y: 210 })).toBe(false);
    expect(ctx.doc.getState().project.vertices.filter((v) => v.x === 200)).toHaveLength(2);

    ctx.ui.getState().setSymmetry({ mode: "dn", order: 4 });
    controller.onPointerDown({ x: 100, y: 100 });
    controller.onPointerMove({ x: 120, y: 90 });
    controller.onPointerUp({ x: 120, y: 90 });
    expect(hasVertex(ctx, { x: 100, y: 100 })).toBe(true);
  });
});

describe("Seam 2 Phase 3 — Coons Patch staging and subdivision", () => {
  test("staging suspends symmetry, blocks invalid sub-quads, cancels with Esc, and applies as one step", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    startCoonsStaging(ctx, { preset: "rectangle", rows: 3, cols: 3 });
    const tr = ctx.transient.getState().coonsDraft!.controls.corners[1];

    controller.onPointerDown({ x: -200, y: -150 });
    controller.onPointerMove({ x: 260, y: 160 }); // drag TL past BR -> folded patch
    controller.onPointerUp({ x: 260, y: 160 });
    const draft = ctx.transient.getState().coonsDraft!;
    expect(draft.controls.corners[1]).toEqual(tr);
    expect(getCoonsDraftPreview(draft).valid).toBe(false);
    expect(applyCoonsStaging(ctx).ok).toBe(false);
    expect(ctx.transient.getState().coonsDraft).not.toBeNull();
    expect(faceCount(ctx)).toBe(4);
    expect(undoDepth(ctx)).toBe(0);

    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().coonsDraft).toBeNull();
    expect(faceCount(ctx)).toBe(4);

    startCoonsStaging(ctx, { preset: "rectangle", rows: 3, cols: 3 });
    expect(setCoonsPreset(ctx, "banner").ok).toBe(true);
    expect(applyCoonsStaging(ctx).ok).toBe(true);
    expect(faceCount(ctx)).toBe(9);
    expect(undoDepth(ctx)).toBe(1);
    expect(ctx.doc.getState().project.generator?.kind).toBe("coonsPatch");
    ctx.doc.getState().undo();
    expect(faceCount(ctx)).toBe(4);
  });

  test("Subdivide keeps walls and overrides on split children as one step and reports the face cap", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, { x: 0, y: -50 });
    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("pinched");
    click(controller, { x: 0, y: -50 });

    subdivideMesh(ctx, "smooth");
    expect(faceCount(ctx)).toBe(16);
    expect(undoDepth(ctx)).toBe(3);
    const project = ctx.doc.getState().project;
    expect(project.cornerOverrides.map((o) => o.cornerStyle)).toEqual(["pinched", "pinched"]);

    subdivideMesh(ctx, "pinCorners", 63);
    expect(faceCount(ctx)).toBe(16);
    expect(undoDepth(ctx)).toBe(3);
    expect(ctx.ui.getState().warningMessage).toMatch(/64 faces/);

    ctx.doc.getState().undo();
    expect(faceCount(ctx)).toBe(4);
  });
});
