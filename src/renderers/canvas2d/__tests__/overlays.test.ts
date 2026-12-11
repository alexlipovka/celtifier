import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, createCoonsPatchPreset, validateCoonsPatch } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import { resolveSymmetryConfig } from "../../../editor/tools/symmetry.ts";
import type { ExtrudeDraftState } from "../../../editor/transientStore.ts";
import {
  buildCoonsPreviewGeometry,
  getCoonsOverlayModel,
  getCornerOverrideMarkers,
  getExtrudePreview,
  getSnapMarkerSize,
  getSymmetryOverlayLines,
  getVertexCornerOverrideMarkers,
  getViewWorldBounds,
  shouldShowCornerIndicators,
} from "../overlays.ts";

function unitSquareMesh() {
  const mesh = new HalfEdgeMesh();
  const a = mesh.addVertex({ x: 0, y: 0 });
  const b = mesh.addVertex({ x: 10, y: 0 });
  const c = mesh.addVertex({ x: 10, y: 10 });
  const d = mesh.addVertex({ x: 0, y: 10 });
  mesh.addFace([a.id, b.id, c.id, d.id]);
  return { mesh, a, b, c, d };
}

function round(p: Vec2): Vec2 {
  return { x: Math.round(p.x * 1e6) / 1e6 + 0, y: Math.round(p.y * 1e6) / 1e6 + 0 };
}

describe("corner override indicators", () => {
  test("show with the mesh overlay, or in the Breakline Corner submode", () => {
    expect(shouldShowCornerIndicators({ showMeshOverlay: true, activeTool: "select", breaklineMode: "toggle" })).toBe(true);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "breakline", breaklineMode: "corner" })).toBe(true);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "breakline", breaklineMode: "wall" })).toBe(false);
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "draw", breaklineMode: "corner" })).toBe(false);
  });

  test("always show while the Vertex Corner tool is active", () => {
    expect(shouldShowCornerIndicators({ showMeshOverlay: false, activeTool: "vertexCorner", breaklineMode: "toggle" })).toBe(true);
  });

  test("one vertex marker per overridden vertex, at the vertex", () => {
    const { mesh, b } = unitSquareMesh();
    expect(getVertexCornerOverrideMarkers(mesh)).toEqual([]);
    mesh.setVertexCornerStyle(b.id, "bevel");
    expect(getVertexCornerOverrideMarkers(mesh)).toEqual([{ vertexId: b.id, cornerStyle: "bevel", position: { x: 10, y: 0 } }]);
  });

  test("one marker per overridden edge, at its midpoint", () => {
    const { mesh, a, b } = unitSquareMesh();
    expect(getCornerOverrideMarkers(mesh)).toEqual([]);
    const edge = mesh.findEdgeBetween(a.id, b.id)!;
    mesh.setEdgeCornerStyle(edge.id, "pike");
    expect(getCornerOverrideMarkers(mesh)).toEqual([
      { edgeId: edge.id, cornerStyle: "pike", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, mid: { x: 5, y: 0 } },
    ]);
  });
});

describe("snap markers", () => {
  test("grow for a finger so they show around it, and stay small for mouse and pen", () => {
    const mouse = getSnapMarkerSize("mouse");
    expect(getSnapMarkerSize("pen")).toEqual(mouse);
    const touch = getSnapMarkerSize("touch");
    expect(touch.ringRadiusPx).toBeGreaterThanOrEqual(22);
    expect(touch.crossArmPx).toBeGreaterThanOrEqual(20);
    expect(touch.lineWidthPx).toBeGreaterThan(mouse.lineWidthPx);
  });
});

describe("symmetry overlay", () => {
  const bounds = getViewWorldBounds({ x: 100, y: 50, zoom: 2 }, 400, 300);

  test("view bounds are the visible world rectangle", () => {
    expect(bounds).toEqual({ minX: -50, minY: -25, maxX: 150, maxY: 125 });
  });

  test("off draws nothing", () => {
    expect(getSymmetryOverlayLines(resolveSymmetryConfig(), bounds)).toEqual([]);
  });

  test("a mirror axis is a full line through the origin that covers the view", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "d1", angleDeg: 90, origin: { x: 10, y: 0 } }), bounds);
    expect(lines.length).toBe(1);
    const [line] = lines;
    expect(line!.kind).toBe("mirror");
    expect(round(line!.from).x).toBe(10);
    expect(round(line!.to).x).toBe(10);
    expect(Math.min(line!.from.y, line!.to.y)).toBeLessThanOrEqual(-25);
    expect(Math.max(line!.from.y, line!.to.y)).toBeGreaterThanOrEqual(125);
  });

  test("cn draws n rays starting at the center", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "cn", order: 4 }), bounds);
    expect(lines.map((l) => l.kind)).toEqual(["ray", "ray", "ray", "ray"]);
    for (const l of lines) {
      expect(l.from).toEqual({ x: 0, y: 0 });
    }
    // Second ray at 90 degrees points down (+y) and leaves the view.
    expect(round(lines[1]!.to).x).toBe(0);
    expect(lines[1]!.to.y).toBeGreaterThanOrEqual(125);
  });

  test("dn draws n mirror axes", () => {
    const lines = getSymmetryOverlayLines(resolveSymmetryConfig({ mode: "dn", order: 3 }), bounds);
    expect(lines.map((l) => l.kind)).toEqual(["mirror", "mirror", "mirror"]);
  });
});

