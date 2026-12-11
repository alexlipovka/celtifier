import { describe, expect, it } from "bun:test";
import {
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  PROJECT_SCHEMA_VERSION,
  generateMatrixMesh,
  meshToProjectData,
} from "../../core/index.ts";
import { KnotPipeline, createInitialProject, hitTestStrand } from "../pipeline.ts";

describe("createInitialProject", () => {
  it("creates a centered 3x4 matrix project with default ribbon params and 1 continuous strand", () => {
    const project = createInitialProject();

    expect(project.version).toBe(PROJECT_SCHEMA_VERSION);
    expect(project.vertices).toHaveLength(20);
    expect(project.faces).toHaveLength(12);
    expect(project.edgeStates).toHaveLength(17);
    expect(project.ribbon).toEqual(DEFAULT_RIBBON_PARAMS);
    expect(project.generator).toEqual({
      kind: "matrix",
      options: { rows: 3, cols: 4, width: 400, height: 300 },
    });

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of project.vertices) {
      minX = Math.min(minX, v.x);
      maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y);
      maxY = Math.max(maxY, v.y);
    }
    expect(minX).toBe(-200);
    expect(maxX).toBe(200);
    expect(minY).toBe(-150);
    expect(maxY).toBe(150);

    const pipeline = new KnotPipeline();
    const state = pipeline.evaluate(project);
    expect(state.topology.loopCount).toBe(1);
    expect(state.topology.strands).toHaveLength(1);
    expect(state.geometry.strands).toHaveLength(1);
    expect(state.strandPolylines).toHaveLength(1);
  });
});

