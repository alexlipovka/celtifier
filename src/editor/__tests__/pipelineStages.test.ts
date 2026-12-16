import { describe, expect, it } from "bun:test";
import { generateMatrixMesh, meshToProjectData, DEFAULT_RIBBON_PARAMS } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { KnotPipeline, createInitialProject } from "../pipeline.ts";
import { withProjectEdgeChirality, withProjectEdgeState, withProjectSeams } from "../projectEdits.ts";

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
        miterLimit: 2.5,
        endCap: "flat",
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

describe("KnotPipeline vertex corner overrides", () => {
  // The initial 3x4 matrix has 100-unit cells starting at (-200, -150).
  function lCornerProject(): { project: ProjectData; center: string; north: readonly [string, string] } {
    const base = createInitialProject();
    const at = (x: number, y: number) => base.vertices.find((v) => v.x === x && v.y === y)!.id;
    const center = at(-100, -50);
    const isPair = (pair: readonly [string, string], a: string, b: string) =>
      (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a);
    const wallPairs = [
      [center, at(-100, -150)],
      [center, at(0, -50)],
    ] as const;
    const edgeStates = base.edgeStates.map((e) =>
      wallPairs.some(([a, b]) => isPair(e.vertices, a, b)) ? { vertices: e.vertices, state: "wall" as const } : e,
    );
    const north = edgeStates.find((e) => isPair(e.vertices, ...wallPairs[0]))!.vertices;
    return { project: { ...base, edgeStates }, center, north };
  }

  it("syncs an added and removed vertex override onto the cached mesh without a rebuild", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    // The first vertex of the first face is a matrix corner, a wall->wall corner.
    const corner = project.faces[0]!.vertexIds[0]!;
    const s1 = pipeline.evaluate(project);

    const s2 = pipeline.evaluate({ ...project, vertexCornerOverrides: [{ vertexId: corner, cornerStyle: "bevel" }] });
    expect(s2.mesh).toBe(s1.mesh);
    expect(s2.topology).toBe(s1.topology);
    expect(s2.mesh.getVertexCornerStyle(corner)).toBe("bevel");
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);

    const s3 = pipeline.evaluate({ ...project, vertexCornerOverrides: [] });
    expect(s3.mesh.getVertexCornerStyle(corner)).toBeUndefined();
    expect(s3.geometryVersion).toBe(3);
  });

  it("recomputes geometry when only the global vertex corner style changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    pipeline.evaluate(project);
    const s2 = pipeline.evaluate({ ...project, ribbon: { ...project.ribbon, vertexCornerStyle: "sharp" } });
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);
  });

  it("recomputes geometry when only the smoothing changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    pipeline.evaluate(project);
    const s2 = pipeline.evaluate({ ...project, ribbon: { ...project.ribbon, smoothing: 0.5 } });
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);
  });

  it("recomputes geometry when only the strand style changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    pipeline.evaluate(project);
    const s2 = pipeline.evaluate({ ...project, ribbon: { ...project.ribbon, strandStyle: "straight" } });
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);
  });

  it("recomputes geometry when only the crossing angle mode changes", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    pipeline.evaluate(project);
    const s2 = pipeline.evaluate({ ...project, ribbon: { ...project.ribbon, crossingAngleMode: "manual" } });
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 1, 2]);
  });

  it("applies a vertex override in the same edit that creates its wall->wall corner", () => {
    const { project, center } = lCornerProject();
    const pipeline = new KnotPipeline();
    pipeline.evaluate(createInitialProject());

    const s2 = pipeline.evaluate({ ...project, vertexCornerOverrides: [{ vertexId: center, cornerStyle: "sharp" }] });
    expect(s2.meshVersion).toBe(1);
    expect(s2.mesh.getVertexCornerStyle(center)).toBe("sharp");
  });

  it("rolls back edge states and vertex overrides when a vertex override no longer fits", () => {
    const { project, center, north } = lCornerProject();
    const styled: ProjectData = { ...project, vertexCornerOverrides: [{ vertexId: center, cornerStyle: "sharp" }] };
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(styled);

    expect(() =>
      pipeline.evaluate({
        ...styled,
        edgeStates: styled.edgeStates.map((e) => (e.vertices === north ? { vertices: north, state: "cross" as const } : e)),
      }),
    ).toThrow(/wall/);
    const northEdge = s1.mesh.findEdgeBetween(north[0], north[1])!;
    expect(s1.mesh.getEdge(northEdge.id)!.state).toBe("wall");
    expect(s1.mesh.getVertexCornerStyle(center)).toBe("sharp");
    expect(pipeline.evaluate(styled)).toBe(s1);
  });
});

