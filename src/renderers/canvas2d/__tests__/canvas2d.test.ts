import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import {
  addLayerBelow,
  createImageLayer,
  withLayerProps,
  DEFAULT_RIBBON_PARAMS,
  HalfEdgeMesh,
  STRAND_PALETTES,
  bridgeSegments,
  buildKnotGeometry,
  computeRailMetrics,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePrimeKnotMesh,
  meshToProjectData,
  resolveRibbonStrokeStyle,
  solveKnot,
} from "../../../core/index.ts";
import type { VertexPair } from "../../../core/index.ts";
import { bodyOverLegKnot } from "../../../core/__tests__/referenceKnots.ts";
import { exportProjectSvg } from "../../../editor/exportController.ts";
import { createImageAssetStore } from "../../../editor/imageAssetStore.ts";
import { clearCanvas } from "../../../editor/persistence.ts";
import { readProjectSketch } from "../../../editor/sketchProject.ts";
import { createInitialProject } from "../../../editor/pipeline.ts";
import {
  withProjectEdgeChirality,
  withProjectEdgeState,
  withProjectLink,
  withProjectSeams,
} from "../../../editor/projectEdits.ts";
import { screenToWorld } from "../../../editor/tools/coords.ts";
import { EditorToolController } from "../../../editor/tools/toolController.ts";
import { DEFAULT_IMAGE_GENERATOR_OPTIONS, applyImageGenerator, copyLayer, createEditorContext } from "../../../editor/index.ts";
import type { ReferenceImage } from "../../../editor/index.ts";
import { getStampFrame, startStampStaging } from "../../../editor/tools/index.ts";
import { edgeAt, makeGridContext } from "../../../editor/tools/__tests__/toolTestFixtures.ts";
import { createCoonsDraft } from "../../../editor/transientStore.ts";
import { Canvas2DPathCache, buildInterlacedKnotPaths, buildKnotPaths } from "../pathCache.ts";
import { Canvas2DRenderer } from "../renderer.ts";
import { ViewportController } from "../viewportController.ts";

interface PathCommand {
  readonly op: "moveTo" | "lineTo" | "bezierCurveTo" | "closePath";
  readonly args: readonly number[];
}

class FakePath2D {
  readonly commands: PathCommand[] = [];

  moveTo(x: number, y: number): void {
    this.commands.push({ op: "moveTo", args: [x, y] });
  }

  lineTo(x: number, y: number): void {
    this.commands.push({ op: "lineTo", args: [x, y] });
  }

  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void {
    this.commands.push({
      op: "bezierCurveTo",
      args: [cp1x, cp1y, cp2x, cp2y, x, y],
    });
  }

  closePath(): void {
    this.commands.push({ op: "closePath", args: [] });
  }
}

const originalPath2D = globalThis.Path2D;

beforeEach(() => {
  globalThis.Path2D = FakePath2D as unknown as typeof Path2D;
});

afterEach(() => {
  globalThis.Path2D = originalPath2D;
});

describe("Canvas2DPathCache", () => {
  test("fills the strand up to the tips of its cat's ears, and again when their reach changes", () => {
    const ctx = createEditorContext(createInitialProject());
    const cache = new Canvas2DPathCache();
    const stroke = resolveRibbonStrokeStyle();
    const { vertices } = ctx.doc.getState().project;
    const left = Math.min(...vertices.map((v) => v.x));
    const top = Math.min(...vertices.map((v) => v.y));
    const distanceToCorner = (): number | null => {
      const derived = ctx.doc.getState().getDerived();
      const fills = derived.geometry.strands.map((_, index) =>
        cache.getTaperedFill(derived, null, stroke, { pass: "strand", index, role: "stroke" }),
      );
      if (fills.includes(null)) return null;
      const points = fills.flatMap((path) => (path as unknown as FakePath2D).commands.filter((c) => c.args.length === 2));
      return Math.min(...points.map(({ args: [x, y] }) => Math.hypot(x! - left, y! - top)));
    };
    expect(distanceToCorner()).toBeNull();

    ctx.doc.getState().setRibbonParams({ vertexCornerStyle: "catsEar", earReach: 0.5 });
    const halfway = distanceToCorner()!;
    ctx.doc.getState().setRibbonParams({ earReach: 1 });
    expect(halfway).toBeGreaterThan(3);
    expect(distanceToCorner()).toBeCloseTo(0, 6);
  });

  test("builds closed strand Path2D and bridge Path2D and caches strictly by geometryVersion", () => {
    const ctx = createEditorContext(createInitialProject());
    const cache = new Canvas2DPathCache();

    const derived1 = ctx.doc.getState().getDerived();
    const cached1 = cache.getPaths(derived1);
    expect(cached1.geometryVersion).toBe(derived1.geometryVersion);
    expect(cached1.strands.length).toBe(derived1.geometry.strands.length);
    expect(cached1.bridges.length).toBe(derived1.geometry.bridges.length);

    const strand0 = derived1.geometry.strands[0]!;
    const strandPath = cached1.strands[0]!.path as unknown as FakePath2D;
    expect(strandPath.commands[0]).toEqual({
      op: "moveTo",
      args: [strand0.segments[0]!.p0.x, strand0.segments[0]!.p0.y],
    });
    expect(strandPath.commands.filter((c) => c.op === "bezierCurveTo").length).toBe(
      strand0.segments.length,
    );
    expect(strandPath.commands.at(-1)).toEqual({ op: "closePath", args: [] });

    const bridge0 = derived1.geometry.bridges[0]!;
    const bridgePath = cached1.bridges[0]!.path as unknown as FakePath2D;
    expect(bridgePath.commands).toEqual([
      { op: "moveTo", args: [bridge0.inSegment.p0.x, bridge0.inSegment.p0.y] },
      {
        op: "bezierCurveTo",
        args: [
          bridge0.inSegment.p1.x,
          bridge0.inSegment.p1.y,
          bridge0.inSegment.p2.x,
          bridge0.inSegment.p2.y,
          bridge0.inSegment.p3.x,
          bridge0.inSegment.p3.y,
        ],
      },
      {
        op: "bezierCurveTo",
        args: [
          bridge0.outSegment.p1.x,
          bridge0.outSegment.p1.y,
          bridge0.outSegment.p2.x,
          bridge0.outSegment.p2.y,
          bridge0.outSegment.p3.x,
          bridge0.outSegment.p3.y,
        ],
      },
    ]);

    // Same geometryVersion returns exact cached reference without rebuilding
    const cachedAgain = cache.getPaths({ ...derived1 });
    expect(cachedAgain).toBe(cached1);

    // Changing ribbon params increments geometryVersion and invalidates cache
    ctx.doc.getState().setRibbonParams({ ribbonWidth: 20 });
    const derived2 = ctx.doc.getState().getDerived();
    expect(derived2.geometryVersion).toBeGreaterThan(derived1.geometryVersion);
    const cached2 = cache.getPaths(derived2);
    expect(cached2).not.toBe(cached1);
    expect(cached2.geometryVersion).toBe(derived2.geometryVersion);
  });

  test("builds interlaced rail and bridge Path2Ds and caches by geometryVersion and rail stroke", () => {
    const ctx = createEditorContext(createInitialProject());
    const cache = new Canvas2DPathCache();
    const derived1 = ctx.doc.getState().getDerived();

    const pure = buildInterlacedKnotPaths(derived1.geometry, resolveRibbonStrokeStyle());
    expect(pure.rails).toHaveLength(2 * derived1.geometry.strands.length);
    expect(pure.bridges).toHaveLength(4 * derived1.geometry.bridges.length);
    const railCmds = (pure.rails[0]!.path as unknown as FakePath2D).commands;
    expect(railCmds[0]!.op).toBe("moveTo");
    expect(railCmds.some((c) => c.op === "lineTo")).toBe(true);
    expect(railCmds.at(-1)).toEqual({ op: "closePath", args: [] });
    const bridgeCmds = (pure.bridges[0]!.path as unknown as FakePath2D).commands;
    expect(bridgeCmds[0]!.op).toBe("moveTo");
    expect(bridgeCmds.some((c) => c.op === "lineTo")).toBe(true);
    expect(bridgeCmds.at(-1)!.op).not.toBe("closePath");

    const cached1 = cache.getInterlacedPaths(derived1, resolveRibbonStrokeStyle({ doubleGapRatio: 0.4, cornerJoin: "round" }));
    expect(cached1.geometryVersion).toBe(derived1.geometryVersion);
    expect(cached1.stroke.doubleGapRatio).toBe(0.4);
    expect(cached1.stroke.cornerJoin).toBe("round");
    expect(cache.getInterlacedPaths({ ...derived1 }, resolveRibbonStrokeStyle({ doubleGapRatio: 0.4, cornerJoin: "round" }))).toBe(cached1);

    const diffGap = cache.getInterlacedPaths(derived1, resolveRibbonStrokeStyle({ doubleGapRatio: 0.5, cornerJoin: "round" }));
    expect(diffGap).not.toBe(cached1);
    expect(diffGap.stroke.doubleGapRatio).toBe(0.5);

    const diffJoin = cache.getInterlacedPaths(derived1, resolveRibbonStrokeStyle({ doubleGapRatio: 0.5, cornerJoin: "miter" }));
    expect(diffJoin).not.toBe(diffGap);
    expect(diffJoin.stroke.cornerJoin).toBe("miter");
    const diffLimit = resolveRibbonStrokeStyle({ doubleGapRatio: 0.5, cornerJoin: "miter", miterLimit: 6 });
    expect(new Canvas2DPathCache().getInterlacedPaths(derived1, diffLimit).stroke.miterLimit).toBe(6);

    ctx.doc.getState().setRibbonParams({ ribbonWidth: 20 });
    const derived2 = ctx.doc.getState().getDerived();
    const diffGeom = cache.getInterlacedPaths(derived2, resolveRibbonStrokeStyle({ doubleGapRatio: 0.5, cornerJoin: "miter" }));
    expect(diffGeom).not.toBe(diffJoin);
    expect(diffGeom.geometryVersion).toBe(derived2.geometryVersion);

    cache.clear();
    expect(cache.getInterlacedPaths(derived2, resolveRibbonStrokeStyle({ doubleGapRatio: 0.5, cornerJoin: "miter" }))).not.toBe(diffGeom);
  });

  test("draws a bridge round a bend in a straight over-strand", () => {
    const mesh = generatePerspectiveMesh({ rows: 4, cols: 5, width: 600, height: 450 });
    const geometry = buildKnotGeometry(mesh, solveKnot(mesh), { strandStyle: "straight", crossingAngleMode: "manual" });
    const { bridges } = buildKnotPaths(geometry);
    const bent = geometry.bridges.findIndex((b) => b.leadSegment || b.trailSegment);
    expect(bent).toBeGreaterThanOrEqual(0);
    const { commands } = bridges[bent]!.path as unknown as FakePath2D;
    const path = bridgeSegments(geometry.bridges[bent]!);
    expect(commands.map((c) => c.op)).toEqual(["moveTo", ...path.map(() => "bezierCurveTo" as const)]);
    expect(commands.map((c) => c.args.slice(-2))).toEqual([
      [path[0]!.p0.x, path[0]!.p0.y],
      ...path.map((seg) => [seg.p3.x, seg.p3.y]),
    ]);
  });
});

interface RecordedDrawCall {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly state: {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly miterLimit: number;
    readonly globalAlpha: number;
    readonly lineDash: readonly number[];
  };
}

