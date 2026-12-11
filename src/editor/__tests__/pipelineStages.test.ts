import { describe, expect, it } from "bun:test";
import type { ProjectData } from "../../core/index.ts";
import { KnotPipeline, createInitialProject } from "../pipeline.ts";

/** A border edge away from the matrix corners, so strands single-bounce off it. */
function boundaryPair(project: ProjectData): [string, string] {
  const faceCount = new Map<string, number>();
  const edgeCount = new Map<string, number>();
  const edgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const face of project.faces) {
    face.vertexIds.forEach((v, i) => {
      faceCount.set(v, (faceCount.get(v) ?? 0) + 1);
      const key = edgeKey(v, face.vertexIds[(i + 1) % face.vertexIds.length]!);
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    });
  }
  for (const face of project.faces) {
    for (let i = 0; i < face.vertexIds.length; i++) {
      const a = face.vertexIds[i]!;
      const b = face.vertexIds[(i + 1) % face.vertexIds.length]!;
      if (edgeCount.get(edgeKey(a, b)) === 1 && faceCount.get(a)! > 1 && faceCount.get(b)! > 1) {
        return [a, b];
      }
    }
  }
  throw new Error("no non-corner border edge");
}

function interiorWallProject(): { project: ProjectData; pair: readonly [string, string] } {
  const base = createInitialProject();
  const idx = base.edgeStates.findIndex((e) => e.state === "cross");
  const pair = base.edgeStates[idx]!.vertices;
  const edgeStates = base.edgeStates.map((e, i) =>
    i === idx ? { vertices: e.vertices, state: "wall" as const } : e,
  );
  return { project: { ...base, edgeStates }, pair };
}

describe("KnotPipeline dirty stages", () => {
  it("reuses mesh, topology and geometry when only ProjectStyle changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const s1 = pipeline.evaluate(project);

    const s2 = pipeline.evaluate({
      ...project,
      style: {
        ...project.style,
        colorMode: "palette",
        paletteId: "celtic",
        inkColor: "#123456",
        strandColors: { "0": "#ff0000" },
      },
    });

    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topology).toBe(s1.topology);
    expect(s2.geometry).toBe(s1.geometry);
    expect(s2.strandPolylines).toBe(s1.strandPolylines);
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 1]);
  });

  it("reuses mesh, topology and geometry when only the ribbon stroke style changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const s1 = pipeline.evaluate(project);

    const s2 = pipeline.evaluate({
      ...project,
      ribbonStroke: {
        ribbonStyle: "double",
        outlineWidth: 3,
        outlineColor: "#abcdef",
        doubleGapRatio: 0.25,
        cornerJoin: "round",
      },
    });

    expect(s2.geometry).toBe(s1.geometry);
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 1]);
  });

  it("recomputes curves only when a boundary corner override is added and removed", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const s1 = pipeline.evaluate(project);
    const pair = boundaryPair(project);

    const withOverride: ProjectData = {
      ...project,
      cornerOverrides: [{ vertices: pair, cornerStyle: "pinched" }],
    };
    const s2 = pipeline.evaluate(withOverride);
    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topology).toBe(s1.topology);
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);
    const edge = s2.mesh.findEdgeBetween(pair[0], pair[1])!;
    expect(s2.mesh.getEdgeCornerStyle(edge.id)).toBe("pinched");
    expect(s2.strandPolylines).not.toEqual(s1.strandPolylines);

    const s3 = pipeline.evaluate({ ...withOverride, cornerOverrides: [] });
    expect(s3.mesh.getEdgeCornerStyle(edge.id)).toBeUndefined();
    expect([s3.meshVersion, s3.topologyVersion, s3.geometryVersion]).toEqual([1, 1, 3]);
    expect(s3.strandPolylines).toEqual(s1.strandPolylines);
  });

  it("matches a fresh build after an incremental interior-wall corner edit", () => {
    const { project, pair } = interiorWallProject();
    const withOverride: ProjectData = {
      ...project,
      cornerOverrides: [{ vertices: pair, cornerStyle: "sharp" }],
    };
    const incremental = new KnotPipeline();
    incremental.evaluate(project);
    const inc = incremental.evaluate(withOverride);
    const fresh = new KnotPipeline().evaluate(withOverride);
    expect(inc.meshVersion).toBe(1);
    expect(inc.strandPolylines).toEqual(fresh.strandPolylines);
  });

  it("drops an interior override together with its wall state without rebuilding the mesh", () => {
    const { project, pair } = interiorWallProject();
    const withOverride: ProjectData = {
      ...project,
      cornerOverrides: [{ vertices: pair, cornerStyle: "pike" }],
    };
    const pipeline = new KnotPipeline();
    pipeline.evaluate(withOverride);

    const back = pipeline.evaluate({
      ...withOverride,
      edgeStates: withOverride.edgeStates.map((e) =>
        e.vertices === pair ? { vertices: e.vertices, state: "cross" as const } : e,
      ),
      cornerOverrides: [],
    });
    expect(back.meshVersion).toBe(1);
    expect(back.topologyVersion).toBe(2);
    const edge = back.mesh.findEdgeBetween(pair[0], pair[1])!;
    expect(back.mesh.getEdgeCornerStyle(edge.id)).toBeUndefined();
  });

  it("rejects an override on a non-wall edge and keeps the cached state intact", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const s1 = pipeline.evaluate(project);
    const crossPair = project.edgeStates.find((e) => e.state === "cross")!.vertices;

    expect(() =>
      pipeline.evaluate({ ...project, cornerOverrides: [{ vertices: crossPair, cornerStyle: "sharp" }] }),
    ).toThrow(/wall/);
    expect(pipeline.evaluate(project)).toBe(s1);
  });

  it("keeps existing overrides when a later update is rejected", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const pair = boundaryPair(project);
    const withOverride: ProjectData = {
      ...project,
      cornerOverrides: [{ vertices: pair, cornerStyle: "pinched" }],
    };
    const s1 = pipeline.evaluate(withOverride);
    const crossPair = project.edgeStates.find((e) => e.state === "cross")!.vertices;

    expect(() =>
      pipeline.evaluate({
        ...withOverride,
        cornerOverrides: [...withOverride.cornerOverrides, { vertices: crossPair, cornerStyle: "sharp" }],
      }),
    ).toThrow();
    const edge = s1.mesh.findEdgeBetween(pair[0], pair[1])!;
    expect(s1.mesh.getEdgeCornerStyle(edge.id)).toBe("pinched");
    expect(pipeline.evaluate(withOverride)).toBe(s1);
  });
});
