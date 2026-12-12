import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, generateMatrixMesh, meshToProjectData } from "../../../core/index.ts";
import { screenToWorld, worldToScreen } from "../../../editor/tools/coords.ts";
import { createCoonsDraft } from "../../../editor/transientStore.ts";
import type { StampDraftState } from "../../../editor/transientStore.ts";
import {
  DEFAULT_MAX_ZOOM,
  DEFAULT_MIN_ZOOM,
  computeFitBounds,
  computeFitToViewCamera,
  computeMeshVertexBounds,
  panByScreenDelta,
  zoomAtScreenPoint,
} from "../camera.ts";

describe("camera - zoomAtScreenPoint", () => {
  test("clamps zoom to bounds and keeps the world point under screenPt fixed", () => {
    const camera = { x: 120, y: -45, zoom: 1.5 };
    const screenPt = { x: 340, y: 210 };
    const worldBefore = screenToWorld(screenPt, camera);

    const zoomedIn = zoomAtScreenPoint(camera, screenPt, 2);
    expect(zoomedIn.zoom).toBe(3);
    const worldAfterIn = screenToWorld(screenPt, zoomedIn);
    expect(worldAfterIn.x).toBeCloseTo(worldBefore.x, 10);
    expect(worldAfterIn.y).toBeCloseTo(worldBefore.y, 10);

    const clampedMax = zoomAtScreenPoint(camera, screenPt, 100);
    expect(clampedMax.zoom).toBe(DEFAULT_MAX_ZOOM);
    const worldAfterMax = screenToWorld(screenPt, clampedMax);
    expect(worldAfterMax.x).toBeCloseTo(worldBefore.x, 10);
    expect(worldAfterMax.y).toBeCloseTo(worldBefore.y, 10);

    const clampedMin = zoomAtScreenPoint(camera, screenPt, 0.001);
    expect(clampedMin.zoom).toBe(DEFAULT_MIN_ZOOM);
    const worldAfterMin = screenToWorld(screenPt, clampedMin);
    expect(worldAfterMin.x).toBeCloseTo(worldBefore.x, 10);
    expect(worldAfterMin.y).toBeCloseTo(worldBefore.y, 10);
  });

  test("supports custom min/max zoom bounds and rejects invalid inputs", () => {
    const camera = { x: 0, y: 0, zoom: 2 };
    const clamped = zoomAtScreenPoint(camera, { x: 100, y: 100 }, 5, 0.5, 4);
    expect(clamped.zoom).toBe(4);
    expect(clamped.x).toBe(-100);
    expect(clamped.y).toBe(-100);

    expect(() => zoomAtScreenPoint(camera, { x: 0, y: 0 }, 0)).toThrow();
    expect(() => zoomAtScreenPoint(camera, { x: 0, y: 0 }, Number.NaN)).toThrow();
    expect(() => zoomAtScreenPoint(camera, { x: 0, y: 0 }, 2, 5, 2)).toThrow();
  });
});

describe("camera - panByScreenDelta", () => {
  test("translates screen offset by (dx, dy) while preserving zoom", () => {
    const camera = { x: 40, y: -25, zoom: 2.5 };
    const panned = panByScreenDelta(camera, -15, 60);
    expect(panned).toEqual({ x: 25, y: 35, zoom: 2.5 });
    expect(panByScreenDelta(camera, -40, 25)).toEqual({ x: 0, y: 0, zoom: 2.5 });
    expect(() => panByScreenDelta(camera, Number.POSITIVE_INFINITY, 0)).toThrow();
  });
});

