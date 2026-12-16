import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  PROJECT_SCHEMA_VERSION,
  buildKnotFabricationOutlines,
  deserializeProject,
} from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import {
  DEFAULT_EXTRUSION_3D_PREFERENCES,
  EditorToolController,
  FabricationOutlineCache,
  PROJECT_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  applyGenerator,
  createAutosaveController,
  createEditorContext,
  createInitialProject,
  exportProjectFabricationSvg,
  exportProjectGlb,
  exportProjectStl,
  loadWorkspace,
} from "../index.ts";
import type { EditorContext, StorageAdapter } from "../index.ts";
import { click } from "../tools/__tests__/toolTestFixtures.ts";

class MemoryStorage implements StorageAdapter {
  private readonly map = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) {
      this.map.set(k, v);
    }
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

const origFileReader = globalThis.FileReader;

function installTestFileReader(): void {
  if (typeof globalThis.FileReader !== "undefined") {
    return;
  }
  class TestFileReader {
    result: ArrayBuffer | null = null;
    onloadend: (() => void) | null = null;
    readAsArrayBuffer(blob: Blob): void {
      blob.arrayBuffer().then((buf) => {
        this.result = buf;
        this.onloadend?.();
      });
    }
  }
  (globalThis as unknown as { FileReader: unknown }).FileReader = TestFileReader;
}

afterEach(() => {
  (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
});

function versions(ctx: EditorContext) {
  const d = ctx.doc.getState().getDerived();
  return { mesh: d.meshVersion, topology: d.topologyVersion, geometry: d.geometryVersion };
}

function parseStlSummary(stl: Uint8Array): {
  triCount: number;
  widthMm: number;
  minZ: number;
} {
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const triCount = view.getUint32(80, true);
  expect(stl.byteLength).toBe(84 + 50 * triCount);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  for (let t = 0; t < triCount; t++) {
    const off = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      const x = view.getFloat32(off + 12 + v * 12, true);
      const z = view.getFloat32(off + 20 + v * 12, true);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
    }
  }
  return { triCount, widthMm: maxX - minX, minZ };
}

function parseGlbJson(bytes: Uint8Array): Record<string, unknown> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67); // "glTF"
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.byteLength);
  const jsonChunkLen = view.getUint32(12, true);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a); // "JSON"
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonChunkLen))) as Record<
    string,
    unknown
  >;
}

