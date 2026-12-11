import { describe, expect, test } from "bun:test";
import { buildStrandCurves } from "../curves/index.ts";
import { generateMatrixMesh } from "../generators/index.ts";
import { solveKnot } from "../knot/index.ts";
import { DEFAULT_PROJECT_STYLE, DEFAULT_RIBBON_STROKE_STYLE } from "../style/index.ts";
import {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
} from "./index.ts";

function styledMesh() {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
  const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
  const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
  mesh.setEdgeState(interior.id, "wall");
  mesh.setEdgeCornerStyle(interior.id, "pinched");
  mesh.setEdgeCornerStyle(boundary.id, "sharp");
  return { mesh, interiorId: interior.id, boundaryId: boundary.id };
}

/** A version-1 document exactly as Phase 2 wrote it (1x2 grid, interior edge set to wall). */
const V1_DOCUMENT = JSON.stringify({
  version: 1,
  vertices: [
    { id: "v0", x: 0, y: 0 },
    { id: "v1", x: 100, y: 0 },
    { id: "v2", x: 200, y: 0 },
    { id: "v3", x: 0, y: 100 },
    { id: "v4", x: 100, y: 100 },
    { id: "v5", x: 200, y: 100 },
  ],
  faces: [
    { id: "f0", vertexIds: ["v0", "v1", "v4", "v3"] },
    { id: "f1", vertexIds: ["v1", "v2", "v5", "v4"] },
  ],
  edgeStates: [{ vertices: ["v1", "v4"], state: "wall" }],
  ribbon: { ribbonWidth: 12, crossingGap: 5, weaveAngleDeg: 40, tension: 0.6, cornerStyle: "pike" },
  generator: { kind: "matrix", options: { rows: 1, cols: 2 } },
});

describe("project schema v2", () => {
  test("persists corner overrides, ribbon stroke style and project style through a lossless round-trip", () => {
    const { mesh, interiorId, boundaryId } = styledMesh();
    const [ia, ib] = mesh.getEdgeEndpoints(interiorId);
    const [ba, bb] = mesh.getEdgeEndpoints(boundaryId);

    const ribbonStroke = { ribbonStyle: "outlined" as const, outlineWidth: 2, outlineColor: "#000000" };
    const style = {
      colorMode: "palette" as const,
      paletteId: "celtic" as const,
      strandColors: { "0": "#ff0000" },
      inkColor: null,
      backgroundColor: "#fdf6e3",
    };
    const project = meshToProjectData(mesh, { cornerStyle: "round" }, undefined, { ribbonStroke, style });

    expect(PROJECT_SCHEMA_VERSION).toBe(2);
    expect(project.version).toBe(2);
    expect(project.ribbonStroke).toEqual({ ...DEFAULT_RIBBON_STROKE_STYLE, ...ribbonStroke });
    expect(project.style).toEqual(style);
    expect(project.cornerOverrides).toHaveLength(2);
    expect(project.cornerOverrides).toContainEqual({ vertices: [ia.id, ib.id], cornerStyle: "pinched" });
    expect(project.cornerOverrides).toContainEqual({ vertices: [ba.id, bb.id], cornerStyle: "sharp" });

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);

    const restoredMesh = projectDataToMesh(restored);
    expect(restoredMesh.getEdgeCornerStyle(restoredMesh.findEdgeBetween(ia.id, ib.id)!.id)).toBe("pinched");
    expect(restoredMesh.getEdgeCornerStyle(restoredMesh.findEdgeBetween(ba.id, bb.id)!.id)).toBe("sharp");
    expect(buildStrandCurves(restoredMesh, solveKnot(restoredMesh), restored.ribbon)).toEqual(
      buildStrandCurves(mesh, solveKnot(mesh), project.ribbon),
    );
  });

  test("defaults stroke style, style and overrides when not supplied", () => {
    const project = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1 }));
    expect(project.cornerOverrides).toEqual([]);
    expect(project.ribbonStroke).toEqual(DEFAULT_RIBBON_STROKE_STYLE);
    expect(project.style).toEqual(DEFAULT_PROJECT_STYLE);
  });

  test("upgrades a version 1 document losslessly with default styling", () => {
    const upgraded = deserializeProject(V1_DOCUMENT);
    const v1 = JSON.parse(V1_DOCUMENT);

    expect(upgraded).toEqual({
      ...v1,
      version: 2,
      cornerOverrides: [],
      ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
      style: DEFAULT_PROJECT_STYLE,
    });
    const mesh = projectDataToMesh(upgraded);
    expect(mesh.getEffectiveEdgeState(mesh.findEdgeBetween("v1", "v4")!.id)).toBe("wall");
    expect(deserializeProject(serializeProject(upgraded))).toEqual(upgraded);
  });

  test("rejects malformed v2 styling and invalid corner overrides", () => {
    const { mesh, interiorId } = styledMesh();
    const base = meshToProjectData(mesh);
    const [ia, ib] = mesh.getEdgeEndpoints(interiorId);
    const crossMesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const crossBase = meshToProjectData(crossMesh);
    const crossPair = crossBase.edgeStates[0]!.vertices;

    expect(() => deserializeProject({ ...base, version: 3 })).toThrow(/version/i);
    const { cornerOverrides: _c, ...noOverrides } = base;
    expect(() => deserializeProject(noOverrides)).toThrow(/cornerOverrides/);
    const { ribbonStroke: _r, ...noStroke } = base;
    expect(() => deserializeProject(noStroke)).toThrow(/ribbonStroke/);
    const { style: _s, ...noStyle } = base;
    expect(() => deserializeProject(noStyle)).toThrow(/style/);

    expect(() =>
      deserializeProject({ ...base, ribbonStroke: { ...base.ribbonStroke, ribbonStyle: "dashed" } }),
    ).toThrow(/ribbonStyle/);
    expect(() => deserializeProject({ ...base, style: { ...base.style, paletteId: "neon" } })).toThrow(/paletteId/);
    expect(() =>
      deserializeProject({ ...base, cornerOverrides: [{ vertices: [ia.id, ib.id], cornerStyle: "bevel" }] }),
    ).toThrow(/cornerStyle/);
    expect(() =>
      deserializeProject({
        ...base,
        cornerOverrides: [
          { vertices: [ia.id, ib.id], cornerStyle: "sharp" },
          { vertices: [ib.id, ia.id], cornerStyle: "pike" },
        ],
      }),
    ).toThrow(/Duplicate cornerOverrides/);
    expect(() =>
      deserializeProject({ ...crossBase, cornerOverrides: [{ vertices: crossPair, cornerStyle: "sharp" }] }),
    ).toThrow(/wall/);
    expect(() =>
      deserializeProject({ ...base, cornerOverrides: [{ vertices: ["v0", "missing"], cornerStyle: "sharp" }] }),
    ).toThrow(/unknown vertex/);
  });
});