describe("extrude preview", () => {
  const OFF = resolveSymmetryConfig({ mode: "off" });
  function draft(patch: Partial<ExtrudeDraftState>, ids: { v0: string; v1: string; edge: string }): ExtrudeDraftState {
    return {
      edgeId: ids.edge,
      v0Id: ids.v0,
      v1Id: ids.v1,
      anchor: { x: 5, y: 0 },
      offset: { x: 0, y: -10 },
      normalLocked: false,
      p0: { x: 0, y: -10 },
      p1: { x: 10, y: -10 },
      weldV0Id: null,
      weldV1Id: null,
      valid: true,
      error: null,
      ...patch,
    };
  }

  test("a valid draft gives the quad [v0, v1, p1, p0] and rings on welded corners", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    expect(getExtrudePreview(mesh, draft({ weldV1Id: "vX" }, ids), OFF)).toEqual({
      quad: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: -10 }, { x: 0, y: -10 }],
      copies: [],
      valid: true,
      weldPoints: [{ x: 10, y: -10 }],
    });
  });

  test("previews the symmetric copies of the quad", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    const mirrorX0 = resolveSymmetryConfig({ mode: "d1", angleDeg: 90 });
    const preview = getExtrudePreview(mesh, draft({}, ids), mirrorX0)!;
    expect(preview.copies.map((quad) => quad.map(round))).toEqual([
      [{ x: 0, y: 0 }, { x: -10, y: 0 }, { x: -10, y: -10 }, { x: 0, y: -10 }],
    ]);
  });

  test("an invalid draft is flagged, and a zero-offset draft draws nothing", () => {
    const { mesh, a, b } = unitSquareMesh();
    const ids = { v0: a.id, v1: b.id, edge: mesh.findEdgeBetween(a.id, b.id)!.id };
    expect(getExtrudePreview(mesh, draft({ valid: false, error: "overlap" }, ids), OFF)!.valid).toBe(false);
    expect(getExtrudePreview(mesh, draft({ valid: false, error: null }, ids), OFF)).toBeNull();
  });
});

describe("Coons staging overlay", () => {
  const controls = createCoonsPatchPreset("rectangle", { width: 20, height: 10 });

  test("grid polylines cover every row and column line of the preview", () => {
    const model = getCoonsOverlayModel(validateCoonsPatch({ rows: 1, cols: 2, controls }), controls);
    // (rows + 1) row lines + (cols + 1) column lines
    expect(model.gridLines.length).toBe(2 + 3);
    expect(model.gridLines[0]!.map(round)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]);
    expect(model.invalidCells).toEqual([]);
  });

  test("tethers join each corner to its two tangent handles", () => {
    const model = getCoonsOverlayModel(validateCoonsPatch({ rows: 1, cols: 1, controls }), controls);
    expect(model.tethers.length).toBe(8);
    expect(model.tethers).toContainEqual([controls.corners[0], controls.handles.top[0]]);
    expect(model.tethers).toContainEqual([controls.corners[1], controls.handles.top[1]]);
    expect(model.tethers).toContainEqual([controls.corners[3], controls.handles.left[1]]);
    expect(model.tethers).toContainEqual([controls.corners[2], controls.handles.bottom[1]]);
  });

  test("a valid draft previews its knot ribbons, an invalid one has none", () => {
    const ribbon = { ribbonWidth: 4, crossingGap: 1 };
    const geometry = buildCoonsPreviewGeometry({ rows: 2, cols: 2, controls }, ribbon);
    expect(geometry).not.toBeNull();
    // A 2x2 all-cross grid weaves gcd(2, 2) = 2 strands with 4 interior crossings.
    expect(geometry!.strands.length).toBe(2);
    expect(geometry!.bridges.length).toBe(4);
    expect(geometry!.params.ribbonWidth).toBe(4);

    const pinched = {
      ...controls,
      corners: [controls.corners[0], controls.corners[1], controls.corners[3], controls.corners[2]] as typeof controls.corners,
    };
    expect(buildCoonsPreviewGeometry({ rows: 1, cols: 1, controls: pinched }, ribbon)).toBeNull();
  });

  test("invalid cells become quads of the grid points", () => {
    const pinched = {
      ...controls,
      corners: [controls.corners[0], controls.corners[1], controls.corners[3], controls.corners[2]] as typeof controls.corners,
    };
    const validation = validateCoonsPatch({ rows: 1, cols: 1, controls: pinched });
    expect(validation.invalidCells.length).toBeGreaterThan(0);
    const model = getCoonsOverlayModel(validation, pinched);
    const p = validation.points;
    expect(model.invalidCells[0]).toEqual([p[0]![0]!, p[0]![1]!, p[1]![1]!, p[1]![0]!]);
  });
});
