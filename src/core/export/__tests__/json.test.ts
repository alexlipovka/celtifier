import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { buildKnotGeometry } from "../../ribbon/index.ts";
import {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  exportToSvg,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
} from "../index.ts";
import type { ProjectGeneratorMetadata } from "../index.ts";

describe("versioned JSON project serialization", () => {
  test("lossless round-trip preserves vertices, faces, interior edge states, generator metadata, and ribbon params", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBe(4);
    mesh.setEdgeState(interiorEdges[0]!.id, "wall");
    mesh.setEdgeState(interiorEdges[1]!.id, "straight");

    // Move center vertex slightly to ensure deformed coords round-trip exactly
    const centerVertex = mesh.getVertices().find((v) => Math.abs(v.x - 100) < 1e-6 && Math.abs(v.y - 100) < 1e-6)!;
    mesh.moveVertex(centerVertex.id, { x: 112.5, y: 94.25 });

    const ribbon = {
      ribbonWidth: 12,
      crossingGap: 5,
      weaveAngleDeg: 40,
      tension: 0.6,
      cornerStyle: "pike" as const,
      vertexCornerStyle: "catsEar" as const,
      earReach: 0.65,
      smoothing: 0.35,
      strandStyle: "straight" as const,
      crossingAngleMode: "manual" as const,
    };
    const generator: ProjectGeneratorMetadata = {
      kind: "matrix",
      options: { rows: 2, cols: 2, width: 200, height: 200, margin: 0 },
    };

    const project = meshToProjectData(mesh, ribbon, generator);
    expect(project.version).toBe(PROJECT_SCHEMA_VERSION);
    expect(project.version).toBe(2);
    expect(project.vertices).toHaveLength(mesh.getVertices().length);
    expect(project.faces).toHaveLength(mesh.getFaces().length);
    expect(project.edgeStates).toHaveLength(4);
    expect(project.ribbon).toEqual(ribbon);
    expect(project.generator).toEqual(generator);

    const json = serializeProject(project);
    const restored = deserializeProject(json);
    expect(restored).toEqual(project);

    const restoredMesh = projectDataToMesh(restored);
    expect(restoredMesh.getVertices().map((v) => ({ id: v.id, x: v.x, y: v.y }))).toEqual(
      mesh.getVertices().map((v) => ({ id: v.id, x: v.x, y: v.y })),
    );
    expect(
      restoredMesh.getFaces().map((f) => ({
        id: f.id,
        vertexIds: restoredMesh.getFaceVertices(f.id).map((v) => v.id),
      })),
    ).toEqual(
      mesh.getFaces().map((f) => ({
        id: f.id,
        vertexIds: mesh.getFaceVertices(f.id).map((v) => v.id),
      })),
    );

    for (const entry of project.edgeStates) {
      const e = restoredMesh.findEdgeBetween(entry.vertices[0], entry.vertices[1]);
      expect(e).not.toBeNull();
      expect(restoredMesh.getEffectiveEdgeState(e!.id)).toBe(entry.state);
    }

    const origTopo = solveKnot(mesh);
    const restTopo = solveKnot(restoredMesh);
    expect(restTopo).toEqual(origTopo);

    const origSvg = exportToSvg(buildKnotGeometry(mesh, origTopo, ribbon));
    const restSvg = exportToSvg(buildKnotGeometry(restoredMesh, restTopo, restored.ribbon));
    expect(restSvg).toBe(origSvg);
  });

  test("strictly rejects malformed JSON, unsupported versions, non-finite coords, invalid edge states, and concave/bowtie faces", () => {
    const validMesh = generateMatrixMesh({ rows: 1, cols: 2, width: 100, height: 50, margin: 0 });
    const base = meshToProjectData(validMesh);

    // Malformed JSON string & non-object roots
    expect(() => deserializeProject("{bad json")).toThrow(/Invalid project JSON/);
    expect(() => deserializeProject("null")).toThrow();
    expect(() => deserializeProject([])).toThrow();

    // Unsupported or missing version
    expect(() => deserializeProject({ ...base, version: 3 })).toThrow(/version/i);
    expect(() => deserializeProject({ ...base, version: 0 })).toThrow(/version/i);
    expect(() => deserializeProject({ ...base, version: "1" })).toThrow(/version/i);

    // Non-finite coords (object input and NaN/Infinity)
    expect(() =>
      deserializeProject({
        ...base,
        vertices: [{ id: "v0", x: Number.NaN, y: 0 }, ...base.vertices.slice(1)],
      }),
    ).toThrow(/finite/);
    expect(() =>
      deserializeProject({
        ...base,
        vertices: [{ id: "v0", x: 0, y: Number.POSITIVE_INFINITY }, ...base.vertices.slice(1)],
      }),
    ).toThrow(/finite/);

    // Duplicate vertex / face IDs and unknown vertex references
    expect(() =>
      deserializeProject({
        ...base,
        vertices: [...base.vertices, { id: base.vertices[0]!.id, x: 999, y: 999 }],
      }),
    ).toThrow(/Duplicate vertex/);
    expect(() =>
      deserializeProject({
        ...base,
        faces: [{ id: "f0", vertexIds: ["v0", "v1", "missing"] }],
      }),
    ).toThrow(/unknown vertex/i);

    // Invalid edge state value, duplicate edge pair, non-existent edge, and boundary edge
    const interiorPair = base.edgeStates[0]!.vertices;
    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: interiorPair, state: "diagonal" }],
      }),
    ).toThrow(/Invalid edge state/);
    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [
          { vertices: interiorPair, state: "wall" },
          { vertices: [interiorPair[1], interiorPair[0]], state: "cross" },
        ],
      }),
    ).toThrow(/Duplicate edgeStates/);
    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: [base.vertices[0]!.id, base.vertices[5]!.id], state: "wall" }],
      }),
    ).toThrow(/non-existent mesh edge/);
    expect(() =>
      deserializeProject({
        ...base,
        edgeStates: [{ vertices: [base.vertices[0]!.id, base.vertices[1]!.id], state: "wall" }],
      }),
    ).toThrow(/boundary edge/);

    // Invalid ribbon params (out-of-range, null, wrong types, missing)
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: { ...base.ribbon, ribbonWidth: -5 },
      }),
    ).toThrow(/ribbonWidth/);
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: { ...base.ribbon, ribbonWidth: null },
      }),
    ).toThrow(/ribbonWidth/);
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: { ...base.ribbon, cornerStyle: null },
      }),
    ).toThrow(/cornerStyle/);
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: { ...base.ribbon, crossingGap: true },
      }),
    ).toThrow(/crossingGap/);
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: { ...base.ribbon, cornerStyle: 123 },
      }),
    ).toThrow(/cornerStyle/);
    const { tension: _omitTension, ...missingTension } = base.ribbon;
    expect(() =>
      deserializeProject({
        ...base,
        ribbon: missingTension,
      }),
    ).toThrow(/ribbon/);

    // Concave quad face rejected
    expect(() =>
      deserializeProject({
        version: 1,
        vertices: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 100, y: 0 },
          { id: "c", x: 20, y: 20 },
          { id: "d", x: 0, y: 100 },
        ],
        faces: [{ id: "f0", vertexIds: ["a", "b", "c", "d"] }],
        edgeStates: [],
        ribbon: base.ribbon,
      }),
    ).toThrow(/convex/i);

    // Bowtie self-intersecting quad face rejected
    expect(() =>
      deserializeProject({
        version: 1,
        vertices: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 100, y: 100 },
          { id: "c", x: 100, y: 0 },
          { id: "d", x: 0, y: 100 },
        ],
        faces: [{ id: "f0", vertexIds: ["a", "b", "c", "d"] }],
        edgeStates: [],
        ribbon: base.ribbon,
      }),
    ).toThrow(/convex/i);
  });
});