describe("KnotPipeline crossing chirality", () => {
  it("recomputes topology and geometry on chirality-only edits without rebuilding the mesh", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const pair = project.edgeStates.find((e) => e.state === "cross")!.vertices;
    const s1 = pipeline.evaluate(project);
    const edgeId = s1.mesh.findEdgeBetween(pair[0], pair[1])!.id;
    const beforeCrossing = s1.topology.crossings.find((c) => c.edgeId === edgeId)!;

    const rightProject = withProjectEdgeChirality(project, pair, "right");
    const s2 = pipeline.evaluate(rightProject);
    const freshRight = new KnotPipeline().evaluate(rightProject);

    expect(s2.mesh).toBe(s1.mesh);
    expect([s2.meshVersion, s2.topologyVersion, s2.geometryVersion]).toEqual([1, 2, 2]);
    expect(s2.mesh.getEdgeChirality(edgeId)).toBe("right");
    const afterCrossing = s2.topology.crossings.find((c) => c.edgeId === edgeId)!;
    expect(afterCrossing.overStepIndex).toBe(beforeCrossing.underStepIndex);
    expect(afterCrossing.underStepIndex).toBe(beforeCrossing.overStepIndex);
    expect(s2.strandPolylines).toEqual(freshRight.strandPolylines);

    // No-op edgeStates array replacement with identical chirality keeps versions unchanged
    const s2Clone = pipeline.evaluate({ ...rightProject, edgeStates: rightProject.edgeStates.map((e) => ({ ...e })) });
    expect([s2Clone.meshVersion, s2Clone.topologyVersion, s2Clone.geometryVersion]).toEqual([1, 2, 2]);

    // Flipping back to "left" restores original topology & polylines
    const leftProject = withProjectEdgeChirality(rightProject, pair, "left");
    const s3 = pipeline.evaluate(leftProject);
    expect([s3.meshVersion, s3.topologyVersion, s3.geometryVersion]).toEqual([1, 3, 3]);
    expect(s3.mesh.getEdgeChirality(edgeId)).toBe("left");
    expect(s3.strandPolylines).toEqual(s1.strandPolylines);
  });

  it("applies 'right' chirality when transitioning from 'wall' to 'cross' and clears it when leaving 'cross'", () => {
    const pipeline = new KnotPipeline();
    const { project: walled, pair } = interiorWallProject();
    const s1 = pipeline.evaluate(walled);
    const edgeId = s1.mesh.findEdgeBetween(pair[0], pair[1])!.id;

    const crossedRight = withProjectEdgeChirality(withProjectEdgeState(walled, pair, "cross"), pair, "right");
    const s2 = pipeline.evaluate(crossedRight);
    expect(s2.meshVersion).toBe(1);
    expect(s2.mesh.getEdge(edgeId)!.state).toBe("cross");
    expect(s2.mesh.getEdgeChirality(edgeId)).toBe("right");

    const backToWall = withProjectEdgeState(crossedRight, pair, "wall");
    const s3 = pipeline.evaluate(backToWall);
    expect(s3.mesh.getEdge(edgeId)!.state).toBe("wall");
    expect(s3.mesh.getEdgeChirality(edgeId)).toBe("left");
  });

  it("rejects invalid chirality values and chirality on non-cross edges", () => {
    const pipeline = new KnotPipeline();
    const base = createInitialProject();
    const s1 = pipeline.evaluate(base);
    const pair = base.edgeStates.find((e) => e.state === "cross")!.vertices;

    expect(() =>
      pipeline.evaluate({
        ...base,
        edgeStates: base.edgeStates.map((e) =>
          e.vertices === pair ? { ...e, chirality: "up" as never } : e,
        ),
      }),
    ).toThrow(/chirality/i);

    expect(() =>
      pipeline.evaluate({
        ...base,
        edgeStates: base.edgeStates.map((e) =>
          e.vertices === pair ? { vertices: pair, state: "wall" as const, chirality: "right" as const } : e,
        ),
      }),
    ).toThrow(/cross/i);

    expect(pipeline.evaluate(base)).toBe(s1);
  });

  it("rolls back chirality changes on the cached mesh if a later stage fails", () => {
    const pipeline = new KnotPipeline();
    const base = createInitialProject();
    const pairs = base.edgeStates.filter((e) => e.state === "cross").map((e) => e.vertices);
    const pair0 = pairs[0]!;
    const pair1 = pairs[1]!;
    const s1 = pipeline.evaluate(base);
    const edge0Id = s1.mesh.findEdgeBetween(pair0[0], pair0[1])!.id;

    const right0 = withProjectEdgeChirality(base, pair0, "right");
    expect(() =>
      pipeline.evaluate({
        ...right0,
        cornerOverrides: [{ vertices: pair1, cornerStyle: "sharp" }],
      }),
    ).toThrow(/wall/i);

    expect(s1.mesh.getEdgeChirality(edge0Id)).toBe("left");
    expect(pipeline.evaluate(base)).toBe(s1);

    // Also verify rollback when starting from "right" and attempting to flip back or change to wall
    const sRight = pipeline.evaluate(right0);
    expect(() =>
      pipeline.evaluate({
        ...withProjectEdgeState(right0, pair0, "wall"),
        cornerOverrides: [{ vertices: pair1, cornerStyle: "sharp" }],
      }),
    ).toThrow(/wall/i);
    expect(sRight.mesh.getEdge(edge0Id)!.state).toBe("cross");
    expect(sRight.mesh.getEdgeChirality(edge0Id)).toBe("right");
    expect(pipeline.evaluate(right0)).toBe(sRight);
  });
});