function createMockCanvas2DContext() {
  const calls: RecordedDrawCall[] = [];
  let lineDash: number[] = [];

  const ctx2d = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt" as CanvasLineCap,
    lineJoin: "miter" as CanvasLineJoin,
    miterLimit: 10,
    globalAlpha: 1,

    snapshot() {
      return {
        fillStyle: String(this.fillStyle),
        strokeStyle: String(this.strokeStyle),
        lineWidth: this.lineWidth,
        lineCap: this.lineCap,
        lineJoin: this.lineJoin,
        miterLimit: this.miterLimit,
        globalAlpha: this.globalAlpha,
        lineDash: [...lineDash],
      };
    },
    setTransform(...args: unknown[]) {
      calls.push({ op: "setTransform", args, state: this.snapshot() });
    },
    save() {
      calls.push({ op: "save", args: [], state: this.snapshot() });
    },
    restore() {
      calls.push({ op: "restore", args: [], state: this.snapshot() });
    },
    fillRect(...args: unknown[]) {
      calls.push({ op: "fillRect", args, state: this.snapshot() });
    },
    translate(...args: unknown[]) {
      calls.push({ op: "translate", args, state: this.snapshot() });
    },
    rotate(...args: unknown[]) {
      calls.push({ op: "rotate", args, state: this.snapshot() });
    },
    drawImage(...args: unknown[]) {
      calls.push({ op: "drawImage", args, state: this.snapshot() });
    },
    beginPath() {
      calls.push({ op: "beginPath", args: [], state: this.snapshot() });
    },
    closePath() {
      calls.push({ op: "closePath", args: [], state: this.snapshot() });
    },
    moveTo(...args: unknown[]) {
      calls.push({ op: "moveTo", args, state: this.snapshot() });
    },
    lineTo(...args: unknown[]) {
      calls.push({ op: "lineTo", args, state: this.snapshot() });
    },
    quadraticCurveTo(...args: unknown[]) {
      calls.push({ op: "quadraticCurveTo", args, state: this.snapshot() });
    },
    bezierCurveTo(...args: unknown[]) {
      calls.push({ op: "bezierCurveTo", args, state: this.snapshot() });
    },
    arc(...args: unknown[]) {
      calls.push({ op: "arc", args, state: this.snapshot() });
    },
    setLineDash(segments: number[]) {
      lineDash = [...segments];
      calls.push({ op: "setLineDash", args: [segments], state: this.snapshot() });
    },
    fill(path?: Path2D) {
      calls.push({ op: "fill", args: path ? [path] : [], state: this.snapshot() });
    },
    stroke(path?: Path2D) {
      calls.push({ op: "stroke", args: path ? [path] : [], state: this.snapshot() });
    },
  };

  return { ctx2d: ctx2d as unknown as CanvasRenderingContext2D, calls };
}

function createMockCanvas(width = 800, height = 600) {
  const { ctx2d, calls } = createMockCanvas2DContext();
  const listeners = new Map<string, Set<EventListener>>();

  const canvas = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    getContext: (type: string) => (type === "2d" ? ctx2d : null),
    addEventListener: (type: string, listener: EventListener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent: (event: { type: string }) => {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event as Event);
      }
      return true;
    },
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => true,
  };

  return { canvas: canvas as unknown as HTMLCanvasElement, calls, listeners };
}