describe("camera - computeFitToViewCamera", () => {
  test("centers bounds within viewport respecting paddingPx", () => {
    const bounds = { minX: 100, minY: 200, maxX: 300, maxY: 300 };
    const cam = computeFitToViewCamera(bounds, 800, 600, 50);

    // Available inner rect: 700 x 500; bounds: 200 x 100 -> zoom = min(3.5, 5) = 3.5
    expect(cam.zoom).toBeCloseTo(3.5, 10);
    const center = worldToScreen({ x: 200, y: 250 }, cam);
    expect(center.x).toBeCloseTo(400, 10);
    expect(center.y).toBeCloseTo(300, 10);

    const topLeft = worldToScreen({ x: bounds.minX, y: bounds.minY }, cam);
    const bottomRight = worldToScreen({ x: bounds.maxX, y: bounds.maxY }, cam);
    expect(topLeft.x).toBeGreaterThanOrEqual(50 - 1e-9);
    expect(topLeft.y).toBeGreaterThanOrEqual(50 - 1e-9);
    expect(bottomRight.x).toBeLessThanOrEqual(750 + 1e-9);
    expect(bottomRight.y).toBeLessThanOrEqual(550 + 1e-9);
  });

  test("handles null and zero-size bounds at zoom = 1", () => {
    expect(computeFitToViewCamera(null, 800, 600)).toEqual({
      x: 400,
      y: 300,
      zoom: 1,
    });
    expect(
      computeFitToViewCamera({ minX: 0, minY: 0, maxX: 0, maxY: 0 }, 1000, 500),
    ).toEqual({
      x: 500,
      y: 250,
      zoom: 1,
    });
  });

  test("clamps zoom to [DEFAULT_MIN_ZOOM, DEFAULT_MAX_ZOOM] and clamps tiny viewports", () => {
    const huge = { minX: -100_000, minY: -100_000, maxX: 100_000, maxY: 100_000 };
    expect(computeFitToViewCamera(huge, 800, 600).zoom).toBe(DEFAULT_MIN_ZOOM);

    const tiny = { minX: -0.5, minY: -0.5, maxX: 0.5, maxY: 0.5 };
    expect(computeFitToViewCamera(tiny, 800, 600).zoom).toBe(DEFAULT_MAX_ZOOM);

    const smallViewport = computeFitToViewCamera(
      { minX: -100, minY: -100, maxX: 100, maxY: 100 },
      0,
      0,
      48,
    );
    expect(Number.isFinite(smallViewport.zoom)).toBe(true);
    expect(smallViewport.zoom).toBeGreaterThanOrEqual(DEFAULT_MIN_ZOOM);
    expect(smallViewport.zoom).toBeLessThanOrEqual(DEFAULT_MAX_ZOOM);
  });
});

describe("camera - computeMeshVertexBounds", () => {
  test("returns null for empty mesh and exact AABB for meshes with vertices", () => {
    const mesh = new HalfEdgeMesh();
    expect(computeMeshVertexBounds(mesh)).toBeNull();

    mesh.addVertex({ x: 10, y: -20 });
    expect(computeMeshVertexBounds(mesh)).toEqual({
      minX: 10,
      minY: -20,
      maxX: 10,
      maxY: -20,
    });

    mesh.addVertex({ x: -35, y: 45 });
    mesh.addVertex({ x: 80, y: 5 });
    expect(computeMeshVertexBounds(mesh)).toEqual({
      minX: -35,
      minY: -20,
      maxX: 80,
      maxY: 45,
    });
  });
});

describe("camera - computeFitBounds", () => {
  test("fits the knot bounds, or the staged Coons Patch while one is staged", () => {
    const derived = { bounds: { minX: 500, minY: 500, maxX: 600, maxY: 600 }, mesh: new HalfEdgeMesh() };
    expect(computeFitBounds(derived, null)).toEqual(derived.bounds);
    expect(computeFitBounds(derived, createCoonsDraft("rectangle", 4, 4))).toEqual({
      minX: -200,
      minY: -150,
      maxX: 200,
      maxY: 150,
    });
  });

  test("fits the knot together with a staged stamp", () => {
    const source = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 }));
    const draft: StampDraftState = {
      source,
      placement: { position: { x: 0, y: 0 }, rotationDeg: 90, scale: 2, mirrored: false },
      drag: null,
    };
    const derived = { bounds: { minX: 50, minY: -20, maxX: 600, maxY: 60 }, mesh: new HalfEdgeMesh() };
    expect(computeFitBounds(derived, null, draft)).toEqual({ minX: -100, minY: -100, maxX: 600, maxY: 100 });
    expect(computeFitBounds({ ...derived, bounds: null }, null, draft)).toEqual({
      minX: -100,
      minY: -100,
      maxX: 100,
      maxY: 100,
    });
  });

  test("falls back to the mesh vertices when the knot has no bounds", () => {
    const mesh = new HalfEdgeMesh();
    mesh.addVertex({ x: 3, y: 4 });
    expect(computeFitBounds({ bounds: null, mesh }, null)).toEqual({ minX: 3, minY: 4, maxX: 3, maxY: 4 });
  });
});