describe("Seam 2 Phase 4 E2E — lazy fabrication cache & Fabrication SVG export", () => {
  test("lazy cache skips 2D editing work, caches across style edits, and drives hairline/filled mm Fabrication SVG", () => {
    const ctx = createEditorContext(createInitialProject());
    const controller = new EditorToolController(ctx);
    let spyBuilds = 0;
    const spyCache = new FabricationOutlineCache((geometry, options) => {
      spyBuilds += 1;
      return buildKnotFabricationOutlines(geometry, options);
    });

    // Normal 2D editing & derived state evaluation incur zero fabrication outline cost
    applyGenerator(ctx, "matrix", { rows: 2, cols: 2, width: 200, height: 200 });
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("wall");
    click(controller, { x: 0, y: -50 });
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 12 });
    spyCache.getOutlines(ctx.doc.getState().getDerived());
    expect(spyBuilds).toBe(1);

    // Style-only edits reuse the cached fabrication outlines in DocumentStore
    const docFab1 = ctx.doc.getState().getFabricationOutlines();
    ctx.doc.getState().setProjectStyle({ colorMode: "palette", paletteId: "celtic" });
    ctx.doc.getState().setStrandColorOverride(0, "#1a73e8");
    const docFab2 = ctx.doc.getState().getFabricationOutlines();
    expect(docFab2).toBe(docFab1);
    expect(spyCache.getOutlines(ctx.doc.getState().getDerived())).toBeDefined();
    expect(spyBuilds).toBe(1);

    // exportProjectFabricationSvg still picks up the new strand color in filled mode
    const filledSvg = exportProjectFabricationSvg(ctx, {
      appearance: "filled",
      unit: "mm",
      targetWidth: 150,
    });
    expect(filledSvg).toContain('width="150mm"');
    expect(filledSvg).toContain('fill="#1a73e8"');

    // Outlined stroke style invalidates the cache and emits deduplicated hairline seams
    ctx.doc.getState().setRibbonStroke({
      ribbonStyle: "outlined",
      outlineWidth: 2,
      outlineColor: "#222222",
      cornerJoin: "miter",
    });
    const outlinedFab = ctx.doc.getState().getFabricationOutlines();
    expect(outlinedFab).not.toBe(docFab1);
    expect(outlinedFab.strands[0]!.layers.map((l) => l.role)).toEqual(["outline", "fill"]);

    const hairlineMmSvg = exportProjectFabricationSvg(ctx, {
      appearance: "hairline",
      unit: "mm",
      targetWidth: 120,
    });
    expect(hairlineMmSvg).toContain('width="120mm"');
    expect(hairlineMmSvg).toContain('class="hairline-cut"');
    expect(hairlineMmSvg).toContain('stroke-linejoin="miter"');
    expect(hairlineMmSvg).not.toContain("<rect");

    // Undo restores prior stroke & cache cleanly
    ctx.doc.getState().undo();
    const afterUndoFab = ctx.doc.getState().getFabricationOutlines();
    expect(afterUndoFab.options.ribbonStroke.ribbonStyle).toBe("solid");
    expect(exportProjectFabricationSvg(ctx, { appearance: "filled", unit: "mm", targetWidth: 150 })).toBe(
      filledSvg,
    );
  });

  test("interlaced ribbonStyle, doubleGapRatio, and cornerJoin invalidate fabrication cache and restore on undo/redo", () => {
    const ctx = createEditorContext(createInitialProject());
    applyGenerator(ctx, "matrix", { rows: 2, cols: 2, width: 160, height: 160 });
    let spyBuilds = 0;
    const spyCache = new FabricationOutlineCache((geometry, options) => {
      spyBuilds += 1;
      return buildKnotFabricationOutlines(geometry, options);
    });

    const solidOutlines = spyCache.getOutlines(ctx.doc.getState().getDerived());
    expect(spyBuilds).toBe(1);
    expect(solidOutlines.options.ribbonStroke.ribbonStyle).toBe("solid");

    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "interlaced", doubleGapRatio: 0.35 });
    const interlacedOutlines = spyCache.getOutlines(ctx.doc.getState().getDerived());
    expect(spyBuilds).toBe(2);
    expect(interlacedOutlines).not.toBe(solidOutlines);
    expect(interlacedOutlines.options.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(interlacedOutlines.options.ribbonStroke.doubleGapRatio).toBe(0.35);

    // Style-only change reuses cache
    ctx.doc.getState().setProjectStyle({ inkColor: "#112233" });
    expect(spyCache.getOutlines(ctx.doc.getState().getDerived())).toBe(interlacedOutlines);
    expect(spyBuilds).toBe(2);

    // Updating doubleGapRatio or cornerJoin invalidates cache
    ctx.doc.getState().setRibbonStroke({ doubleGapRatio: 0.5 });
    const widerGapOutlines = spyCache.getOutlines(ctx.doc.getState().getDerived());
    expect(spyBuilds).toBe(3);
    expect(widerGapOutlines).not.toBe(interlacedOutlines);
    expect(widerGapOutlines.options.ribbonStroke.doubleGapRatio).toBe(0.5);

    const miterOutlines = spyCache.getOutlines(ctx.doc.getState().getDerived(), { cornerJoin: "miter" });
    expect(spyBuilds).toBe(4);
    expect(miterOutlines.options.cornerJoin).toBe("miter");

    // DocumentStore.getFabricationOutlines reflects undo/redo across interlaced edits
    const docBeforeUndo = ctx.doc.getState().getFabricationOutlines();
    expect(docBeforeUndo.options.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(docBeforeUndo.options.ribbonStroke.doubleGapRatio).toBe(0.5);

    ctx.doc.getState().undo();
    const docAfterGapUndo = ctx.doc.getState().getFabricationOutlines();
    expect(docAfterGapUndo.options.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(docAfterGapUndo.options.ribbonStroke.doubleGapRatio).toBe(0.35);

    // The ink colour change sits between the two ribbon stroke edits on the undo stack.
    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getFabricationOutlines().options.ribbonStroke.ribbonStyle).toBe("solid");

    ctx.doc.getState().redo();
    expect(ctx.doc.getState().getFabricationOutlines().options.ribbonStroke.ribbonStyle).toBe("interlaced");
  });
});

