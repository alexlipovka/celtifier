import { describe, expect, test } from "bun:test";
import { buildStrandCurves } from "../../curves/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { DEFAULT_PROJECT_STYLE, DEFAULT_RIBBON_STROKE_STYLE } from "../../style/index.ts";
import {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
} from "../index.ts";

function styledMesh() {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
  const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
  const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
  const cornerVertex = mesh.getVertices().find((v) => Math.abs(v.x) < 1e-6 && Math.abs(v.y) < 1e-6)!;
  mesh.setEdgeState(interior.id, "wall");
  mesh.setEdgeCornerStyle(interior.id, "pinched");
  mesh.setEdgeCornerStyle(boundary.id, "arc");
  mesh.setVertexCornerStyle(cornerVertex.id, "bevel");
  return { mesh, interiorId: interior.id, boundaryId: boundary.id, cornerVertexId: cornerVertex.id };
}

/** A v1 document (1x2 grid, interior edge set to wall). */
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
  test("persists corner overrides, vertex corner overrides, ribbon stroke style and project style through a lossless round-trip", () => {
    const { mesh, interiorId, boundaryId, cornerVertexId } = styledMesh();
    const [ia, ib] = mesh.getEdgeEndpoints(interiorId);
    const [ba, bb] = mesh.getEdgeEndpoints(boundaryId);

    const ribbonStroke = {
      ribbonStyle: "outlined" as const,
      outlineWidth: 2,
      outlineColor: "#000000",
      cornerJoin: "miter" as const,
    };
    const style = {
      colorMode: "palette" as const,
      paletteId: "celtic" as const,
      strandColors: { "0": "#ff0000" },
      inkColor: null,
      backgroundColor: "#fdf6e3",
    };
    const project = meshToProjectData(
      mesh,
      { cornerStyle: "round", vertexCornerStyle: "sharp" },
      undefined,
      { ribbonStroke, style },
    );

    expect(PROJECT_SCHEMA_VERSION).toBe(2);
    expect(project.version).toBe(2);
    expect(project.ribbon.vertexCornerStyle).toBe("sharp");
    expect(project.ribbonStroke).toEqual({ ...DEFAULT_RIBBON_STROKE_STYLE, ...ribbonStroke });
    expect(project.style).toEqual(style);
    expect(project.cornerOverrides).toHaveLength(2);
    expect(project.cornerOverrides).toContainEqual({ vertices: [ia.id, ib.id], cornerStyle: "pinched" });
    expect(project.cornerOverrides).toContainEqual({ vertices: [ba.id, bb.id], cornerStyle: "arc" });
    expect(project.vertexCornerOverrides).toEqual([{ vertexId: cornerVertexId, cornerStyle: "bevel" }]);

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);

    const restoredMesh = projectDataToMesh(restored);
    expect(restoredMesh.getEdgeCornerStyle(restoredMesh.findEdgeBetween(ia.id, ib.id)!.id)).toBe("pinched");
    expect(restoredMesh.getEdgeCornerStyle(restoredMesh.findEdgeBetween(ba.id, bb.id)!.id)).toBe("arc");
    expect(restoredMesh.getVertexCornerStyle(cornerVertexId)).toBe("bevel");
    expect(buildStrandCurves(restoredMesh, solveKnot(restoredMesh), restored.ribbon)).toEqual(
      buildStrandCurves(mesh, solveKnot(mesh), project.ribbon),
    );
  });

  test("round-trips interlaced ribbon stroke style with doubleGapRatio and cornerJoin", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const project = meshToProjectData(mesh, undefined, undefined, {
      ribbonStroke: {
        ribbonStyle: "interlaced",
        doubleGapRatio: 0.35,
        cornerJoin: "miter",
      },
    });
    expect(project.ribbonStroke.ribbonStyle).toBe("interlaced");
    expect(project.ribbonStroke.doubleGapRatio).toBe(0.35);
    expect(project.ribbonStroke.cornerJoin).toBe("miter");

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
  });

  test("defaults stroke style, style and overrides when not supplied", () => {
    const project = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1 }));
    expect(project.cornerOverrides).toEqual([]);
    expect(project.vertexCornerOverrides).toEqual([]);
    expect(project.ribbon.vertexCornerStyle).toBe("inherit");
    expect(project.ribbonStroke).toEqual(DEFAULT_RIBBON_STROKE_STYLE);
    expect(project.style).toEqual(DEFAULT_PROJECT_STYLE);
  });

  test("upgrades a version 1 document and older v2 documents missing new fields with defaults", () => {
    const upgraded = deserializeProject(V1_DOCUMENT);
    const v1 = JSON.parse(V1_DOCUMENT);

    expect(upgraded).toEqual({
      ...v1,
      version: 2,
      ribbon: {
        ...v1.ribbon,
        vertexCornerStyle: "inherit",
        earReach: 0.8,
        smoothing: 0,
        strandStyle: "curved",
        crossingAngleMode: "auto",
      },
      cornerOverrides: [],
      vertexCornerOverrides: [],
      ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
      style: DEFAULT_PROJECT_STYLE,
    });
    const mesh = projectDataToMesh(upgraded);
    expect(mesh.getEffectiveEdgeState(mesh.findEdgeBetween("v1", "v4")!.id)).toBe("wall");
    expect(deserializeProject(serializeProject(upgraded))).toEqual(upgraded);

    // A v2 document saved without the optional fields.
    const base = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 }));
    const { vertexCornerStyle: _vcs, smoothing: _smoothing, strandStyle: _strandStyle, ...oldRibbon } = base.ribbon;
    const { cornerJoin: _cj, ...oldStroke } = base.ribbonStroke;
    const { vertexCornerOverrides: _vco, ...oldBase } = base;
    const legacyV2 = { ...oldBase, ribbon: oldRibbon, ribbonStroke: oldStroke };
    const migratedV2 = deserializeProject(legacyV2);
    expect(migratedV2.ribbon.vertexCornerStyle).toBe("inherit");
    expect(migratedV2.ribbon.smoothing).toBe(0);
    expect(migratedV2.ribbon.strandStyle).toBe("curved");
    expect(migratedV2.ribbonStroke.cornerJoin).toBe("round");
    expect(migratedV2.vertexCornerOverrides).toEqual([]);
  });

  test("a project saved without a crossing angle mode loads as automatic and keeps its strand style", () => {
    const base = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 }));
    for (const strandStyle of ["curved", "straight"] as const) {
      const { crossingAngleMode: _mode, ...oldRibbon } = { ...base.ribbon, strandStyle, smoothing: 0.5 };
      expect(deserializeProject({ ...base, ribbon: oldRibbon }).ribbon).toEqual({ ...oldRibbon, crossingAngleMode: "auto" });
    }
  });

  test("rejects malformed v2 styling, invalid corner overrides, and invalid vertex corner overrides", () => {
    const { mesh, interiorId, cornerVertexId } = styledMesh();
    const base = meshToProjectData(mesh);
    const [ia, ib] = mesh.getEdgeEndpoints(interiorId);
    const crossMesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const crossBase = meshToProjectData(crossMesh);
    const crossPair = crossBase.edgeStates[0]!.vertices;
    const flatBoundaryVertexId = crossMesh
      .getVertices()
      .find((v) => !crossMesh.hasWallCornerAtVertex(v.id))!.id;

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
    expect(() =>
      deserializeProject({ ...base, cornerOverrides: [{ vertices: [ia.id, ib.id], cornerStyle: "arc" }] }),
    ).toThrow(/boundary/i);

    expect(() =>
      deserializeProject({ ...base, ribbon: { ...base.ribbon, vertexCornerStyle: null } }),
    ).toThrow(/vertexCornerStyle/);
    expect(() =>
      deserializeProject({ ...base, ribbon: { ...base.ribbon, vertexCornerStyle: "arc" } }),
    ).toThrow(/vertexCornerStyle/);
    for (const smoothing of [null, 2, "0.5"]) {
      expect(() => deserializeProject({ ...base, ribbon: { ...base.ribbon, smoothing } })).toThrow(/smoothing/);
    }
    for (const strandStyle of [null, "arabic"]) {
      expect(() => deserializeProject({ ...base, ribbon: { ...base.ribbon, strandStyle } })).toThrow(/strandStyle/);
    }
    for (const crossingAngleMode of [null, "fixed"]) {
      expect(() => deserializeProject({ ...base, ribbon: { ...base.ribbon, crossingAngleMode } })).toThrow(/crossingAngleMode/);
    }
    expect(() =>
      deserializeProject({ ...base, ribbonStroke: { ...base.ribbonStroke, cornerJoin: null } }),
    ).toThrow(/cornerJoin/);
    expect(() =>
      deserializeProject({ ...base, ribbonStroke: { ...base.ribbonStroke, cornerJoin: "notched" } }),
    ).toThrow(/cornerJoin/);

    expect(() => deserializeProject({ ...base, vertexCornerOverrides: null })).toThrow(/vertexCornerOverrides/);
    expect(() =>
      deserializeProject({ ...base, vertexCornerOverrides: [{ vertexId: "missing", cornerStyle: "bevel" }] }),
    ).toThrow(/unknown vertex/);
    expect(() =>
      deserializeProject({
        ...base,
        vertexCornerOverrides: [
          { vertexId: cornerVertexId, cornerStyle: "bevel" },
          { vertexId: cornerVertexId, cornerStyle: "sharp" },
        ],
      }),
    ).toThrow(/Duplicate vertexCornerOverrides/);
    expect(() =>
      deserializeProject({
        ...base,
        vertexCornerOverrides: [{ vertexId: cornerVertexId, cornerStyle: "inherit" }],
      }),
    ).toThrow(/cornerStyle/);
    expect(() =>
      deserializeProject({
        ...crossBase,
        vertexCornerOverrides: [{ vertexId: flatBoundaryVertexId, cornerStyle: "bevel" }],
      }),
    ).toThrow(/wall/);
  });

  test("preserves v2 byte-identity when chirality is omitted, round-trips 'right', and normalizes explicit 'left'", () => {
    // 1. Existing v2 JSON without chirality loads with "left" and re-serializes byte-identically
    const plainMesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const plainProject = meshToProjectData(plainMesh);
    const plainJson = serializeProject(plainProject);
    expect(plainJson).not.toContain("chirality");
    expect(serializeProject(deserializeProject(plainJson))).toBe(plainJson);
    const plainRestoredMesh = projectDataToMesh(deserializeProject(plainJson));
    const plainInterior = plainRestoredMesh.getEdges().find((e) => !plainRestoredMesh.isBoundaryEdge(e.id))!;
    expect(plainRestoredMesh.getEdgeChirality(plainInterior.id)).toBe("left");

    // 2. "right" chirality round-trips losslessly while "left" edges omit chirality
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const flipped = interior[0]!;
    const keptLeft = interior[1]!;
    mesh.setEdgeChirality(flipped.id, "right");

    const project = meshToProjectData(mesh);
    const [fa, fb] = mesh.getEdgeEndpoints(flipped.id);
    const [la, lb] = mesh.getEdgeEndpoints(keptLeft.id);
    const flippedEntry = project.edgeStates.find(
      (es) =>
        (es.vertices[0] === fa.id && es.vertices[1] === fb.id) ||
        (es.vertices[0] === fb.id && es.vertices[1] === fa.id),
    )!;
    const leftEntry = project.edgeStates.find(
      (es) =>
        (es.vertices[0] === la.id && es.vertices[1] === lb.id) ||
        (es.vertices[0] === lb.id && es.vertices[1] === la.id),
    )!;
    expect(flippedEntry.chirality).toBe("right");
    expect("chirality" in leftEntry).toBe(false);

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
    const restoredMesh = projectDataToMesh(restored);
    expect(restoredMesh.getEdgeChirality(restoredMesh.findEdgeBetween(fa.id, fb.id)!.id)).toBe("right");
    expect(restoredMesh.getEdgeChirality(restoredMesh.findEdgeBetween(la.id, lb.id)!.id)).toBe("left");
    expect(solveKnot(restoredMesh)).toEqual(solveKnot(mesh));

    // 3. Explicit "left" loads cleanly and omits chirality on re-serialization
    const withExplicitLeft = {
      ...plainProject,
      edgeStates: plainProject.edgeStates.map((es) => ({ ...es, chirality: "left" as const })),
    };
    const normalized = deserializeProject(withExplicitLeft);
    expect("chirality" in normalized.edgeStates[0]!).toBe(false);
    expect(serializeProject(normalized)).toBe(plainJson);
  });

  test("rejects invalid chirality values and chirality on non-cross edges", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const base = meshToProjectData(mesh);
    const pair = base.edgeStates[0]!.vertices;

    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: pair, state: "cross", chirality: "up" }],
      }),
    ).toThrow(/chirality/i);

    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: pair, state: "cross", chirality: null }],
      }),
    ).toThrow(/chirality/i);

    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: pair, state: "wall", chirality: "right" }],
      }),
    ).toThrow(/cross/i);

    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: pair, state: "straight", chirality: "left" }],
      }),
    ).toThrow(/cross/i);
  });

  test("seams round-trip in any edge state, and files without them load and save unchanged", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const plainJson = serializeProject(meshToProjectData(mesh));
    expect(plainJson).not.toContain("seam");
    expect(serializeProject(deserializeProject(plainJson))).toBe(plainJson);

    const [wall, cross] = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(wall!.id, "wall");
    mesh.setEdgeSeam(wall!.id, true);
    mesh.setEdgeChirality(cross!.id, "right");
    mesh.setEdgeSeam(cross!.id, true);

    const project = meshToProjectData(mesh);
    expect(project.version).toBe(2);
    expect(project.edgeStates.filter((e) => e.seam)).toHaveLength(2);
    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
    expect(meshToProjectData(projectDataToMesh(restored))).toEqual(project);
  });

  test("an explicit false seam is omitted and a non-boolean one is rejected", () => {
    const base = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 }));
    const withSeam = (seam: unknown) => ({ ...base, edgeStates: base.edgeStates.map((e) => ({ ...e, seam })) });
    expect(deserializeProject(withSeam(false))).toEqual(base);
    for (const bad of ["true", 1, null]) {
      expect(() => deserializeProject(withSeam(bad))).toThrow(/edgeStates\[0\]\.seam/);
    }
  });

  test("boundary cuts and endCap round-trip in schema v2 and reject invalid combinations", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const plainJson = serializeProject(meshToProjectData(mesh));
    expect(deserializeProject(plainJson).ribbonStroke.endCap).toBe("flat");

    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(boundary.id, true);
    const [b0, b1] = mesh.getEdgeEndpoints(boundary.id);
    const [i0, i1] = mesh.getEdgeEndpoints(interior.id);

    const project = meshToProjectData(mesh, undefined, undefined, {
      ribbonStroke: { endCap: "round" },
    });
    expect(project.ribbonStroke.endCap).toBe("round");
    expect(project.edgeStates.filter((e) => e.cut)).toHaveLength(1);

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
    const restoredMesh = projectDataToMesh(restored);
    expect(restoredMesh.isEdgeCut(restoredMesh.findEdgeBetween(b0.id, b1.id)!.id)).toBe(true);

    expect(() =>
      deserializeProject({
        ...project,
        edgeStates: [{ vertices: [b0.id, b1.id], state: "cross", cut: true }],
      }),
    ).toThrow(/cut/);
    expect(() =>
      deserializeProject({
        ...project,
        edgeStates: [{ vertices: [b0.id, b1.id], state: "wall", seam: true, cut: true }],
      }),
    ).toThrow(/cut/);
    expect(() =>
      deserializeProject({
        ...project,
        edgeStates: [{ vertices: [i0.id, i1.id], state: "wall", cut: true }],
      }),
    ).toThrow(/cut=true/);
    expect(() =>
      deserializeProject({
        ...project,
        cornerOverrides: [{ vertices: [b0.id, b1.id], cornerStyle: "pike" }],
      }),
    ).toThrow(/cut/);
  });
});