describe("KnotPipeline", () => {
  it("evaluates initial project and returns exact cached state on same project ref", () => {
    const project = createInitialProject();
    const pipeline = new KnotPipeline();

    const s1 = pipeline.evaluate(project);
    expect(s1.project).toBe(project);
    expect(s1.meshVersion).toBe(1);
    expect(s1.topologyVersion).toBe(1);
    expect(s1.geometryVersion).toBe(1);
    expect(s1.bounds).not.toBeNull();
    expect(s1.strandPolylines[0]!.points.length).toBeGreaterThan(12);

    const s2 = pipeline.evaluate(project);
    expect(s2).toBe(s1);
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(1);
    expect(s2.geometryVersion).toBe(1);
  });

  it("handles empty projects with null bounds and empty polylines", () => {
    const emptyProject = {
      version: PROJECT_SCHEMA_VERSION,
      vertices: [],
      faces: [],
      edgeStates: [],
      cornerOverrides: [],
      ribbon: DEFAULT_RIBBON_PARAMS,
      ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
      style: DEFAULT_PROJECT_STYLE,
    };
    const pipeline = new KnotPipeline();
    const state = pipeline.evaluate(emptyProject);

    expect(state.topology.strands).toHaveLength(0);
    expect(state.geometry.strands).toHaveLength(0);
    expect(state.strandPolylines).toHaveLength(0);
    expect(state.bounds).toBeNull();
  });

  it("rebuilds only geometry when only ribbon parameters change", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);

    const p2 = {
      ...p1,
      ribbon: {
        ...p1.ribbon,
        ribbonWidth: p1.ribbon.ribbonWidth + 4,
        tension: 0.9,
        cornerStyle: "sharp" as const,
      },
    };
    const s2 = pipeline.evaluate(p2);

    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topology).toBe(s1.topology);
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(1);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.geometry).not.toBe(s1.geometry);
    expect(s2.geometry.params.cornerStyle).toBe("sharp");
    expect(s2.strandPolylines).not.toBe(s1.strandPolylines);
  });

  it("updates interior edge states in-place and re-solves topology without rebuilding mesh", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);
    expect(s1.topology.loopCount).toBe(1);

    // Toggle an interior edge (e.g. first entry in p1.edgeStates) to "wall"
    const targetEdge = p1.edgeStates[0]!;
    const p2 = {
      ...p1,
      edgeStates: p1.edgeStates.map((es, idx) =>
        idx === 0 ? { ...es, state: "wall" as const } : es,
      ),
    };
    const s2 = pipeline.evaluate(p2);

    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(2);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.topology.crossings.length).toBeLessThan(s1.topology.crossings.length);

    // Equivalent edgeStates (reversed pair order or omitted "cross") should not re-solve
    const p2Equivalent = {
      ...p2,
      edgeStates: [
        {
          vertices: [targetEdge.vertices[1], targetEdge.vertices[0]] as const,
          state: "wall" as const,
        },
      ],
    };
    const s2Eq = pipeline.evaluate(p2Equivalent);
    expect(s2Eq.meshVersion).toBe(1);
    expect(s2Eq.topologyVersion).toBe(2);
    expect(s2Eq.geometryVersion).toBe(2);

    // Resetting all interior edges back to "cross" via empty edgeStates restores 1 loop
    const p3 = {
      ...p2,
      edgeStates: [],
    };
    const s3 = pipeline.evaluate(p3);
    expect(s3.mesh).toBe(s1.mesh);
    expect(s3.meshVersion).toBe(1);
    expect(s3.topologyVersion).toBe(3);
    expect(s3.geometryVersion).toBe(3);
    expect(s3.topology.loopCount).toBe(1);
  });

  it("rejects invalid edgeStates targeting boundary edges without corrupting cached state", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);

    // v0-v1 is a boundary edge of the 3x4 grid
    const bad = {
      ...p1,
      edgeStates: [...p1.edgeStates, { vertices: ["v0", "v1"] as const, state: "wall" as const }],
    };
    expect(() => pipeline.evaluate(bad)).toThrow();

    // Subsequent valid evaluation still compares cleanly against s1
    const s2 = pipeline.evaluate({ ...p1, ribbon: { ...p1.ribbon, ribbonWidth: 16 } });
    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topologyVersion).toBe(1);
    expect(s2.geometryVersion).toBe(2);
  });

  it("updates vertex coords and crossing midpoints without rebuilding mesh or re-solving knot", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);
    const prevMidpoints = s1.topology.crossings.map((c) => ({ ...c.midpoint }));

    // Move interior vertex v6 from (-100, -50) to (-75, -25)
    const p2 = {
      ...p1,
      vertices: p1.vertices.map((v) => (v.id === "v6" ? { ...v, x: -75, y: -25 } : v)),
    };
    const s2 = pipeline.evaluate(p2);

    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(1);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.mesh.requireVertex("v6").x).toBe(-75);
    expect(s2.mesh.requireVertex("v6").y).toBe(-25);
    expect(s2.topology.strands).toBe(s1.topology.strands);

    // Crossing midpoints on s2 reflect moved vertex while s1 snapshot remains unchanged
    for (let i = 0; i < s2.topology.crossings.length; i++) {
      const c2 = s2.topology.crossings[i]!;
      expect(c2.midpoint).toEqual(s2.mesh.getEdgeMidpoint(c2.edgeId));
      expect(s1.topology.crossings[i]!.midpoint).toEqual(prevMidpoints[i]!);
    }
    const changedCrossings = s2.topology.crossings.filter(
      (c, i) =>
        c.midpoint.x !== prevMidpoints[i]!.x || c.midpoint.y !== prevMidpoints[i]!.y,
    );
    expect(changedCrossings.length).toBe(4);
  });

  it("rejects non-finite vertex coordinates without mutating cached mesh", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);

    const bad = {
      ...p1,
      vertices: p1.vertices.map((v) =>
        v.id === "v6" ? { ...v, x: Number.NaN } : v,
      ),
    };
    expect(() => pipeline.evaluate(bad)).toThrow();
    expect(s1.mesh.requireVertex("v6").x).toBe(-100);
    expect(s1.mesh.requireVertex("v6").y).toBe(-50);
  });

  it("handles simultaneous coordinate and edgeState changes without rebuilding mesh", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);

    const p2 = {
      ...p1,
      vertices: p1.vertices.map((v) => (v.id === "v6" ? { ...v, x: -85 } : v)),
      edgeStates: p1.edgeStates.map((es, idx) =>
        idx === 0 ? { ...es, state: "wall" as const } : es,
      ),
    };
    const s2 = pipeline.evaluate(p2);

    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.meshVersion).toBe(1);
    expect(s2.topologyVersion).toBe(2);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.mesh.requireVertex("v6").x).toBe(-85);
    expect(s2.topology.crossings.length).toBeLessThan(s1.topology.crossings.length);
  });

  it("rebuilds mesh, topology, and geometry when faces or vertex IDs change", () => {
    const p1 = createInitialProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(p1);

    // Delete last face (f11) and remove edgeStates referencing destroyed interior edges
    const remainingFaces = p1.faces.slice(0, -1);
    const p2 = {
      ...p1,
      faces: remainingFaces,
      edgeStates: [],
    };
    const s2 = pipeline.evaluate(p2);

    expect(s2.mesh).not.toBe(s1.mesh);
    expect(s2.meshVersion).toBe(2);
    expect(s2.topologyVersion).toBe(2);
    expect(s2.geometryVersion).toBe(2);
    expect(s2.mesh.getFaces()).toHaveLength(11);
  });
});