describe("Seam 2 Phase 4 E2E — showFabricationOutlines, extrusion3d & viewMode persistence", () => {
  test("autosave persists showFabricationOutlines and extrusion3d in UI prefs, keeps project at schema v2, and keeps viewMode non-undoable/transient", () => {
    const storage = new MemoryStorage();
    const ctx = createEditorContext(createInitialProject());
    const autosave = createAutosaveController(ctx, storage, { debounceMs: 0 });
    const baseVersions = versions(ctx);
    const baseUndoDepth = ctx.doc.temporal.getState().pastStates.length;

    // Toggle fabrication outlines, configure 3D extrusion, and switch viewMode
    ctx.ui.getState().setShowFabricationOutlines(true);
    ctx.ui.getState().setExtrusion3d({
      profile: "beveled",
      thickness: 6,
      weaveHeight: 4.5,
      baseplate: "circle",
      baseplateThickness: 2.5,
      baseplateMargin: 8,
      quality: "fine",
      wireframe: true,
    });
    ctx.ui.getState().setViewMode("3d");
    expect(ctx.ui.getState().viewMode).toBe("3d");
    ctx.ui.getState().setViewMode("2d");

    // None of these UI changes mutate the document pipeline or undo stack
    expect(versions(ctx)).toEqual(baseVersions);
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(baseUndoDepth);

    // Modify document so project key is written cleanly as schema v2
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 14 });
    autosave.flush();
    autosave.dispose();

    const rawProject = storage.getItem(PROJECT_STORAGE_KEY)!;
    const parsedProject = JSON.parse(rawProject) as Record<string, unknown>;
    expect(parsedProject.version).toBe(PROJECT_SCHEMA_VERSION);
    expect("extrusion3d" in parsedProject).toBe(false);
    expect("showFabricationOutlines" in parsedProject).toBe(false);
    expect("viewMode" in parsedProject).toBe(false);

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.project).toEqual(deserializeProject(rawProject));
    expect(loaded.uiPrefs.showFabricationOutlines).toBe(true);
    expect(loaded.uiPrefs.extrusion3d).toEqual({
      profile: "beveled",
      thickness: 6,
      weaveHeight: 4.5,
      baseplate: "circle",
      baseplateThickness: 2.5,
      baseplateMargin: 8,
      quality: "fine",
      wireframe: true,
    });

    const restoredCtx = createEditorContext(loaded.project);
    restoredCtx.ui.getState().applyUiPreferences(loaded.uiPrefs);
    expect(restoredCtx.ui.getState().viewMode).toBe("2d");
    expect(restoredCtx.ui.getState().showFabricationOutlines).toBe(true);
    expect(restoredCtx.ui.getState().extrusion3d).toEqual(loaded.uiPrefs.extrusion3d!);
  });

  test("corrupt extrusion3d prefs sanitize gracefully back to defaults on load", () => {
    const validProject: ProjectData = {
      ...createInitialProject(),
      version: 2,
      ribbon: { ...DEFAULT_RIBBON_PARAMS },
      ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
      style: DEFAULT_PROJECT_STYLE,
    };
    const storage = new MemoryStorage({
      [PROJECT_STORAGE_KEY]: JSON.stringify(validProject),
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        showFabricationOutlines: "yes",
        extrusion3d: {
          profile: "invalid-profile",
          thickness: -10,
          weaveHeight: -1,
          baseplate: "hexagon",
          baseplateThickness: 0,
          baseplateMargin: -5,
          quality: "ultra",
          wireframe: 123,
        },
      }),
    });

    const loaded = loadWorkspace(storage);
    expect(loaded.warning).toBeNull();
    expect(loaded.uiPrefs.showFabricationOutlines).toBeUndefined();
    expect(loaded.uiPrefs.extrusion3d).toEqual(DEFAULT_EXTRUSION_3D_PREFERENCES);
  });
});