describe("Canvas2DRenderer", () => {
  test("draws a visible image layer at its place and opacity, under a knot layer above it", async () => {
    const picture = {} as CanvasImageSource;
    const raster = { width: 2, height: 1, darkness: new Float32Array(2).fill(1), alpha: new Float32Array(2).fill(1) };
    const ctx = { ...createEditorContext(createInitialProject()), assets: createImageAssetStore(async () => ({ picture, raster })) };
    const assetId = await ctx.assets.getState().add({ name: "black.png", dataUrl: "data:image/png;base64,AAAA" });
    const { canvas, calls } = createMockCanvas(800, 600);
    const renderer = new Canvas2DRenderer(canvas, ctx);
    const imageCalls = () => {
      calls.length = 0;
      renderer.renderNow();
      return calls.filter((c) => c.op === "drawImage");
    };
    expect(imageCalls()).toHaveLength(0);

    const doc = ctx.doc.getState();
    const layer = createImageLayer({ assetId, x: 30, y: 40, width: 500, height: 250, opacity: 0.35 }, doc.document);
    doc.setDocument(addLayerBelow(doc.document, layer, "knot-1"));
    const [drawn, ...others] = imageCalls();
    expect(others).toHaveLength(0);
    expect(drawn!.args).toEqual([picture, -250, -125, 500, 250]);
    expect(drawn!.state.globalAlpha).toBe(0.35);
    expect(calls.find((c) => c.op === "translate")!.args).toEqual([30, 40]);
    expect(calls.indexOf(drawn!)).toBeLessThan(calls.findIndex((c) => c.op === "stroke"));

    ctx.doc.getState().setDocument(withLayerProps(ctx.doc.getState().document, layer.id, { visible: false }));
    expect(imageCalls()).toHaveLength(0);
    renderer.dispose();
  });

  test("a hidden knot layer hides its mesh and other helper geometry too", () => {
    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setShowGrid(false);
    const { canvas, calls } = createMockCanvas(800, 600);
    const renderer = new Canvas2DRenderer(canvas, ctx);
    const drawn = () => {
      calls.length = 0;
      renderer.renderNow();
      return calls.filter((c) => c.op === "stroke" || c.op === "fill");
    };
    expect(drawn().length).toBeGreaterThan(0);

    const setVisible = (visible: boolean) =>
      ctx.doc.getState().setDocument(withLayerProps(ctx.doc.getState().document, "knot-1", { visible }));
    setVisible(false);
    expect(drawn()).toHaveLength(0);
    setVisible(true);
    expect(drawn().length).toBeGreaterThan(0);
    renderer.dispose();
  });

  test("renders background, camera transform, two-pass knot ribbons, and coalesces rAF repaints", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    const origDpr = globalThis.devicePixelRatio;
    globalThis.devicePixelRatio = 2;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    try {
      const ctx = createEditorContext(createInitialProject());
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.transient.getState().setCamera({ x: 400, y: 300, zoom: 1.5 });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      // Coalesce multiple store updates into a single scheduled rAF
      ctx.transient.getState().setCamera({ x: 420, y: 310, zoom: 1.5 });
      ctx.transient.getState().setPointer({ x: 10, y: 20 }, { x: 0, y: 0 });
      expect(rafQueue.length).toBe(1);

      calls.length = 0;
      renderer.renderNow();

      expect(canvas.width).toBe(1600);
      expect(canvas.height).toBe(1200);

      // 1. Background fill under identity transform
      expect(calls[0]!.op).toBe("setTransform");
      expect(calls[0]!.args).toEqual([1, 0, 0, 1, 0, 0]);
      expect(calls[1]!.op).toBe("fillRect");
      expect(calls[1]!.args).toEqual([0, 0, 1600, 1200]);

      // 2. Camera transform: (dpr * zoom, 0, 0, dpr * zoom, dpr * x, dpr * y)
      expect(calls[2]!.op).toBe("setTransform");
      expect(calls[2]!.args).toEqual([3, 0, 0, 3, 840, 620]);

      // 3. Two-pass knot ribbons with Path2D
      const derived = ctx.doc.getState().getDerived();
      const strokeCalls = calls.filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);
      const expectedStrokes =
        derived.geometry.strands.length + 2 * derived.geometry.bridges.length;
      expect(strokeCalls.length).toBe(expectedStrokes);

      // Pass 1: strands (round cap)
      const strandStroke = strokeCalls[0]!;
      expect(strandStroke.state.lineCap).toBe("round");
      expect(strandStroke.state.lineJoin).toBe("round");
      expect(strandStroke.state.lineWidth).toBe(derived.geometry.params.ribbonWidth);

      // Pass 2a: bridge halos (butt cap, width + 2 * gap, background color)
      const haloIndex = derived.geometry.strands.length;
      const haloStroke = strokeCalls[haloIndex]!;
      expect(haloStroke.state.lineCap).toBe("butt");
      expect(haloStroke.state.lineWidth).toBe(
        derived.geometry.params.ribbonWidth + 2 * derived.geometry.params.crossingGap,
      );
      expect(haloStroke.state.strokeStyle).toBe("#f8fafc");

      // Pass 2b: bridge over-strokes (butt cap, ribbonWidth)
      const overIndex = haloIndex + derived.geometry.bridges.length;
      const overStroke = strokeCalls[overIndex]!;
      expect(overStroke.state.lineCap).toBe("butt");
      expect(overStroke.state.lineWidth).toBe(derived.geometry.params.ribbonWidth);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
      globalThis.devicePixelRatio = origDpr;
    }
  });

  test("highlights pinned/hovered strand only in select mode and applies colorByStrand palette", () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    try {
      // 2x2 grid has gcd(2, 2) = 2 strands
      const mesh = new HalfEdgeMesh();
      const v00 = mesh.addVertex({ x: 0, y: 0 });
      const v10 = mesh.addVertex({ x: 100, y: 0 });
      const v20 = mesh.addVertex({ x: 200, y: 0 });
      const v01 = mesh.addVertex({ x: 0, y: 100 });
      const v11 = mesh.addVertex({ x: 100, y: 100 });
      const v21 = mesh.addVertex({ x: 200, y: 100 });
      const v02 = mesh.addVertex({ x: 0, y: 200 });
      const v12 = mesh.addVertex({ x: 100, y: 200 });
      const v22 = mesh.addVertex({ x: 200, y: 200 });
      mesh.addFace([v00.id, v10.id, v11.id, v01.id]);
      mesh.addFace([v10.id, v20.id, v21.id, v11.id]);
      mesh.addFace([v01.id, v11.id, v12.id, v02.id]);
      mesh.addFace([v11.id, v21.id, v22.id, v12.id]);

      const ctx = createEditorContext(meshToProjectData(mesh));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
      const derived = ctx.doc.getState().getDerived();
      expect(derived.geometry.strands.length).toBe(2);

      const s0 = derived.geometry.strands[0]!.strandId;
      const s1 = derived.geometry.strands[1]!.strandId;
      ctx.ui.getState().setPinnedStrandId(s0);

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      calls.length = 0;
      renderer.renderNow();

      const strandStrokes = calls
        .filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D)
        .slice(0, 2);
      expect(strandStrokes[0]!.state.strokeStyle).toBe(STRAND_PALETTES.studio.light[0]!);
      expect(strandStrokes[0]!.state.globalAlpha).toBe(1);
      expect(strandStrokes[1]!.state.strokeStyle).toBe(STRAND_PALETTES.studio.light[1]!);
      expect(strandStrokes[1]!.state.globalAlpha).toBe(0.22);

      // Highlighting disabled outside select tool
      ctx.ui.getState().setActiveTool("draw");
      calls.length = 0;
      renderer.renderNow();
      const drawToolStrandStrokes = calls
        .filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D)
        .slice(0, 2);
      expect(drawToolStrandStrokes[0]!.state.globalAlpha).toBe(1);
      expect(drawToolStrandStrokes[1]!.state.globalAlpha).toBe(1);

      expect(s0).not.toBe(s1);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
    }
  });

  test("draws contrasting centerline highlight stroke on hovered/pinned strand only in select mode", () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    try {
      // Initial 3x4 matrix has 1 continuous strand
      const ctx = createEditorContext(createInitialProject());
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      const derived = ctx.doc.getState().getDerived();
      expect(derived.geometry.strands).toHaveLength(1);
      const strandId = derived.geometry.strands[0]!.strandId;
      const expectedCenterlineWidth = Math.max(
        1.5,
        Math.min(3, derived.geometry.params.ribbonWidth * 0.22),
      );
      const baseStrokeCount =
        derived.geometry.strands.length + 2 * derived.geometry.bridges.length;

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      // Baseline (no hover, no pin): no centerline stroke
      calls.length = 0;
      renderer.renderNow();
      const baselinePathStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args[0] instanceof FakePath2D,
      );
      expect(baselinePathStrokes).toHaveLength(baseStrokeCount);

      // Hovered in select mode: draws centerline stroke along strand Path2D (and its over-bridges)
      ctx.transient.getState().setHover({ hoveredStrandId: strandId });
      calls.length = 0;
      renderer.renderNow();
      const hoveredPathStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args[0] instanceof FakePath2D,
      );
      const hoveredCenterlines = hoveredPathStrokes.filter(
        (c) => c.state.lineWidth === expectedCenterlineWidth,
      );
      expect(hoveredCenterlines.length).toBe(1 + derived.geometry.bridges.length);
      expect(hoveredCenterlines[0]!.state.globalAlpha).toBe(1);
      expect(hoveredCenterlines[0]!.state.strokeStyle).not.toBe("#1e293b");

      // Pinned in select mode: still draws centerline stroke even without hover
      ctx.transient.getState().clearHover();
      ctx.ui.getState().setPinnedStrandId(strandId);
      calls.length = 0;
      renderer.renderNow();
      const pinnedPathStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args[0] instanceof FakePath2D,
      );
      const pinnedCenterlines = pinnedPathStrokes.filter(
        (c) => c.state.lineWidth === expectedCenterlineWidth,
      );
      expect(pinnedCenterlines.length).toBe(1 + derived.geometry.bridges.length);

      // Outside select mode (draw, breakline, deleteFace): centerline is NOT drawn
      for (const tool of ["draw", "breakline", "deleteFace"] as const) {
        ctx.ui.getState().setActiveTool(tool);
        calls.length = 0;
        renderer.renderNow();
        const toolPathStrokes = calls.filter(
          (c) => c.op === "stroke" && c.args[0] instanceof FakePath2D,
        );
        expect(toolPathStrokes).toHaveLength(baseStrokeCount);
        expect(
          toolPathStrokes.some((c) => c.state.lineWidth === expectedCenterlineWidth),
        ).toBe(false);
      }

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
    }
  });

  test("renders grid, mesh overlay edge/vertex styles, and all tool overlays, and cleans up on dispose", () => {
    const cancelledIds: number[] = [];
    let disconnected = false;
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    const origRO = globalThis.ResizeObserver;

    globalThis.requestAnimationFrame = (() => 42) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      cancelledIds.push(id);
    }) as typeof cancelAnimationFrame;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {
        disconnected = true;
      }
      unobserve() {}
    } as unknown as typeof ResizeObserver;

    try {
      const ctx = createEditorContext(createInitialProject());
      const derived = ctx.doc.getState().getDerived();

      // Mark one interior edge wall, one straight, keep others cross
      const interiorEdges = derived.mesh
        .getEdges()
        .filter((e) => !derived.mesh.isBoundaryEdge(e.id));
      const wallEdge = interiorEdges[0]!;
      const straightEdge = interiorEdges[1]!;
      const [wv0, wv1] = derived.mesh.getEdgeEndpoints(wallEdge.id);
      const [sv0, sv1] = derived.mesh.getEdgeEndpoints(straightEdge.id);
      ctx.doc.getState().setProject({
        ...ctx.doc.getState().project,
        edgeStates: [
          { vertices: [wv0.id, wv1.id], state: "wall" },
          { vertices: [sv0.id, sv1.id], state: "straight" },
        ],
      });

      const updatedDerived = ctx.doc.getState().getDerived();
      const firstFace = updatedDerived.mesh.getFaces()[0]!;
      const firstVertex = updatedDerived.mesh.getVertices()[0]!;

      // Test zoomed-out grid adaptive stepping (25 * 0.1 = 2.5px < 6px -> doubles to 50 -> 100)
      ctx.ui.getState().setShowGrid(true);
      ctx.ui.getState().setGridSpacing(25);
      ctx.ui.getState().setLayerMeshShown("knot-1", true);
      ctx.ui.getState().setActiveTool("draw");
      ctx.transient.getState().setCamera({ x: 400, y: 300, zoom: 0.1 });
      ctx.transient.getState().setHover({
        hoveredEdgeId: wallEdge.id,
        hoveredFaceId: firstFace.id,
        hoveredVertexId: firstVertex.id,
      });
      ctx.transient.getState().setVertexDrag({
        vertexId: firstVertex.id,
        originalPos: { x: firstVertex.x, y: firstVertex.y },
        lastValidPos: { x: firstVertex.x, y: firstVertex.y },
        invalidGhostPos: { x: 999, y: 999 },
        mergeTargetId: null,
      });
      ctx.transient.getState().setDrawDraft({
        points: [
          { position: { x: 0, y: 0 }, snappedVertexId: null },
          { position: { x: 100, y: 0 }, snappedVertexId: null },
        ],
        cursorPos: { x: 50, y: 50 },
        snapTargetVertexId: firstVertex.id,
        snappedToGrid: true,
        previewValid: false,
        previewError: "Invalid",
      });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      calls.length = 0;
      renderer.renderNow();

      // Verify deleteFace translucent red fill and invalid draw preview red fill
      const fills = calls.filter((c) => c.op === "fill").map((c) => c.state.fillStyle);
      expect(fills).toContain("rgba(239, 68, 68, 0.28)");
      expect(fills).toContain("rgba(239, 68, 68, 0.16)");

      // Verify ghost vertex dashed lines to (999, 999)
      const ghostMoves = calls.filter(
        (c) => c.op === "lineTo" && c.args[0] === 999 && c.args[1] === 999,
      );
      expect(ghostMoves.length).toBeGreaterThan(0);

      // Verify wall edge bold stroke and straight edge dotted stroke
      const nonPathStrokes = calls.filter((c) => c.op === "stroke" && c.args.length === 0);
      expect(nonPathStrokes.some((s) => s.state.strokeStyle === "#d97706")).toBe(true);
      expect(nonPathStrokes.some((s) => s.state.strokeStyle === "#0284c7")).toBe(true);

      // Trigger another store change to queue rAF id 42, then dispose
      ctx.transient.getState().setCamera({ x: 400, y: 300, zoom: 1 });
      renderer.dispose();
      expect(disconnected).toBe(true);
      expect(cancelledIds).toContain(42);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
      globalThis.ResizeObserver = origRO;
    }
  });

  test("draws styled ribbon layers, corner cues, symmetry axes and gizmo, and Coons staging", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const ctx = createEditorContext(createInitialProject());
      const doc = ctx.doc.getState();
      doc.setRibbonStroke({ ribbonStyle: "outlined", outlineWidth: 2 });
      const derived = doc.getDerived();
      const boundary = derived.mesh.getEdges().find((e) => derived.mesh.isBoundaryEdge(e.id))!;
      const [b0, b1] = derived.mesh.getEdgeEndpoints(boundary.id);
      doc.setProject({
        ...ctx.doc.getState().project,
        cornerOverrides: [{ vertices: [b0.id, b1.id], cornerStyle: "pinched" }],
      });
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.ui.getState().setActiveTool("select");
      ctx.ui.getState().setSymmetry({ mode: "d2" });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const pathStrokes = () => calls.filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);
      const plainStrokes = () => calls.filter((c) => c.op === "stroke" && c.args.length === 0);

      calls.length = 0;
      renderer.renderNow();
      const { strands, bridges, params } = ctx.doc.getState().getDerived().geometry;
      // Outline + fill per strand and per bridge, plus one halo per bridge.
      expect(pathStrokes().length).toBe(2 * strands.length + 3 * bridges.length);
      expect(pathStrokes()[1]!.state.lineWidth).toBe(params.ribbonWidth - 4);
      // Mesh overlay off: no corner cue; d2 axes (dashed) and the gizmo are drawn.
      expect(plainStrokes().some((s) => s.state.strokeStyle === "#c026d3")).toBe(false);
      expect(plainStrokes().filter((s) => s.state.strokeStyle === "rgba(124, 58, 237, 0.45)").length).toBe(2);
      expect(plainStrokes().some((s) => s.state.strokeStyle === "#7c3aed")).toBe(true);

      ctx.ui.getState().setActiveTool("breakline");
      ctx.ui.getState().setActiveTool("shape");
      ctx.ui.getState().setShapeMode("edge");
      calls.length = 0;
      renderer.renderNow();
      expect(plainStrokes().some((s) => s.state.strokeStyle === "#c026d3")).toBe(true);
      expect(plainStrokes().some((s) => s.state.strokeStyle === "#7c3aed")).toBe(false);

      ctx.transient.getState().setCoonsDraft(createCoonsDraft("rectangle", 2, 2));
      calls.length = 0;
      renderer.renderNow();
      // Symmetry is suspended while staging; the document is dimmed and the preview knot drawn on top.
      expect(plainStrokes().some((s) => s.state.strokeStyle === "rgba(124, 58, 237, 0.45)")).toBe(false);
      const dim = calls.find((c) => c.op === "fillRect" && c.state.globalAlpha < 1);
      expect(dim).toBeDefined();
      const dimIndex = calls.indexOf(dim!);
      expect(calls.slice(dimIndex).some((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D)).toBe(true);
      // 4 corners + 8 handles
      expect(calls.slice(dimIndex).filter((c) => c.op === "arc").length).toBe(12);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("strokes ribbons with the project's corner join, clamping miters", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const ctx = createEditorContext(createInitialProject());
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const pathStrokes = () => calls.filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);

      ctx.doc.getState().setRibbonStroke({ cornerJoin: "miter" });
      calls.length = 0;
      renderer.renderNow();
      expect(pathStrokes().length).toBeGreaterThan(0);
      for (const s of pathStrokes()) {
        expect(s.state.lineJoin).toBe("miter");
        expect(s.state.miterLimit).toBe(3.864);
      }

      ctx.doc.getState().setRibbonStroke({ cornerJoin: "round" });
      calls.length = 0;
      renderer.renderNow();
      expect(pathStrokes().every((s) => s.state.lineJoin === "round")).toBe(true);

      // The canvas has no such join, so corners are filled outlines.
      ctx.doc.getState().setRibbonParams({ cornerStyle: "sharp" });
      ctx.doc.getState().setRibbonStroke({ cornerJoin: "arcs" });
      calls.length = 0;
      renderer.renderNow();
      expect(calls.some((c) => c.op === "fill" && c.args[0] instanceof FakePath2D)).toBe(true);
      expect(pathStrokes().every((s) => s.state.lineJoin === "miter")).toBe(true);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("draws distinct arc and bevel glyphs, vertex override cues, and the Vertex Corner hover", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const ctx = createEditorContext(createInitialProject());
      const mesh = ctx.doc.getState().getDerived().mesh;
      const corner = mesh.getVertices().find((v) => v.x === -200 && v.y === -150)!;
      const otherCorner = mesh.getVertices().find((v) => v.x === 200 && v.y === 150)!;
      const interior = mesh.getVertices().find((v) => !mesh.hasWallCornerAtVertex(v.id))!;
      const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
      const [b0, b1] = mesh.getEdgeEndpoints(boundary.id);
      ctx.doc.getState().setProject({
        ...ctx.doc.getState().project,
        cornerOverrides: [{ vertices: [b0.id, b1.id], cornerStyle: "arc" }],
        vertexCornerOverrides: [{ vertexId: corner.id, cornerStyle: "bevel" }],
      });
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.ui.getState().setActiveTool("shape");
      ctx.ui.getState().setShapeMode("vertex");

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const magenta = "#c026d3";
      const glyphFills = () => calls.filter((c) => c.op === "fill" && c.state.fillStyle === magenta);
      /** Ops of each path traced since the previous beginPath, ending at a magenta fill. */
      const glyphPaths = () =>
        glyphFills().map((fill) => {
          const end = calls.indexOf(fill);
          let start = end;
          while (calls[start]!.op !== "beginPath") start--;
          return calls.slice(start + 1, end);
        });

      calls.length = 0;
      renderer.renderNow();
      const paths = glyphPaths();
      expect(paths).toHaveLength(2);
      const edgeMid = { x: (b0.x + b1.x) / 2, y: (b0.y + b1.y) / 2 };
      // Arc: a half disc (partial arc, closed) centered on the edge midpoint.
      const arcGlyph = paths.find((p) => p.some((c) => c.op === "arc"))!;
      const arcCall = arcGlyph.find((c) => c.op === "arc")!;
      expect(arcCall.args.slice(0, 2)).toEqual([edgeMid.x, edgeMid.y]);
      expect(Math.abs((arcCall.args[4] as number) - (arcCall.args[3] as number))).toBeCloseTo(Math.PI);
      expect(arcGlyph.some((c) => c.op === "closePath")).toBe(true);
      // Bevel: a chamfered square (octagon) around the overridden vertex.
      const bevelGlyph = paths.find((p) => p !== arcGlyph)!;
      const corners = bevelGlyph.filter((c) => c.op === "moveTo" || c.op === "lineTo");
      expect(corners).toHaveLength(8);
      const cx = corners.reduce((sum, c) => sum + (c.args[0] as number), 0) / 8;
      const cy = corners.reduce((sum, c) => sum + (c.args[1] as number), 0) / 8;
      expect(cx).toBeCloseTo(corner.x);
      expect(cy).toBeCloseTo(corner.y);

      const hoverRings = () =>
        calls.filter((c) => c.op === "arc" && c.state.strokeStyle === magenta && c.args[0] === otherCorner.x);
      ctx.transient.getState().setHover({ hoveredVertexId: otherCorner.id });
      calls.length = 0;
      renderer.renderNow();
      expect(hoverRings().length).toBeGreaterThan(0);

      ctx.transient.getState().setHover({ hoveredVertexId: interior.id });
      calls.length = 0;
      renderer.renderNow();
      expect(calls.some((c) => c.op === "arc" && c.args[0] === interior.x && c.args[1] === interior.y)).toBe(false);

      ctx.ui.getState().setActiveTool("select");
      ctx.transient.getState().setHover({ hoveredVertexId: otherCorner.id });
      calls.length = 0;
      renderer.renderNow();
      expect(hoverRings()).toHaveLength(0);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("lazily renders fabrication outlines wireframe only when showFabricationOutlines is enabled", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const ctx = createEditorContext(createInitialProject());
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);

      let fabCalls = 0;
      const origGetFab = ctx.doc.getState().getFabricationOutlines;
      ctx.doc.setState({
        getFabricationOutlines: (opts) => {
          fabCalls += 1;
          return origGetFab(opts);
        },
      });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      // Default (false): zero fabrication work
      calls.length = 0;
      renderer.renderNow();
      expect(fabCalls).toBe(0);
      expect(calls.some((c) => c.op === "stroke" && c.state.strokeStyle === "#059669")).toBe(false);

      // Enable showFabricationOutlines: computes and strokes wireframe in light theme
      ctx.ui.getState().setShowFabricationOutlines(true);
      calls.length = 0;
      renderer.renderNow();
      expect(fabCalls).toBe(1);
      const lightWireframeStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args.length === 0 && c.state.strokeStyle === "#059669",
      );
      expect(lightWireframeStrokes.length).toBe(1);
      expect(calls.some((c) => c.op === "closePath")).toBe(true);

      // Dark theme uses dark fabrication wireframe color
      ctx.ui.getState().setThemePreference("dark");
      calls.length = 0;
      renderer.renderNow();
      const darkWireframeStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args.length === 0 && c.state.strokeStyle === "#10b981",
      );
      expect(darkWireframeStrokes.length).toBe(1);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("draws right-chirality crossings dashed with flippedCrossEdge style in mesh overlay", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const base = createInitialProject();
      const crossPair = base.edgeStates.find((e) => e.state === "cross")!.vertices;
      const ctx = createEditorContext(withProjectEdgeChirality(base, crossPair, "right"));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", true);
      ctx.transient.getState().setCamera({ x: 0, y: 0, zoom: 2 });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      calls.length = 0;
      renderer.renderNow();

      const flippedStrokes = calls.filter(
        (c) =>
          c.op === "stroke" &&
          c.args.length === 0 &&
          c.state.lineDash.length === 2 &&
          c.state.lineDash[0] === 2.5 &&
          c.state.lineDash[1] === 2 &&
          c.state.lineWidth === 0.875 &&
          c.state.strokeStyle === "#db2777",
      );
      expect(flippedStrokes).toHaveLength(1);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("mesh overlay underlines seams with a wide band, whether their door is closed or open", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const base = createInitialProject();
      const [closed, open, plainWall] = base.edgeStates.map((e) => e.vertices);
      let project = withProjectEdgeState(base, closed!, "wall");
      project = withProjectEdgeState(project, plainWall!, "wall");
      project = withProjectEdgeState(project, open!, "cross");
      const ctx = createEditorContext(withProjectSeams(project, [closed!, open!]));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", true);
      ctx.transient.getState().setCamera({ x: 0, y: 0, zoom: 2 });

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const strokesOf = (style: string) => {
        calls.length = 0;
        renderer.renderNow();
        return calls.filter((c) => c.op === "stroke" && c.state.strokeStyle === style);
      };

      const bands = strokesOf("#84cc16");
      expect(bands).toHaveLength(2);
      expect(bands.every((c) => c.state.lineWidth === 3.5 && c.state.lineDash.length === 0)).toBe(true);
      // The walls themselves are still drawn, on top of the band for the closed seam.
      expect(strokesOf("#d97706")).toHaveLength(2);

      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      expect(strokesOf("#84cc16")).toHaveLength(0);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("draws Tait graph overlay (solid left, dashed right, parallel quadratic curves, self-loop) only when showTaitGraph is enabled", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      // 2x2 grid with 2 opposite straight edges -> 2 Tait vertices, 2 parallel cross edges (1 left, 1 right)
      const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
      const faces = mesh.getFaces();
      const findShared = (fA: string, fB: string) =>
        mesh.getEdges().find((e) => {
          const he = mesh.requireHalfEdge(e.halfEdge);
          const tw = mesh.requireHalfEdge(he.twin);
          return (he.face === fA && tw.face === fB) || (he.face === fB && tw.face === fA);
        })!;
      const eTop = findShared(faces[0]!.id, faces[1]!.id);
      const eBot = findShared(faces[2]!.id, faces[3]!.id);
      const eLeft = findShared(faces[0]!.id, faces[2]!.id);
      mesh.setEdgeState(eTop.id, "straight");
      mesh.setEdgeState(eBot.id, "straight");
      mesh.setEdgeChirality(eLeft.id, "right");

      const ctx = createEditorContext(meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      // Default (false): no Tait graph draw calls
      calls.length = 0;
      renderer.renderNow();
      expect(calls.some((c) => c.op === "quadraticCurveTo" || c.op === "bezierCurveTo")).toBe(false);

      // Enabled: draws parallel quadratic edges (solid left, dashed right) and 2 vertex circles
      ctx.ui.getState().setShowTaitGraph(true);
      calls.length = 0;
      renderer.renderNow();

      const quads = calls.filter((c) => c.op === "quadraticCurveTo");
      expect(quads).toHaveLength(2);
      // Parallel edges separate cleanly through their distinct crossing midpoints
      expect(quads[0]!.args.slice(0, 2)).not.toEqual(quads[1]!.args.slice(0, 2));

      const leftStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args.length === 0 && c.state.strokeStyle === "#059669" && c.state.lineDash.length === 0,
      );
      const rightStrokes = calls.filter(
        (c) => c.op === "stroke" && c.args.length === 0 && c.state.strokeStyle === "#e11d48" && c.state.lineDash.length > 0,
      );
      expect(leftStrokes).toHaveLength(1);
      expect(rightStrokes).toHaveLength(1);

      const vertexFills = calls.filter((c) => c.op === "fill" && c.state.fillStyle === "#059669");
      expect(vertexFills).toHaveLength(2);

      // Self-loop case (3 straight edges, 1 cross edge) -> smooth bezier loop
      const eRight = findShared(faces[1]!.id, faces[3]!.id);
      const [er0, er1] = mesh.getEdgeEndpoints(eRight.id);
      ctx.doc.getState().setProject({
        ...ctx.doc.getState().project,
        edgeStates: ctx.doc.getState().project.edgeStates.map((es) =>
          (es.vertices[0] === er0.id && es.vertices[1] === er1.id) ||
          (es.vertices[0] === er1.id && es.vertices[1] === er0.id)
            ? { vertices: es.vertices, state: "straight" as const }
            : es,
        ),
      });
      calls.length = 0;
      renderer.renderNow();
      expect(calls.filter((c) => c.op === "bezierCurveTo")).toHaveLength(1);

      // Suspended during Coons staging
      ctx.transient.getState().setCoonsDraft(createCoonsDraft("rectangle", 2, 2));
      calls.length = 0;
      renderer.renderNow();
      expect(calls.some((c) => c.op === "bezierCurveTo" || c.op === "quadraticCurveTo")).toBe(false);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("rings the Fit Width pinch until the knot changes, and not while staging a Coons Patch", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const ctx = createEditorContext(createInitialProject());
      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const point = { x: 12.5, y: -7.25 };
      const ringDrawn = (): boolean => {
        calls.length = 0;
        renderer.renderNow();
        return calls.some((c) => c.op === "arc" && c.args[0] === point.x && c.args[1] === point.y);
      };
      expect(ringDrawn()).toBe(false);

      ctx.transient.getState().setWidthPinch({
        pinch: { kind: "strands", point, between: [{ x: 5, y: -7.25 }, { x: 20, y: -7.25 }] },
        geometryVersion: ctx.doc.getState().getDerived().geometryVersion,
      });
      expect(ringDrawn()).toBe(true);

      ctx.transient.getState().setCoonsDraft(createCoonsDraft("rectangle", 2, 2));
      expect(ringDrawn()).toBe(false);
      ctx.transient.getState().setCoonsDraft(null);

      ctx.doc.getState().setRibbonParams({ ribbonWidth: 12 });
      expect(ringDrawn()).toBe(false);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("rings a link overlap, and draws a line from the edge picked first in Link mode", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const { ctx } = makeGridContext({ x: 0, y: 0 }, 1, 2);
      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const render = () => {
        calls.length = 0;
        renderer.renderNow();
        return [...calls];
      };
      const doc = ctx.doc.getState();
      const { mesh } = doc.getDerived();
      const endsOf = (a: { x: number; y: number }, b: { x: number; y: number }): VertexPair => {
        const [v0, v1] = mesh.getEdgeEndpoints(edgeAt(mesh, a, b));
        return [v0.id, v1.id];
      };
      const left = endsOf({ x: 0, y: 0 }, { x: 0, y: 100 });
      const right = endsOf({ x: 200, y: 0 }, { x: 200, y: 100 });

      ctx.transient.getState().setPointer({ x: 333, y: 44 }, { x: 333, y: 44 });
      const lineToPointer = () => render().some((c) => c.op === "lineTo" && c.args[0] === 333 && c.args[1] === 44);
      expect(lineToPointer()).toBe(false);
      ctx.transient.getState().setLinkStart(left);
      expect(lineToPointer()).toBe(true);

      // The outer edges face away from each other, so a link between them runs back over both squares.
      doc.setProject(withProjectLink(doc.project, left, right));
      const { point } = ctx.doc.getState().getDerived().linkOverlaps[0]!;
      expect(render().some((c) => c.op === "arc" && c.args[0] === point.x && c.args[1] === point.y)).toBe(true);
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("draws redundant crossing markers (R1 vs R2) only when showRedundantCrossings is enabled", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      // R1 self-loop mesh
      const r1Mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
      const r1Int = r1Mesh.getEdges().filter((e) => !r1Mesh.isBoundaryEdge(e.id));
      r1Mesh.setEdgeState(r1Int[0]!.id, "straight");
      r1Mesh.setEdgeState(r1Int[1]!.id, "straight");
      r1Mesh.setEdgeState(r1Int[2]!.id, "straight");

      const ctx = createEditorContext(meshToProjectData(r1Mesh, DEFAULT_RIBBON_PARAMS));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);

      // Default (false): zero redundant markers
      calls.length = 0;
      renderer.renderNow();
      expect(
        calls.some((c) => c.op === "stroke" && (c.state.strokeStyle === "#d97706" || c.state.strokeStyle === "#dc2626")),
      ).toBe(false);

      // Enabled on R1: draws R1 amber highlight + ring at midpoint
      ctx.ui.getState().setShowRedundantCrossings(true);
      calls.length = 0;
      renderer.renderNow();
      const r1Mid = r1Mesh.getEdgeMidpoint(r1Int[3]!.id);
      expect(calls.filter((c) => c.op === "stroke" && c.state.strokeStyle === "#d97706").length).toBeGreaterThanOrEqual(2);
      expect(calls.some((c) => c.op === "arc" && c.args[0] === r1Mid.x && c.args[1] === r1Mid.y)).toBe(true);

      // R2 case: 2x2 trefoil with one flipped crossing
      const r2Mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100 });
      const r2Int = r2Mesh.getEdges().filter((e) => !r2Mesh.isBoundaryEdge(e.id));
      r2Mesh.setEdgeState(r2Int[0]!.id, "straight");
      r2Mesh.setEdgeChirality(r2Int[1]!.id, "right");
      ctx.doc.getState().setProject(meshToProjectData(r2Mesh, DEFAULT_RIBBON_PARAMS));
      calls.length = 0;
      renderer.renderNow();
      expect(calls.filter((c) => c.op === "stroke" && c.state.strokeStyle === "#dc2626").length).toBeGreaterThanOrEqual(2);

      // Suspended during Coons staging
      ctx.transient.getState().setCoonsDraft(createCoonsDraft("rectangle", 2, 2));
      calls.length = 0;
      renderer.renderNow();
      expect(
        calls.some((c) => c.op === "stroke" && (c.state.strokeStyle === "#d97706" || c.state.strokeStyle === "#dc2626")),
      ).toBe(false);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("canvas strokes the same interlaced paths, colors and widths as the visual SVG export", () => {
    const mesh = generatePrimeKnotMesh({ knot: "5_2", size: 300 });
    const ctx = createEditorContext(meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 12 }));
    ctx.ui.getState().setShowGrid(false);
    ctx.ui.getState().setLayerMeshShown("knot-1", false);
    ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
    ctx.doc.getState().setRibbonStroke({ ribbonStyle: "interlaced" });

    const { canvas, calls } = createMockCanvas(800, 600);
    const renderer = new Canvas2DRenderer(canvas, ctx);
    const doc = ctx.doc.getState();
    const crossPair = doc.project.edgeStates.find((e) => e.state === "cross")!.vertices;
    const edits = [
      () => {},
      () => doc.setRibbonStroke({ doubleGapRatio: 0.55 }),
      () => doc.setRibbonStroke({ cornerJoin: "miter" }),
      () => doc.setRibbonParams({ crossingGap: 1, cornerStyle: "sharp" }),
      () => doc.setProject(withProjectEdgeChirality(ctx.doc.getState().project, crossPair, "right")),
    ];
    for (const edit of edits) {
      edit();
      calls.length = 0;
      renderer.renderNow();
      const painted = calls
        .filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D)
        .map((c) => ({
          color: c.state.strokeStyle,
          width: c.state.lineWidth,
          points: (c.args[0] as unknown as FakePath2D).commands.flatMap((cmd) => cmd.args),
        }));
      const exported = [...exportProjectSvg(ctx).matchAll(/ d="([^"]+)".* stroke="([^"]+)" stroke-width="([^"]+)"/g)];
      expect(painted).toHaveLength(exported.length);
      painted.forEach((stroke, i) => {
        const [, d, color, width] = exported[i]!;
        expect(stroke.color).toBe(color!);
        expect(stroke.width).toBeCloseTo(Number(width), 3);
        const points = d!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
        expect(points).toHaveLength(stroke.points.length);
        expect(Math.max(...points.map((v, k) => Math.abs(v - stroke.points[k]!)))).toBeLessThan(1e-3);
      });
    }
    renderer.dispose();
  });

  test("fills strands that change width and strokes the rest", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const { mesh } = bodyOverLegKnot();
      const ctx = createEditorContext(meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 14, crossingGap: 3 }));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const painted = (op: string) => calls.filter((c) => c.op === op && c.args[0] instanceof FakePath2D);

      for (const [ribbonStyle, strandLayers, bridgeLayers] of [
        ["solid", 1, 1],
        ["outlined", 2, 2],
        ["double", 2, 2],
        ["interlaced", 2, 4],
      ] as const) {
        ctx.doc.getState().setRibbonStroke({ ribbonStyle });
        const { geometry } = ctx.doc.getState().getDerived();
        const tapered = geometry.strands.filter((s) => s.segments.some((seg) => seg.taper));
        expect(tapered).toHaveLength(2);
        calls.length = 0;
        renderer.renderNow();
        expect(painted("fill").length).toBeGreaterThan(2 * strandLayers);
        const halos = ribbonStyle === "interlaced" ? 4 : 1;
        expect(painted("fill").length + painted("stroke").length).toBe(
          geometry.strands.length * strandLayers + geometry.bridges.length * (halos + bridgeLayers),
        );
        const again = painted("fill").map((c) => c.args[0]);
        calls.length = 0;
        renderer.renderNow();
        painted("fill").forEach((c, i) => expect(c.args[0]).toBe(again[i]));
      }
      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  test("renders interlaced ribbons with rail widths, two-pass bridges, highlight dimming, and Coons staging preview", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    try {
      const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 120, height: 120, margin: 0 });
      const ctx = createEditorContext(meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 10, crossingGap: 3 }));
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
      ctx.doc.getState().setRibbonStroke({ ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin: "miter" });

      const derived = ctx.doc.getState().getDerived();
      const metrics = computeRailMetrics(10, 0.4, 3);
      const expectedHaloWidth = metrics.railWidth + 2 * metrics.effectiveGap;
      expect(derived.geometry.strands).toHaveLength(2);
      expect(derived.geometry.bridges).toHaveLength(4);

      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const pathStrokes = () => calls.filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);

      calls.length = 0;
      renderer.renderNow();
      const baseStrokes = pathStrokes();
      // 2 rails/strand (4) + 4 halos/bridge (16) + 4 bridge rails/bridge (16) = 36
      expect(baseStrokes).toHaveLength(4 + 16 + 16);
      const railStrokes = baseStrokes.slice(0, 4);
      const haloStrokes = baseStrokes.slice(4, 20);
      const bridgeStrokes = baseStrokes.slice(20);
      for (const s of railStrokes) {
        expect(s.state.lineCap).toBe("round");
        expect(s.state.lineJoin).toBe("miter");
        expect(s.state.miterLimit).toBe(3.864);
        expect(s.state.lineWidth).toBeCloseTo(metrics.railWidth, 8);
      }
      for (const s of haloStrokes) {
        expect(s.state.lineCap).toBe("butt");
        expect(s.state.lineWidth).toBeCloseTo(expectedHaloWidth, 8);
        expect(s.state.strokeStyle).toBe("#f8fafc");
      }
      for (const s of bridgeStrokes) {
        expect(s.state.lineCap).toBe("butt");
        expect(s.state.lineWidth).toBeCloseTo(metrics.railWidth, 8);
      }

      ctx.ui.getState().setActiveTool("select");
      ctx.ui.getState().setPinnedStrandId(derived.geometry.strands[0]!.strandId);
      calls.length = 0;
      renderer.renderNow();
      const hlStrokes = pathStrokes();
      expect(hlStrokes).toHaveLength(4 + 1 + 16 + 16);
      expect(hlStrokes[0]!.state.globalAlpha).toBe(1);
      expect(hlStrokes[1]!.state.globalAlpha).toBe(1);
      expect(hlStrokes[2]!.state.globalAlpha).toBe(0.22);
      expect(hlStrokes[3]!.state.globalAlpha).toBe(0.22);
      const centerlineStroke = hlStrokes[4]!;
      expect(centerlineStroke.state.lineWidth).toBe(2.2);
      expect(centerlineStroke.state.globalAlpha).toBe(1);
      expect((centerlineStroke.args[0] as unknown as FakePath2D).commands.some((c) => c.op === "bezierCurveTo")).toBe(true);
      const hlBridgeStrokes = hlStrokes.slice(21);
      expect(hlBridgeStrokes.some((s) => s.state.globalAlpha === 0.22)).toBe(true);
      expect(hlBridgeStrokes.some((s) => s.state.globalAlpha === 1)).toBe(true);

      ctx.transient.getState().setCoonsDraft(createCoonsDraft("rectangle", 2, 2));
      calls.length = 0;
      renderer.renderNow();
      const dim = calls.find((c) => c.op === "fillRect" && c.state.globalAlpha < 1)!;
      const previewStrokes = calls
        .slice(calls.indexOf(dim))
        .filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);
      // 2x2 Coons rectangle has 2 strands and 4 crossings -> 4 rails + 16 halos + 16 bridge rails = 36
      expect(previewStrokes).toHaveLength(36);
      expect(previewStrokes[0]!.state.lineWidth).toBeCloseTo(metrics.railWidth, 8);

      ctx.doc.getState().setRibbonStroke({ doubleGapRatio: 0.6 });
      const newMetrics = computeRailMetrics(10, 0.6, 3);
      calls.length = 0;
      renderer.renderNow();
      const dim2 = calls.find((c) => c.op === "fillRect" && c.state.globalAlpha < 1)!;
      const updatedPreviewStrokes = calls
        .slice(calls.indexOf(dim2))
        .filter((c) => c.op === "stroke" && c.args[0] instanceof FakePath2D);
      expect(updatedPreviewStrokes[0]!.state.lineWidth).toBeCloseTo(newMetrics.railWidth, 8);

      renderer.dispose();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });

  describe("stamp staging", () => {
    const INVALID = "#ef4444";
    const SEAM = "#84cc16";
    const origRaf = globalThis.requestAnimationFrame;
    beforeEach(() => {
      globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    });
    afterEach(() => {
      globalThis.requestAnimationFrame = origRaf;
    });

    /** A 2x2 grid on (0, 0)-(200, 200) with a same-sized ghost centred at `(x, y)`. */
    function renderGhost(x: number, y: number) {
      const project = meshToProjectData(
        generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 }),
        DEFAULT_RIBBON_PARAMS,
      );
      const ctx = createEditorContext(project);
      ctx.ui.getState().setShowGrid(false);
      ctx.ui.getState().setLayerMeshShown("knot-1", false);
      ctx.ui.getState().setSymmetry({ mode: "d2" });
      const { canvas, calls } = createMockCanvas(800, 600);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      startStampStaging(ctx, project);
      const transient = ctx.transient.getState();
      const draft = transient.stampDraft!;
      transient.setStampDraft({ ...draft, placement: { ...draft.placement, position: { x, y } } });
      calls.length = 0;
      renderer.renderNow();
      renderer.dispose();
      const frame = getStampFrame(ctx.transient.getState().stampDraft!, transient.camera);
      return { ctx, calls, frame };
    }

    /** Segments stroked in the seam colour, as `[from, to]` points. */
    const seamSegments = (calls: readonly RecordedDrawCall[]) =>
      calls.flatMap((c, i) =>
        c.op === "stroke" && c.state.strokeStyle === SEAM ? [calls.slice(i - 2, i).map((p) => p.args)] : [],
      );

    test("draws the ghost where it is placed, with its frame and both handles", () => {
      const { calls, frame } = renderGhost(400, 300);
      const visits = (x: number, y: number) =>
        calls.some((c) => (c.op === "moveTo" || c.op === "lineTo") && c.args[0] === x && c.args[1] === y);
      for (const [x, y] of [[300, 200], [400, 300], [500, 400]] as const) {
        expect(visits(x, y)).toBe(true);
      }
      for (const p of [...frame.corners, frame.rotateAnchor]) {
        expect(visits(p.x, p.y)).toBe(true);
      }
      for (const p of [frame.rotateHandle, frame.scaleHandle]) {
        expect(calls.some((c) => c.op === "arc" && c.args[0] === p.x && c.args[1] === p.y)).toBe(true);
      }
      expect(calls.some((c) => c.state.strokeStyle === INVALID)).toBe(false);
    });

    test("highlights the edges it would weld", () => {
      expect(seamSegments(renderGhost(400, 300).calls)).toEqual([]);
      expect(seamSegments(renderGhost(300, 100).calls)).toEqual([
        [[200, 0], [200, 100]],
        [[200, 100], [200, 200]],
      ]);
    });

    test("looks invalid while it overlaps the knot", () => {
      const { calls } = renderGhost(150, 150);
      expect(calls.some((c) => c.op === "stroke" && c.state.strokeStyle === INVALID)).toBe(true);
    });

    test("suspends the symmetry overlay", () => {
      const { ctx, calls } = renderGhost(400, 300);
      const { origin } = ctx.ui.getState().symmetry;
      expect(calls.some((c) => c.op === "arc" && c.args[0] === origin.x && c.args[1] === origin.y)).toBe(false);
    });

    test("the renderer publishes the canvas size the ghost is centred in", () => {
      const { ctx } = renderGhost(400, 300);
      expect(ctx.transient.getState().viewportSize).toEqual({ width: 800, height: 600 });
    });
  });
});