describe("hitTestStrand", () => {
  it("hits a strand within maxDistance and returns null outside AABB or maxDistance", () => {
    const pipeline = new KnotPipeline();
    const state = pipeline.evaluate(createInitialProject());
    const poly = state.strandPolylines[0]!;
    const samplePt = poly.points[Math.floor(poly.points.length / 4)]!;

    expect(hitTestStrand(state.strandPolylines, samplePt, 5)).toBe(poly.strandId);
    expect(
      hitTestStrand(state.strandPolylines, { x: samplePt.x + 2, y: samplePt.y }, 5),
    ).toBe(poly.strandId);

    // Outside expanded AABB
    expect(hitTestStrand(state.strandPolylines, { x: 1000, y: 1000 }, 10)).toBeNull();

    // Empty polylines
    expect(hitTestStrand([], { x: 0, y: 0 }, 10)).toBeNull();
  });

  it("returns the closest strand when multiple strands exist", () => {
    const mesh2x2 = generateMatrixMesh({
      rows: 2,
      cols: 2,
      width: 200,
      height: 200,
      origin: { x: -100, y: -100 },
    });
    const project = meshToProjectData(mesh2x2, DEFAULT_RIBBON_PARAMS);
    const state = new KnotPipeline().evaluate(project);
    expect(state.strandPolylines.length).toBe(2);

    const s0 = state.strandPolylines[0]!;
    const s1 = state.strandPolylines[1]!;
    const p0 = s0.points[0]!;
    const p1 = s1.points[0]!;

    expect(hitTestStrand(state.strandPolylines, p0, 5)).toBe(s0.strandId);
    expect(hitTestStrand(state.strandPolylines, p1, 5)).toBe(s1.strandId);

    // Synthetic parallel polylines to verify closest-strand selection and inside-AABB miss
    const synthetic = [
      {
        strandId: "a",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        bounds: { minX: 0, minY: 0, maxX: 100, maxY: 0 },
      },
      {
        strandId: "b",
        points: [
          { x: 0, y: 20 },
          { x: 100, y: 20 },
        ],
        bounds: { minX: 0, minY: 20, maxX: 100, maxY: 20 },
      },
    ];
    expect(hitTestStrand(synthetic, { x: 50, y: 14 }, 10)).toBe("b");
    expect(hitTestStrand(synthetic, { x: 50, y: 6 }, 10)).toBe("a");
    expect(hitTestStrand(synthetic, { x: 50, y: 10 }, 4)).toBeNull();
  });

  it("validates query point and maxDistance", () => {
    expect(() => hitTestStrand([], { x: Number.NaN, y: 0 }, 5)).toThrow();
    expect(() => hitTestStrand([], { x: 0, y: 0 }, -1)).toThrow();
    expect(() => hitTestStrand([], { x: 0, y: 0 }, Number.POSITIVE_INFINITY)).toThrow();
  });
});