describe("Seam 2 Phase 4 E2E — STL & GLB export through EditorContext", () => {
  test("exportProjectStl and exportProjectGlb honor extrusion3d, ribbonStroke, strand colors, and undo/redo", async () => {
    installTestFileReader();
    const ctx = createEditorContext(createInitialProject());
    applyGenerator(ctx, "polarRing", {
      rings: 2,
      sectors: 6,
      innerRadius: 50,
      outerRadius: 180,
      center: { x: 0, y: 0 },
    });
    ctx.doc.getState().setProjectStyle({ colorMode: "palette", paletteId: "celtic" });
    ctx.doc.getState().setStrandColorOverride(0, "#cc3300");

    // 1. STL export with silhouette baseplate & double rails
    ctx.ui.getState().setExtrusion3d({
      profile: "dome",
      thickness: 5,
      weaveHeight: 4,
      baseplate: "silhouette",
      baseplateThickness: 2,
      baseplateMargin: 5,
      quality: "draft",
    });
    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "double", doubleGapRatio: 0.4 });
    const doubleStl = exportProjectStl(ctx, { targetWidthMm: 140 });
    const doubleSummary = parseStlSummary(doubleStl);
    expect(doubleSummary.widthMm).toBeCloseTo(140, 1);
    expect(doubleSummary.minZ).toBeCloseTo(0, 2);

    // Removing baseplate reduces triangle count; undo/redo of ribbonStroke also updates STL
    ctx.ui.getState().setExtrusion3d({ baseplate: "none" });
    const noPlateStl = exportProjectStl(ctx, { targetWidthMm: 140 });
    const noPlateSummary = parseStlSummary(noPlateStl);
    expect(noPlateSummary.triCount).toBeLessThan(doubleSummary.triCount);

    ctx.doc.getState().undo(); // back from double -> solid
    const solidStl = exportProjectStl(ctx, { targetWidthMm: 140 });
    expect(parseStlSummary(solidStl).triCount).toBeLessThan(noPlateSummary.triCount);
    ctx.doc.getState().redo();
    expect(exportProjectStl(ctx, { targetWidthMm: 140 })).toEqual(noPlateStl);

    // 2. GLB export with rectangle baseplate preserves Strand_1 color, Baseplate, and meter scale
    ctx.ui.getState().setExtrusion3d({ baseplate: "rectangle", profile: "beveled", quality: "draft" });
    const glb = await exportProjectGlb(ctx, { targetWidthMm: 100 });
    const gltf = parseGlbJson(glb);
    const materials = gltf.materials as Array<{
      name?: string;
      pbrMetallicRoughness?: { baseColorFactor?: number[] };
    }>;
    const meshes = gltf.meshes as Array<{
      primitives: Array<{ attributes: { POSITION: number } }>;
    }>;
    const accessors = gltf.accessors as Array<{ min?: number[]; max?: number[] }>;

    expect(materials.some((m) => m.name === "Baseplate")).toBe(true);
    const strand1Mat = materials.find((m) => m.name === "Strand_1");
    const strand2Mat = materials.find((m) => m.name === "Strand_2");
    // glTF baseColorFactor is linear RGB: sRGB #cc3300 (0.8, 0.2, 0.0) -> (~0.6038, ~0.0331, 0)
    const factor1 = strand1Mat?.pbrMetallicRoughness?.baseColorFactor ?? [];
    expect(factor1[0]).toBeCloseTo(0.6038, 3);
    expect(factor1[1]).toBeCloseTo(0.0331, 3);
    expect(factor1[2]).toBeCloseTo(0, 3);
    expect(strand2Mat?.pbrMetallicRoughness?.baseColorFactor).not.toEqual(factor1);

    let minX = Infinity;
    let maxX = -Infinity;
    for (const m of meshes) {
      for (const prim of m.primitives) {
        const acc = accessors[prim.attributes.POSITION]!;
        if (acc.min && acc.max) {
          if (acc.min[0]! < minX) minX = acc.min[0]!;
          if (acc.max[0]! > maxX) maxX = acc.max[0]!;
        }
      }
    }
    expect(maxX - minX).toBeCloseTo(0.1, 3); // 100mm -> 0.1m
  });
});
