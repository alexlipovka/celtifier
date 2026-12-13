import { describe, expect, it } from "bun:test";
import { findTurnHalfEdge, generateMatrixMesh, meshToProjectData } from "../../core/index.ts";
import type { HalfEdgeMesh, ProjectData, ProjectTurnPosition, VertexPair } from "../../core/index.ts";
import { KnotPipeline } from "../pipeline.ts";

/** A 2x2 grid of 100-unit cells whose interior edges are all walls. */
function walledProject(): ProjectData {
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
  for (const edge of mesh.getEdges()) {
    mesh.setEdgeState(edge.id, "wall");
  }
  return meshToProjectData(mesh);
}

function interiorPair(project: ProjectData): VertexPair {
  return project.edgeStates[0]!.vertices;
}

function turnOf(mesh: HalfEdgeMesh, entry: Pick<ProjectTurnPosition, "vertices" | "side">) {
  return mesh.getTurnPosition(findTurnHalfEdge(mesh, entry)!.id);
}

function withTurns(project: ProjectData, turnPositions: readonly ProjectTurnPosition[]): ProjectData {
  return { ...project, turnPositions };
}

describe("KnotPipeline: moved turns", () => {
  it("moving a turn rebuilds the geometry on the cached mesh without solving the knot again", () => {
    const project = walledProject();
    const vertices = interiorPair(project);
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(project);

    const left = { vertices, side: "left", along: 0.2, inward: 0.3 } as const;
    const s2 = pipeline.evaluate(withTurns(project, [left]));
    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.meshVersion).toBe(s1.meshVersion);
    expect(s2.topology).toBe(s1.topology);
    expect(s2.invariants).toBe(s1.invariants);
    expect(s2.topologyVersion).toBe(s1.topologyVersion);
    expect(s2.geometryVersion).toBe(s1.geometryVersion + 1);
    expect(turnOf(s2.mesh, left)).toEqual({ along: 0.2, inward: 0.3 });
    expect(turnOf(s2.mesh, { vertices, side: "right" })).toBeUndefined();

    const right = { vertices, side: "right", along: -0.1, inward: 0.4 } as const;
    const s3 = pipeline.evaluate(withTurns(project, [{ ...left, along: 0.25 }, right]));
    expect(s3.topologyVersion).toBe(s1.topologyVersion);
    expect(s3.geometryVersion).toBe(s2.geometryVersion + 1);
    expect(turnOf(s3.mesh, left)).toEqual({ along: 0.25, inward: 0.3 });
    expect(turnOf(s3.mesh, right)).toEqual({ along: -0.1, inward: 0.4 });

    const s4 = pipeline.evaluate(withTurns(project, [right]));
    expect(s4.geometryVersion).toBe(s3.geometryVersion + 1);
    expect(turnOf(s4.mesh, left)).toBeUndefined();
    expect(turnOf(s4.mesh, right)).toEqual({ along: -0.1, inward: 0.4 });

    const s5 = pipeline.evaluate(project);
    expect(s5.topologyVersion).toBe(s1.topologyVersion);
    expect(turnOf(s5.mesh, right)).toBeUndefined();
  });

  it("the same turns listed again, or the other way round, change nothing", () => {
    const project = walledProject();
    const [a, b] = interiorPair(project);
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(withTurns(project, [{ vertices: [a, b], side: "left", along: 0.2, inward: 0.3 }]));

    const s2 = pipeline.evaluate(withTurns(project, [{ vertices: [b, a], side: "right", along: 0.2, inward: 0.3 }]));
    expect(s2.geometryVersion).toBe(s1.geometryVersion);
    expect(s2.geometry).toBe(s1.geometry);
    expect(turnOf(s2.mesh, { vertices: [a, b], side: "left" })).toEqual({ along: 0.2, inward: 0.3 });
  });

  it("a project loaded with moved turns has them on its mesh", () => {
    const project = walledProject();
    const entry = { vertices: interiorPair(project), side: "right", along: 0.2, inward: 0.3 } as const;
    const state = new KnotPipeline().evaluate(withTurns(project, [entry]));
    expect(turnOf(state.mesh, entry)).toEqual({ along: 0.2, inward: 0.3 });
  });

  it("a wall that becomes a crossing loses its moved turns, and they stay gone when it is a wall again", () => {
    const project = walledProject();
    const vertices = interiorPair(project);
    const entry = { vertices, side: "left", along: 0.2, inward: 0.3 } as const;
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(withTurns(project, [entry]));

    const withState = (state: "cross" | "wall"): ProjectData => ({
      ...project,
      edgeStates: project.edgeStates.map((e) => (e.vertices === vertices ? { ...e, state } : e)),
    });
    const s2 = pipeline.evaluate(withState("cross"));
    expect(s2.topologyVersion).toBe(s1.topologyVersion + 1);
    const s3 = pipeline.evaluate(withState("wall"));
    expect(turnOf(s3.mesh, entry)).toBeUndefined();
  });

  it("rejects bad moved turns and keeps the cached state", () => {
    const project = walledProject();
    const vertices = interiorPair(project);
    const entry = { vertices, side: "left", along: 0.2, inward: 0.3 } as const;
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(withTurns(project, [entry]));

    const boundary = project.vertices.map((v) => v.id).filter((id) => !project.edgeStates.some((e) => e.vertices.includes(id)));
    const crossed: ProjectData = {
      ...withTurns(project, [entry]),
      edgeStates: project.edgeStates.map((e) => (e.vertices === vertices ? { ...e, state: "cross" } : e)),
    };
    const bad: ProjectData[] = [
      withTurns(project, [entry, { ...entry, along: 0 }]),
      withTurns(project, [{ ...entry, inward: Number.NaN }]),
      withTurns(project, [{ ...entry, vertices: [boundary[0]!, boundary[1]!] }]),
      crossed,
    ];
    for (const project of bad) {
      expect(() => pipeline.evaluate(project)).toThrow();
      expect(turnOf(s1.mesh, entry)).toEqual({ along: 0.2, inward: 0.3 });
      expect(s1.mesh.getEffectiveEdgeState(s1.mesh.findEdgeBetween(...vertices)!.id)).toBe("wall");
    }
    const s2 = pipeline.evaluate(withTurns(project, [{ ...entry, along: 0.5 }]));
    expect(s2.topologyVersion).toBe(s1.topologyVersion);
    expect(turnOf(s2.mesh, entry)).toEqual({ along: 0.5, inward: 0.3 });
  });
});