describe("KnotPipeline invariants caching", () => {
  it("computes invariants on rebuild and preserves the exact invariants object across style, ribbon, and corner edits", () => {
    const pipeline = new KnotPipeline();
    const project = createInitialProject();
    const s1 = pipeline.evaluate(project);
    expect(s1.invariants.strandCount).toBe(1);
    expect(s1.invariants.crossingCount).toBe(17);
    expect(s1.invariants.exactWithinBudget).toBe(false);

    // Style-only edit
    const sStyle = pipeline.evaluate({
      ...project,
      style: { ...project.style, inkColor: "#112233" },
    });
    expect(sStyle.invariants).toBe(s1.invariants);

    // Ribbon param edit
    const sRibbon = pipeline.evaluate({
      ...project,
      ribbon: { ...project.ribbon, ribbonWidth: 22 },
    });
    expect(sRibbon.invariants).toBe(s1.invariants);

    // Corner override edit
    const pair = boundaryPair(project);
    const sCorner = pipeline.evaluate({
      ...project,
      cornerOverrides: [{ vertices: pair, cornerStyle: "pinched" }],
    });
    expect(sCorner.invariants).toBe(s1.invariants);
  });

  function trefoilProject(): ProjectData {
    // 2x2 matrix with 1 interior edge set to "straight" -> 3 crossings -> Trefoil (3_1)
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");
    return meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS, {
      kind: "matrix",
      options: { rows: 2, cols: 2, width: 200, height: 200 },
    });
  }

  it("refreshes Tait graph vertex positions and edge midpoints on coord-only edits without recomputing bracket", () => {
    const project = trefoilProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(project);
    expect(s1.invariants.classification?.rolfsen).toBe("3_1");
    expect(s1.invariants.kauffmanBracket).not.toBeNull();
    expect(s1.invariants.jonesPolynomial).not.toBeNull();

    const movedVertex = project.vertices[0]!;
    const s2 = pipeline.evaluate({
      ...project,
      vertices: project.vertices.map((v) =>
        v.id === movedVertex.id ? { ...v, x: v.x + 25, y: v.y - 15 } : v,
      ),
    });

    expect(s2.topologyVersion).toBe(s1.topologyVersion);
    expect(s2.geometryVersion).toBe(s1.geometryVersion + 1);
    // Topological invariants & polynomials are reused by reference without recomputing
    expect(s2.invariants.kauffmanBracket).toBe(s1.invariants.kauffmanBracket);
    expect(s2.invariants.jonesPolynomial).toBe(s1.invariants.jonesPolynomial);
    expect(s2.invariants.classification).toBe(s1.invariants.classification);
    expect(s2.invariants.redundantCrossings).toBe(s1.invariants.redundantCrossings);
    expect(s2.invariants.redundantEdgeIds).toBe(s1.invariants.redundantEdgeIds);

    // Tait graph positions & midpoints match a fresh evaluation
    const fresh = new KnotPipeline().evaluate(s2.project);
    expect(s2.invariants.taitGraph).toEqual(fresh.invariants.taitGraph);
    expect(s2.invariants.taitGraph).not.toEqual(s1.invariants.taitGraph);
  });

  it("recomputes invariants when edgeStates or chirality change", () => {
    const project = trefoilProject();
    const pipeline = new KnotPipeline();
    const s1 = pipeline.evaluate(project);
    expect(s1.invariants.classification?.rolfsen).toBe("3_1");

    // Flipping one crossing on Trefoil introduces an R-II reduction and unknots to 0_1
    const pair = project.edgeStates.find((e) => e.state === "cross")!.vertices;
    const sFlipped = pipeline.evaluate(withProjectEdgeChirality(project, pair, "right"));
    expect(sFlipped.invariants.classification?.rolfsen).toBe("0_1");
    expect(sFlipped.invariants.redundantCrossings.length).toBeGreaterThan(0);

    // Turning an interior crossing into a wall also recomputes invariants
    const sWalled = pipeline.evaluate(withProjectEdgeState(project, pair, "wall"));
    expect(sWalled.invariants.crossingCount).toBe(2);
    expect(sWalled.invariants.classification?.rolfsen).toBe("0_1");
  });

  it("syncs seams onto the cached mesh without re-solving the knot", () => {
    const pipeline = new KnotPipeline();
    const plain = createInitialProject();
    const pair = plain.edgeStates[0]!.vertices;
    const marked = withProjectSeams(plain, [pair]);
    const seamCount = (project: ProjectData) => pipeline.evaluate(project).mesh.getEdges().filter((e) => e.seam).length;

    const s1 = pipeline.evaluate(plain);
    expect(seamCount(marked)).toBe(1);
    expect(pipeline.evaluate(marked).topology).toBe(s1.topology);
    expect(pipeline.evaluate(marked).geometry).toBe(s1.geometry);
    expect(seamCount(plain)).toBe(0);
    expect(seamCount(withProjectEdgeState(marked, pair, "wall"))).toBe(1);
    expect(seamCount(withProjectEdgeState(plain, pair, "wall"))).toBe(0);
  });
});