describe("ViewportController", () => {
  function createMockCanvasWithRect(left = 100, top = 50, width = 800, height = 600) {
    const { ctx2d } = createMockCanvas2DContext();
    const listeners = new Map<string, Set<EventListener>>();
    const captured: number[] = [];
    const released: number[] = [];

    const canvas = {
      width,
      height,
      clientWidth: width,
      clientHeight: height,
      getBoundingClientRect: () => ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }),
      getContext: (type: string) => (type === "2d" ? ctx2d : null),
      addEventListener: (type: string, listener: EventListener) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener: (type: string, listener: EventListener) => {
        listeners.get(type)?.delete(listener);
      },
      dispatchEvent: (event: { type: string }) => {
        for (const listener of listeners.get(event.type) ?? []) {
          listener(event as Event);
        }
        return true;
      },
      setPointerCapture: (id: number) => {
        captured.push(id);
      },
      releasePointerCapture: (id: number) => {
        released.push(id);
      },
      hasPointerCapture: () => true,
    };

    return {
      canvas: canvas as unknown as HTMLCanvasElement & { dispatchEvent: (e: unknown) => boolean },
      listeners,
      captured,
      released,
    };
  }

  test("draws the mesh of every visible layer that shows it, fainter for those not being edited", () => {
    const ctx = createEditorContext(createInitialProject());
    const initial = ctx.doc.getState().document.layers[0]!;
    copyLayer(ctx, initial.id);
    ctx.ui.getState().setShowGrid(false);
    const { canvas, calls } = createMockCanvas(800, 600);
    const renderer = new Canvas2DRenderer(canvas, ctx);
    const vertexCount = ctx.doc.getState().getDerived().mesh.getVertices().length;
    const meshDots = (): number => {
      calls.length = 0;
      renderer.renderNow();
      return calls.filter((c) => c.op === "arc").length;
    };

    expect(meshDots()).toBe(2 * vertexCount);
    ctx.ui.getState().setLayerMeshShown(initial.id, false);
    expect(meshDots()).toBe(vertexCount);
    ctx.ui.getState().setLayerMeshShown(initial.id, true);
    const { document, setDocument } = ctx.doc.getState();
    setDocument(withLayerProps(document, initial.id, { visible: false }));
    expect(meshDots()).toBe(vertexCount);
    renderer.dispose();
  });

  test("fitToView centers the knot in the area the insets leave uncovered", () => {
    const ctx = createEditorContext(createInitialProject());
    const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
    const insets = { top: 100, right: 200, bottom: 50, left: 0 };
    const controller = new ViewportController(canvas, ctx, new EditorToolController(ctx), () => insets);

    const fitted = controller.fitToView();
    expect(fitted.x).toBeCloseTo(300, 5);
    expect(fitted.y).toBeCloseTo(325, 5);
    const { maxX } = ctx.doc.getState().getDerived().bounds!;
    expect(fitted.x + maxX * fitted.zoom).toBeLessThanOrEqual(600 - 24 + 1e-6);
  });

  test("fitToView frames a mesh that reaches past its knot, but only while the mesh shows", () => {
    const ctx = createEditorContext(createInitialProject());
    const { project, setProject } = ctx.doc.getState();
    const corner = project.vertices[0]!;
    setProject({
      ...project,
      vertices: project.vertices.map((v) => (v.id === corner.id ? { ...v, x: v.x - 300, y: v.y - 300 } : v)),
    });
    const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
    const controller = new ViewportController(canvas, ctx, new EditorToolController(ctx));
    const cornerOnScreen = () => {
      const { x, y, zoom } = controller.fitToView();
      return { x: x + (corner.x - 300) * zoom, y: y + (corner.y - 300) * zoom };
    };

    expect(cornerOnScreen().x).toBeGreaterThan(0);
    expect(cornerOnScreen().y).toBeGreaterThan(0);
    ctx.ui.getState().setLayerMeshShown("knot-1", false);
    expect(Math.min(cornerOnScreen().x, cornerOnScreen().y)).toBeLessThan(0);
  });

  test("refitIfUntouched follows the panels until the user moves the camera", () => {
    const ctx = createEditorContext(createInitialProject());
    const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
    let insets = { top: 0, right: 0, bottom: 0, left: 0 };
    const controller = new ViewportController(canvas, ctx, new EditorToolController(ctx), () => insets);
    controller.fitToView();

    insets = { ...insets, right: 200 };
    controller.refitIfUntouched();
    expect(ctx.transient.getState().camera.x).toBeCloseTo(300, 5);

    const moved = { ...ctx.transient.getState().camera, x: 123 };
    ctx.transient.getState().setCamera(moved);
    insets = { ...insets, right: 0 };
    controller.refitIfUntouched();
    expect(ctx.transient.getState().camera).toEqual(moved);
  });

  test("handles wheel zoom-to-cursor, middle-mouse/tool/space panning, and fitToView", () => {
    const ctx = createEditorContext(createInitialProject());
    const tools = new EditorToolController(ctx);
    const { canvas, captured, released } = createMockCanvasWithRect(100, 50, 800, 600);
    const controller = new ViewportController(canvas, ctx, tools);

    // fitToView centers initial 400x300 project inside 800x600
    const fitted = controller.fitToView();
    expect(ctx.transient.getState().camera).toEqual(fitted);
    expect(fitted.x).toBeCloseTo(400, 5);
    expect(fitted.y).toBeCloseTo(300, 5);

    // Wheel zoom-to-cursor keeps world point under client (350, 200) -> canvas (250, 150) fixed
    const camBeforeWheel = ctx.transient.getState().camera;
    const worldBeforeWheel = screenToWorld({ x: 250, y: 150 }, camBeforeWheel);
    let prevented = false;
    canvas.dispatchEvent({
      type: "wheel",
      clientX: 350,
      clientY: 200,
      deltaY: -120,
      deltaMode: 0,
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    const camAfterWheel = ctx.transient.getState().camera;
    expect(camAfterWheel.zoom).toBeGreaterThan(camBeforeWheel.zoom);
    const worldAfterWheel = screenToWorld({ x: 250, y: 150 }, camAfterWheel);
    expect(worldAfterWheel.x).toBeCloseTo(worldBeforeWheel.x, 8);
    expect(worldAfterWheel.y).toBeCloseTo(worldBeforeWheel.y, 8);

    // Middle-mouse drag pans camera and captures/releases pointer
    const camBeforePan = ctx.transient.getState().camera;
    canvas.dispatchEvent({
      type: "pointerdown",
      pointerId: 7,
      button: 1,
      clientX: 200,
      clientY: 200,
      preventDefault: () => {},
    });
    canvas.dispatchEvent({
      type: "pointermove",
      pointerId: 7,
      button: 1,
      clientX: 245,
      clientY: 180,
    });
    canvas.dispatchEvent({
      type: "pointerup",
      pointerId: 7,
      button: 1,
      clientX: 245,
      clientY: 180,
    });
    expect(captured).toContain(7);
    expect(released).toContain(7);
    expect(ctx.transient.getState().camera).toEqual({
      x: camBeforePan.x + 45,
      y: camBeforePan.y - 20,
      zoom: camBeforePan.zoom,
    });

    // Space panning with primary button
    ctx.transient.getState().setSpacePanning(true);
    const camBeforeSpacePan = ctx.transient.getState().camera;
    canvas.dispatchEvent({
      type: "pointerdown",
      pointerId: 8,
      button: 0,
      clientX: 300,
      clientY: 300,
    });
    canvas.dispatchEvent({
      type: "pointermove",
      pointerId: 8,
      button: 0,
      clientX: 280,
      clientY: 330,
    });
    canvas.dispatchEvent({
      type: "pointerup",
      pointerId: 8,
      button: 0,
      clientX: 280,
      clientY: 330,
    });
    expect(ctx.transient.getState().camera).toEqual({
      x: camBeforeSpacePan.x - 20,
      y: camBeforeSpacePan.y + 30,
      zoom: camBeforeSpacePan.zoom,
    });

    controller.dispose();
  });

  test("handles multi-pointer pinch-to-zoom + two-finger pan and forwards tool events", () => {
    const ctx = createEditorContext(createInitialProject());
    const forwarded: string[] = [];
    const stubTools = {
      onPointerDown: (pt: { x: number; y: number }) => forwarded.push(`down:${pt.x},${pt.y}`),
      onPointerMove: (pt: { x: number; y: number }) => forwarded.push(`move:${pt.x},${pt.y}`),
      onPointerUp: (pt: { x: number; y: number }) => forwarded.push(`up:${pt.x},${pt.y}`),
      cancelActiveTool: () => forwarded.push("cancel"),
    } as unknown as EditorToolController;

    const { canvas, listeners } = createMockCanvasWithRect(50, 25, 800, 600);
    const controller = new ViewportController(canvas, ctx, stubTools);

    // Normal primary pointer forwards translated canvas coords (client - rect.left/top)
    canvas.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0, clientX: 150, clientY: 125 });
    canvas.dispatchEvent({ type: "pointermove", pointerId: 1, button: 0, clientX: 160, clientY: 135 });
    canvas.dispatchEvent({ type: "pointerup", pointerId: 1, button: 0, clientX: 160, clientY: 135 });
    expect(forwarded).toEqual(["down:100,100", "move:110,110", "up:110,110"]);

    // Two-finger pinch doubles distance from 100 to 200 and shifts midpoint by (+20, +10)
    ctx.transient.getState().setCamera({ x: 0, y: 0, zoom: 1 });
    canvas.dispatchEvent({ type: "pointerdown", pointerId: 10, pointerType: "touch", button: 0, clientX: 150, clientY: 225 }); // canvas (100, 200)
    canvas.dispatchEvent({ type: "pointerdown", pointerId: 11, pointerType: "touch", button: 0, clientX: 250, clientY: 225 }); // canvas (200, 200)
    // Move pointer 11 so span goes from 100 to 200 and midpoint goes from (150, 200) to (170, 210):
    // -> pointer 10 at (70, 210), pointer 11 at (270, 210)
    canvas.dispatchEvent({ type: "pointermove", pointerId: 10, pointerType: "touch", button: 0, clientX: 120, clientY: 235 }); // canvas (70, 210)
    canvas.dispatchEvent({ type: "pointermove", pointerId: 11, pointerType: "touch", button: 0, clientX: 320, clientY: 235 }); // canvas (270, 210)
    const camAfterPinch = ctx.transient.getState().camera;
    expect(camAfterPinch.zoom).toBeCloseTo(2, 6);
    expect(camAfterPinch.x).toBeCloseTo(-130, 6);
    expect(camAfterPinch.y).toBeCloseTo(-190, 6);

    canvas.dispatchEvent({ type: "pointerup", pointerId: 10, pointerType: "touch", button: 0, clientX: 120, clientY: 235 });
    canvas.dispatchEvent({ type: "pointerup", pointerId: 11, pointerType: "touch", button: 0, clientX: 320, clientY: 235 });

    controller.dispose();
    for (const set of listeners.values()) {
      expect(set.size).toBe(0);
    }
  });

  describe("touch arbitration", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    function setup() {
      const ctx = createEditorContext(createInitialProject());
      ctx.transient.getState().setCamera({ x: 0, y: 0, zoom: 1 });
      const forwarded: string[] = [];
      const stubTools = {
        onPointerDown: (pt: { x: number; y: number }, mods: { shiftKey?: boolean } = {}) =>
          forwarded.push(`down:${pt.x},${pt.y}${mods.shiftKey ? ":shift" : ""}`),
        onPointerMove: (pt: { x: number; y: number }, mods: { shiftKey?: boolean } = {}) =>
          forwarded.push(`move:${pt.x},${pt.y}${mods.shiftKey ? ":shift" : ""}`),
        onPointerUp: (pt: { x: number; y: number }) => forwarded.push(`up:${pt.x},${pt.y}`),
        onPointerCancel: (mods: { pointerType?: string } = {}) => forwarded.push(`cancel:${mods.pointerType}`),
        onHistoryTap: (direction: string) => forwarded.push(direction),
      } as unknown as EditorToolController;
      const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
      const controller = new ViewportController(canvas, ctx, stubTools);
      const send = (type: string, pointerId: number, x: number, y: number, pointerType = "touch", button = 0) =>
        canvas.dispatchEvent({
          type, pointerId, pointerType, button, clientX: x, clientY: y, timeStamp: Date.now(),
        });
      return { ctx, forwarded, controller, send };
    }

    test("touch press reaches the tool only after the hold delay", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      jest.advanceTimersByTime(50);
      expect(forwarded).toEqual([]);
      jest.advanceTimersByTime(60);
      expect(forwarded).toEqual(["down:100,100"]);
      send("pointermove", 1, 101, 100);
      send("pointerup", 1, 101, 100);
      expect(forwarded).toEqual(["down:100,100", "move:101,100", "up:101,100"]);
      controller.dispose();
    });

    test("touch drag past the threshold starts the tool before the hold delay", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointermove", 1, 102, 100);
      expect(forwarded).toEqual([]);
      send("pointermove", 1, 110, 100);
      expect(forwarded).toEqual(["down:100,100", "move:110,100"]);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual(["down:100,100", "move:110,100"]);
      controller.dispose();
    });

    test("quick touch tap reaches the tool as press and release", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerup", 1, 100, 100);
      expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
      controller.dispose();
    });

    test("second finger before the tool starts pinches without the tool seeing the press", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 200);
      send("pointerdown", 2, 200, 200);
      send("pointermove", 1, 70, 210);
      send("pointermove", 2, 270, 210);
      jest.advanceTimersByTime(200);
      send("pointerup", 1, 70, 210);
      send("pointermove", 2, 300, 210);
      send("pointerup", 2, 300, 210);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual([]);
      expect(ctx.transient.getState().camera.zoom).toBeCloseTo(2, 6);
      controller.dispose();
    });

    test("second finger after the tool starts holds Shift until it lifts", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      jest.advanceTimersByTime(110);
      send("pointerdown", 2, 300, 300);
      send("pointermove", 2, 350, 300);
      send("pointermove", 1, 120, 100);
      send("pointerup", 2, 350, 300);
      send("pointermove", 1, 130, 100);
      send("pointerup", 1, 130, 100);
      expect(forwarded).toEqual(["down:100,100", "move:120,100:shift", "move:130,100", "up:130,100"]);
      controller.dispose();
    });

    test("fingers left down after the tool drag ends neither pinch nor reach the tool until all lift", () => {
      const { ctx, forwarded, controller, send } = setup();
      const camBefore = ctx.transient.getState().camera;
      send("pointerdown", 1, 100, 100);
      jest.advanceTimersByTime(110);
      send("pointerdown", 2, 300, 300);
      jest.advanceTimersByTime(200);
      send("pointerup", 1, 100, 100);
      send("pointerdown", 3, 400, 300);
      send("pointermove", 2, 250, 300);
      send("pointermove", 3, 500, 300);
      send("pointerup", 2, 250, 300);
      send("pointerup", 3, 500, 300);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
      expect(ctx.transient.getState().camera).toEqual(camBefore);

      send("pointerdown", 4, 100, 100);
      send("pointerdown", 5, 200, 100);
      send("pointermove", 5, 300, 100);
      expect(ctx.transient.getState().camera.zoom).toBeCloseTo(2, 6);
      controller.dispose();
    });

    test("a finger modifies a mouse drag", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100, "mouse");
      expect(forwarded).toEqual(["down:100,100"]);
      send("pointerdown", 2, 300, 300);
      send("pointermove", 1, 120, 100, "mouse");
      send("pointerup", 2, 300, 300);
      send("pointerup", 1, 120, 100, "mouse");
      expect(forwarded).toEqual(["down:100,100", "move:120,100:shift", "up:120,100"]);
      controller.dispose();
    });

    test("a palm landing during a pen stroke changes nothing", () => {
      const { ctx, forwarded, controller, send } = setup();
      const camBefore = ctx.transient.getState().camera;
      send("pointerdown", 1, 100, 100, "pen");
      expect(forwarded).toEqual(["down:100,100"]);
      jest.advanceTimersByTime(1000);
      send("pointerdown", 2, 300, 300);
      send("pointerdown", 3, 340, 300);
      send("pointermove", 2, 350, 340);
      send("pointermove", 1, 120, 100, "pen");
      send("pointerup", 3, 340, 300);
      send("pointerup", 1, 120, 100, "pen");
      send("pointermove", 2, 200, 200);
      jest.advanceTimersByTime(1000);
      send("pointermove", 2, 100, 200);
      send("pointerup", 2, 100, 200);
      expect(forwarded).toEqual(["down:100,100", "move:120,100", "up:120,100"]);
      expect(ctx.transient.getState().camera).toEqual(camBefore);
      controller.dispose();
    });

    test("a pen press takes over from a palm that landed first", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 300, 300);
      send("pointerdown", 2, 100, 100, "pen");
      send("pointermove", 1, 350, 300);
      send("pointermove", 2, 120, 100, "pen");
      send("pointerup", 2, 120, 100, "pen");
      send("pointerup", 1, 350, 300);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual(["down:100,100", "move:120,100", "up:120,100"]);
      expect(ctx.transient.getState().camera).toEqual({ x: 0, y: 0, zoom: 1 });
      controller.dispose();
    });

    test("a pen press cancels the tool a palm had already started", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 300, 300);
      jest.advanceTimersByTime(150);
      send("pointerdown", 2, 100, 100, "pen");
      expect(ctx.transient.getState().toolDrag).toEqual({ pointerType: "pen" });
      send("pointerup", 1, 300, 300);
      send("pointerup", 2, 100, 100, "pen");
      expect(forwarded).toEqual(["down:300,300", "cancel:touch", "down:100,100", "up:100,100"]);
      controller.dispose();
    });

    test("a pen press drops the stroke a palm was sketching and draws its own", () => {
      const { ctx, controller: tools } = makeGridContext();
      clearCanvas(ctx);
      const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
      const controller = new ViewportController(canvas, ctx, tools);
      const send = (type: string, pointerId: number, x: number, y: number, pointerType: string) =>
        canvas.dispatchEvent({
          type, pointerId, pointerType, button: 0, clientX: x, clientY: y, timeStamp: Date.now(),
        });
      const original = ctx.doc.getState().project;
      ctx.ui.getState().setActiveTool("sketch");
      ctx.ui.getState().setSketchMode("line");
      send("pointerdown", 1, 500, 500, "touch");
      send("pointermove", 1, 600, 500, "touch");
      send("pointerdown", 2, 300, 100, "pen");
      send("pointerup", 1, 600, 500, "touch");
      expect(ctx.doc.getState().project).toEqual(original);
      send("pointermove", 2, 300, 400, "pen");
      send("pointerup", 2, 300, 400, "pen");
      const strokes = readProjectSketch(ctx.doc.getState().project)!;
      expect(strokes).toHaveLength(1);
      expect(strokes[0]!.points.every(({ x }) => x === 300)).toBe(true);
      controller.dispose();
    });

    test("a pen press ends a pinch and starts its stroke", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 300, 300);
      send("pointerdown", 2, 400, 300);
      send("pointermove", 2, 500, 300);
      const camera = ctx.transient.getState().camera;
      send("pointerdown", 3, 100, 100, "pen");
      send("pointermove", 2, 600, 300);
      send("pointerup", 3, 100, 100, "pen");
      send("pointerup", 1, 300, 300);
      send("pointerup", 2, 600, 300);
      expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
      expect(ctx.transient.getState().camera).toEqual(camera);
      controller.dispose();
    });

    test("touches landing just after a pen lifts or hovers are ignored until they lift", () => {
      for (const lastPenEvent of ["pointerup", "pointermove"]) {
        const { forwarded, controller, send } = setup();
        send("pointerdown", 1, 100, 100, "pen");
        send("pointerup", 1, 100, 100, "pen");
        if (lastPenEvent === "pointermove") {
          jest.advanceTimersByTime(1000);
          send("pointermove", 1, 100, 100, "pen");
        }
        const before = forwarded.length;
        jest.advanceTimersByTime(250);
        send("pointerdown", 2, 300, 300);
        send("pointerdown", 3, 400, 300);
        send("pointerup", 2, 300, 300);
        send("pointerup", 3, 400, 300);
        expect(forwarded.slice(before)).toEqual([]);

        jest.advanceTimersByTime(60);
        send("pointerdown", 2, 300, 300);
        send("pointerdown", 3, 400, 300);
        send("pointerup", 2, 300, 300);
        send("pointerup", 3, 400, 300);
        expect(forwarded.slice(before)).toEqual(["undo"]);
        controller.dispose();
      }
    });

    test("fingers pinch and tap while an ignored palm still rests", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100, "pen");
      send("pointerdown", 2, 600, 500);
      send("pointerup", 1, 100, 100, "pen");
      jest.advanceTimersByTime(400);
      send("pointerdown", 3, 100, 100);
      send("pointerdown", 4, 200, 100);
      send("pointerup", 3, 100, 100);
      send("pointerup", 4, 200, 100);
      expect(forwarded).toEqual(["down:100,100", "up:100,100", "undo"]);
      send("pointerdown", 3, 100, 100);
      send("pointerdown", 4, 200, 100);
      send("pointermove", 4, 300, 100);
      expect(ctx.transient.getState().camera.zoom).toBeCloseTo(2, 6);
      controller.dispose();
    });

    test("once a pen has pressed, one finger pans and never reaches the tool", () => {
      const { ctx, forwarded, controller, send } = setup();
      const camera = () => ctx.transient.getState().camera;
      send("pointerdown", 1, 100, 100, "pen");
      send("pointerup", 1, 100, 100, "pen");
      forwarded.length = 0;
      jest.advanceTimersByTime(400);

      send("pointerdown", 2, 300, 300);
      send("pointerup", 2, 300, 300);
      send("pointerdown", 2, 300, 300);
      jest.advanceTimersByTime(500);
      send("pointermove", 2, 303, 300);
      expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
      send("pointermove", 2, 320, 310);
      send("pointermove", 2, 321, 310);
      expect(camera()).toEqual({ x: 21, y: 10, zoom: 1 });
      send("pointerup", 2, 321, 310);

      send("pointerdown", 3, 100, 100);
      send("pointerdown", 4, 200, 100);
      send("pointermove", 4, 300, 100);
      expect(camera().zoom).toBeCloseTo(2, 6);
      expect(forwarded).toEqual([]);
      controller.dispose();
    });

    test("finger drawing gives the tool back to fingers but still rejects palms", () => {
      const { ctx, forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100, "pen");
      send("pointerup", 1, 100, 100, "pen");
      ctx.transient.getState().setFingerDrawing(true);
      forwarded.length = 0;
      jest.advanceTimersByTime(400);
      send("pointerdown", 2, 300, 300);
      send("pointermove", 2, 320, 300);
      send("pointerup", 2, 320, 300);
      expect(forwarded).toEqual(["down:300,300", "move:320,300", "up:320,300"]);

      send("pointerdown", 1, 100, 100, "pen");
      send("pointerdown", 2, 300, 300);
      send("pointermove", 1, 120, 100, "pen");
      expect(forwarded.slice(3)).toEqual(["down:100,100", "move:120,100"]);
      controller.dispose();
    });

    test("a finger still modifies a mouse drag once a pen has pressed", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100, "pen");
      send("pointerup", 1, 100, 100, "pen");
      forwarded.length = 0;
      jest.advanceTimersByTime(400);
      send("pointerdown", 2, 100, 100, "mouse");
      send("pointerdown", 3, 300, 300);
      send("pointermove", 2, 120, 100, "mouse");
      expect(forwarded).toEqual(["down:100,100", "move:120,100:shift"]);
      controller.dispose();
    });

    test("mouse hover does not reach the tool during a finger drag", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointermove", 1, 120, 100);
      send("pointermove", 9, 500, 500, "mouse");
      send("pointerup", 1, 120, 100);
      send("pointermove", 9, 510, 500, "mouse");
      expect(forwarded).toEqual(["down:100,100", "move:120,100", "up:120,100", "move:510,500"]);
      controller.dispose();
    });

    test("a system cancel after the tool started cancels it instead of releasing", () => {
      for (const pointerType of ["touch", "pen", "mouse"]) {
        const { ctx, forwarded, controller, send } = setup();
        send("pointerdown", 1, 100, 100, pointerType);
        send("pointermove", 1, 120, 100, pointerType);
        send("pointercancel", 1, 120, 100, pointerType);
        expect(forwarded).toEqual(["down:100,100", "move:120,100", `cancel:${pointerType}`]);
        expect(ctx.transient.getState().toolDrag).toBeNull();

        send("pointerdown", 2, 200, 100, pointerType);
        send("pointermove", 2, 220, 100, pointerType);
        expect(forwarded.slice(3)).toEqual(["down:200,100", "move:220,100"]);
        controller.dispose();
      }
    });

    test("a system cancel of a pending touch never reaches the tool", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointercancel", 1, 100, 100);
      jest.advanceTimersByTime(200);
      expect(forwarded).toEqual([]);
      controller.dispose();
    });

    test("a quick two-finger tap undoes without the tool seeing the press", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointerup", 1, 100, 100);
      expect(forwarded).toEqual([]);
      send("pointerup", 2, 200, 100);
      expect(forwarded).toEqual(["undo"]);
      controller.dispose();
    });

    test("a three-finger tap redoes, and one or four fingers leave the history alone", () => {
      const { forwarded, controller, send } = setup();
      const tap = (fingers: number) => {
        for (let id = 1; id <= fingers; id++) send("pointerdown", id, id * 100, 100);
        for (let id = 1; id <= fingers; id++) send("pointerup", id, id * 100, 100);
      };
      tap(3);
      expect(forwarded).toEqual(["redo"]);
      tap(4);
      expect(forwarded).toEqual(["redo"]);
      tap(1);
      expect(forwarded).toEqual(["redo", "down:100,100", "up:100,100"]);
      tap(2);
      expect(forwarded.slice(3)).toEqual(["undo"]);
      controller.dispose();
    });

    test("two fingers that stay down or travel are not a tap", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      jest.advanceTimersByTime(310);
      send("pointerup", 1, 100, 100);
      send("pointerup", 2, 200, 100);

      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointermove", 2, 211, 100);
      send("pointermove", 2, 200, 100);
      send("pointerup", 1, 100, 100);
      send("pointerup", 2, 200, 100);
      expect(forwarded).toEqual([]);
      controller.dispose();
    });

    test("a tap's jitter leaves the camera still, and a pinch starts without a jump", () => {
      const { ctx, forwarded, controller, send } = setup();
      const camera = () => ctx.transient.getState().camera;
      const before = camera();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointermove", 1, 94, 100);
      send("pointermove", 2, 206, 103);
      expect(camera()).toEqual(before);
      send("pointerup", 1, 94, 100);
      send("pointerup", 2, 206, 103);
      expect(forwarded).toEqual(["undo"]);
      expect(camera()).toEqual(before);

      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 190, 100);
      send("pointermove", 2, 200, 100);
      expect(camera()).toEqual(before);
      send("pointermove", 2, 300, 100);
      expect(camera().zoom).toBeCloseTo(2, 6);
      controller.dispose();
    });

    test("a pinch that starts slowly follows the fingers once the tap time is over", () => {
      const { ctx, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      jest.advanceTimersByTime(310);
      send("pointermove", 2, 205, 100);
      expect(ctx.transient.getState().camera.zoom).toBeCloseTo(1.05, 6);
      controller.dispose();
    });

    test("a second finger landing after the hold delay still makes a tap, taking the tool press back", () => {
      for (const liftOrder of [[1, 2], [2, 1]]) {
        const { forwarded, controller, send } = setup();
        send("pointerdown", 1, 100, 100);
        jest.advanceTimersByTime(150);
        send("pointerdown", 2, 200, 100);
        jest.advanceTimersByTime(50);
        for (const id of liftOrder) send("pointerup", id, id * 100, 100);
        expect(forwarded).toEqual(["down:100,100", "cancel:touch", "undo"]);
        controller.dispose();
      }
    });

    test("a late two-finger tap on an edge undoes the last edit instead of toggling the edge", () => {
      const { ctx, controller: tools } = makeGridContext();
      const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
      const controller = new ViewportController(canvas, ctx, tools);
      const send = (type: string, pointerId: number, x: number, y: number) =>
        canvas.dispatchEvent({ type, pointerId, pointerType: "touch", button: 0, clientX: x, clientY: y });
      const original = ctx.doc.getState().project;
      ctx.ui.getState().setActiveTool("breakline");
      send("pointerdown", 1, 100, 50);
      send("pointerup", 1, 100, 50);
      expect(ctx.doc.getState().project).not.toEqual(original);

      send("pointerdown", 1, 100, 150);
      jest.advanceTimersByTime(150);
      send("pointerdown", 2, 180, 150);
      send("pointerup", 1, 100, 150);
      send("pointerup", 2, 180, 150);
      expect(ctx.doc.getState().project).toEqual(original);
      expect(ctx.doc.getState().canUndo()).toBe(false);
      expect(ctx.doc.getState().canRedo()).toBe(true);
      controller.dispose();
    });

    test("a modifier finger that stays past the tap time keeps the tool press", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      jest.advanceTimersByTime(150);
      send("pointerdown", 2, 200, 100);
      jest.advanceTimersByTime(200);
      send("pointerup", 2, 200, 100);
      send("pointerup", 1, 100, 100);
      expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
      controller.dispose();
    });

    test("a finger landing after another lifted is not part of a tap", () => {
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointerup", 1, 100, 100);
      send("pointerdown", 3, 300, 100);
      send("pointerup", 2, 200, 100);
      send("pointerup", 3, 300, 100);
      expect(forwarded).toEqual([]);
      controller.dispose();
    });

    test("a pen or mouse press and a system cancel rule out a tap", () => {
      for (const pointerType of ["pen", "mouse"]) {
        const { forwarded, controller, send } = setup();
        send("pointerdown", 1, 100, 100, pointerType);
        send("pointerdown", 2, 200, 100);
        send("pointerup", 2, 200, 100);
        send("pointerup", 1, 100, 100, pointerType);
        expect(forwarded).toEqual(["down:100,100", "up:100,100"]);
        controller.dispose();
      }
      const { forwarded, controller, send } = setup();
      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointercancel", 1, 100, 100);
      send("pointerup", 2, 200, 100);
      expect(forwarded).toEqual([]);

      send("pointerdown", 1, 100, 100);
      send("pointerdown", 2, 200, 100);
      send("pointerup", 1, 100, 100);
      send("pointerup", 2, 200, 100);
      expect(forwarded).toEqual(["undo"]);
      controller.dispose();
    });

    test("tells the tool which pointer type pressed, moved and released", () => {
      const ctx = createEditorContext(createInitialProject());
      const seen: string[] = [];
      const record = (kind: string) => (_pt: unknown, mods: { pointerType?: string } = {}) =>
        seen.push(`${kind}:${mods.pointerType}`);
      const stubTools = {
        onPointerDown: record("down"),
        onPointerMove: record("move"),
        onPointerUp: record("up"),
        cancelActiveTool: () => {},
      } as unknown as EditorToolController;
      const { canvas } = createMockCanvasWithRect(0, 0, 800, 600);
      const controller = new ViewportController(canvas, ctx, stubTools);
      const send = (type: string, pointerId: number, pointerType?: string) =>
        canvas.dispatchEvent({ type, pointerId, pointerType, button: 0, clientX: 100, clientY: 100 });

      send("pointerdown", 1, "touch");
      jest.advanceTimersByTime(110);
      send("pointermove", 1, "touch");
      send("pointerup", 1, "touch");
      send("pointerdown", 2, "pen");
      send("pointerup", 2, "pen");
      send("pointermove", 3);
      expect(seen).toEqual(["down:touch", "move:touch", "up:touch", "down:pen", "up:pen", "move:mouse"]);
      controller.dispose();
    });

    test("publishes the pointer type of the tool drag while it lasts", () => {
      const { ctx, controller, send } = setup();
      const toolDrag = () => ctx.transient.getState().toolDrag;
      expect(toolDrag()).toBeNull();
      send("pointerdown", 1, 100, 100);
      expect(toolDrag()).toBeNull();
      jest.advanceTimersByTime(110);
      expect(toolDrag()).toEqual({ pointerType: "touch" });
      send("pointerdown", 2, 300, 300);
      send("pointerup", 2, 300, 300);
      expect(toolDrag()).toEqual({ pointerType: "touch" });
      send("pointerup", 1, 100, 100);
      expect(toolDrag()).toBeNull();
      controller.dispose();
    });
  });
});
