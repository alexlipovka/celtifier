import { describe, expect, test } from "bun:test";
import { DEFAULT_RIBBON_PARAMS, generateMatrixMesh, meshToProjectData, vertexPairKey } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { createDocumentStore } from "../documentStore.ts";
import { createInitialProject } from "../pipeline.ts";
import {
  withProjectCornerOverride,
  withProjectEdgeState,
  withProjectSeams,
  withProjectVertexCornerOverride,
} from "../projectEdits.ts";

function allWallsProject(): ProjectData {
  const base = createInitialProject();
  return { ...base, edgeStates: base.edgeStates.map((e) => ({ vertices: e.vertices, state: "wall" as const })) };
}

describe("document style actions", () => {
  test("setProjectStyle records one undo step and keeps the cached geometry", () => {
    const store = createDocumentStore();
    const before = store.getState().getDerived();

    store.getState().setProjectStyle({ colorMode: "palette", paletteId: "nordic", backgroundColor: "#000000" });

    const { style } = store.getState().project;
    expect(style.colorMode).toBe("palette");
    expect(style.paletteId).toBe("nordic");
    expect(style.backgroundColor).toBe("#000000");
    expect(style.inkColor).toBeNull();
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    expect(store.getState().getDerived().geometry).toBe(before.geometry);

    store.getState().undo();
    expect(store.getState().project.style.colorMode).toBe("single");
  });

  test("undo and redo switch the crossing angle setting and the curves drawn with it", () => {
    const store = createDocumentStore();
    const strands = () => store.getState().getDerived().geometry.strands;
    store.getState().setRibbonParams({ strandStyle: "straight", weaveAngleDeg: 30 });
    const auto = strands();
    store.getState().setRibbonParams({ crossingAngleMode: "manual" });
    const manual = strands();
    expect(manual).not.toEqual(auto);

    store.getState().undo();
    expect(store.getState().project.ribbon).toMatchObject({ strandStyle: "straight", crossingAngleMode: "auto" });
    expect(strands()).toEqual(auto);

    store.getState().redo();
    expect(store.getState().project.ribbon.crossingAngleMode).toBe("manual");
    expect(strands()).toEqual(manual);
  });

  test("rejects an invalid style patch without touching history", () => {
    const store = createDocumentStore();
    expect(() => store.getState().setProjectStyle({ paletteId: "neon" as never })).toThrow();
    expect(store.getState().canUndo()).toBe(false);
  });

  test("sets and clears a per-strand color override", () => {
    const store = createDocumentStore();
    store.getState().setStrandColorOverride(2, "#ff00ff");
    expect(store.getState().project.style.strandColors).toEqual({ "2": "#ff00ff" });

    store.getState().setStrandColorOverride(2, null);
    expect(store.getState().project.style.strandColors).toEqual({});
    expect(store.temporal.getState().pastStates).toHaveLength(2);

    expect(() => store.getState().setStrandColorOverride(-1, "#fff")).toThrow();
  });

  test("setRibbonStroke validates and records an undo step without recomputing geometry", () => {
    const store = createDocumentStore();
    const geometry = store.getState().getDerived().geometry;

    store.getState().setRibbonStroke({ ribbonStyle: "outlined", outlineWidth: 2.5 });
    expect(store.getState().project.ribbonStroke.ribbonStyle).toBe("outlined");
    expect(store.getState().project.ribbonStroke.outlineWidth).toBe(2.5);
    expect(store.getState().getDerived().geometry).toBe(geometry);

    expect(() => store.getState().setRibbonStroke({ doubleGapRatio: 1.5 })).toThrow();
    expect(store.temporal.getState().pastStates).toHaveLength(1);
  });

  test("live stroke and style updates coalesce into one transaction step", () => {
    const store = createDocumentStore();
    store.getState().beginTransaction();
    store.getState().updateRibbonStrokeLive({ outlineWidth: 2 });
    store.getState().updateRibbonStrokeLive({ outlineWidth: 3 });
    store.getState().updateProjectStyleLive({ inkColor: "#111111" });
    store.getState().commitTransaction();

    expect(store.getState().project.ribbonStroke.outlineWidth).toBe(3);
    expect(store.getState().project.style.inkColor).toBe("#111111");
    expect(store.temporal.getState().pastStates).toHaveLength(1);
  });
});

describe("document topology actions", () => {
  test("resetAllShapeOverrides clears every override in one step and is a no-op when none exist", () => {
    const initial = createInitialProject();
    const crossPair = initial.edgeStates.find((e) => e.state === "cross")!.vertices;
    const boundary: [string, string] = [initial.faces[0]!.vertexIds[0]!, initial.faces[0]!.vertexIds[1]!];
    let project = withProjectEdgeState(initial, crossPair, "wall");
    project = withProjectCornerOverride(project, crossPair, "sharp");
    project = withProjectCornerOverride(project, boundary, "pinched");
    const store = createDocumentStore(project);

    store.getState().resetAllShapeOverrides();
    expect(store.getState().project.cornerOverrides).toEqual([]);
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().resetAllShapeOverrides();
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().project.cornerOverrides).toHaveLength(2);
  });

  test("resetAllShapeOverrides adds no undo step to a project with nothing to clear", () => {
    const store = createDocumentStore(createInitialProject());
    const before = store.getState().project;

    store.getState().resetAllShapeOverrides();
    expect(store.getState().project).toBe(before);
    expect(store.getState().canUndo()).toBe(false);
  });

  test("resetAllShapeOverrides also clears vertex overrides, alone or with edge overrides, in one step", () => {
    const initial = createInitialProject();
    const corner = initial.faces[0]!.vertexIds[0]!;
    const boundary: [string, string] = [corner, initial.faces[0]!.vertexIds[1]!];
    const vertexOnly = createDocumentStore(withProjectVertexCornerOverride(initial, corner, "bevel"));

    vertexOnly.getState().resetAllShapeOverrides();
    expect(vertexOnly.getState().project.vertexCornerOverrides).toEqual([]);
    expect(vertexOnly.getState().getDerived().mesh.getVertexCornerStyle(corner)).toBeUndefined();
    expect(vertexOnly.temporal.getState().pastStates).toHaveLength(1);

    const both = createDocumentStore(
      withProjectCornerOverride(withProjectVertexCornerOverride(initial, corner, "sharp"), boundary, "round"),
    );
    both.getState().resetAllShapeOverrides();
    expect(both.getState().project.cornerOverrides).toEqual([]);
    expect(both.getState().project.vertexCornerOverrides).toEqual([]);
    expect(both.temporal.getState().pastStates).toHaveLength(1);
  });

  test("applySingleStrandSolver merges all loops into one strand as one undo step", () => {
    const project = allWallsProject();
    const store = createDocumentStore(project);
    expect(store.getState().getDerived().topology.loopCount).toBe(12);

    const result = store.getState().applySingleStrandSolver();
    expect(result.beforeLoopCount).toBe(12);
    expect(result.afterLoopCount).toBe(1);
    expect(result.flips.length).toBeGreaterThan(0);
    expect(store.getState().getDerived().topology.loopCount).toBe(1);
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().project).toBe(project);
  });

  test("applySingleStrandSolver drops overrides on edges it flips away from wall and keeps style", () => {
    let project = allWallsProject();
    for (const e of project.edgeStates) {
      project = withProjectCornerOverride(project, e.vertices, "pike");
    }
    project = { ...project, style: { ...project.style, paletteId: "vibrant" } };
    const store = createDocumentStore(project);

    const result = store.getState().applySingleStrandSolver();
    const next = store.getState().project;
    expect(next.cornerOverrides).toHaveLength(project.cornerOverrides.length - result.flips.length);
    expect(next.style.paletteId).toBe("vibrant");
  });

  test("applySingleStrandSolver records nothing when the knot is already one strand", () => {
    const store = createDocumentStore();
    const result = store.getState().applySingleStrandSolver();
    expect(result.flips).toEqual([]);
    expect(store.getState().canUndo()).toBe(false);
  });

  test("applyCatmullClarkSubdivision quadruples quads as one undo step", () => {
    const store = createDocumentStore();
    const result = store.getState().applyCatmullClarkSubdivision({ boundaryMode: "smooth" });
    expect(result).toEqual({ ok: true, faceCount: 48 });
    expect(store.getState().project.faces).toHaveLength(48);
    expect(store.temporal.getState().pastStates).toHaveLength(1);
    store.getState().undo();
    expect(store.getState().project.faces).toHaveLength(12);
  });

  test("applyCatmullClarkSubdivision reports the face cap without changing the document", () => {
    const store = createDocumentStore();
    const result = store.getState().applyCatmullClarkSubdivision({ maxFaces: 20 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/48 faces/);
    }
    expect(store.getState().canUndo()).toBe(false);
  });
});

describe("seam doors", () => {
  /** Two 3x2 capsules (one strand each) either side of a walled seam down the middle of a 3x4 grid. */
  function weldedCapsules(): ProjectData {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300, margin: 0 });
    for (const y of [50, 150, 250]) {
      const edge = mesh.findNearestEdge({ x: 200, y })!.edge;
      mesh.setEdgeState(edge.id, "wall");
      mesh.setEdgeSeam(edge.id, true);
    }
    return meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS);
  }

  const seamStates = (project: ProjectData) => project.edgeStates.filter((e) => e.seam).map((e) => e.state);
  const otherEdges = (project: ProjectData) =>
    new Map(project.edgeStates.filter((e) => !e.seam).map((e) => [vertexPairKey(e.vertices), e.state]));

  test("openSeamDoors joins two capsules through their seam only, as one undo step", () => {
    const project = weldedCapsules();
    const store = createDocumentStore(project);
    expect(store.getState().getDerived().topology.loopCount).toBe(2);

    const result = store.getState().openSeamDoors();
    expect(result).toMatchObject({ beforeLoopCount: 2, afterLoopCount: 1, componentCount: 1 });
    expect(result.flips.map(({ from, to }) => ({ from, to }))).toEqual([{ from: "wall", to: "cross" }]);

    const opened = store.getState().project;
    expect(store.getState().getDerived().topology.loopCount).toBe(1);
    expect(seamStates(opened).sort()).toEqual(["cross", "wall", "wall"]);
    expect(otherEdges(opened)).toEqual(otherEdges(project));
    expect(store.temporal.getState().pastStates).toHaveLength(1);

    store.getState().undo();
    expect(store.getState().project).toBe(project);
    expect(store.getState().getDerived().topology.loopCount).toBe(2);
    store.getState().redo();
    expect(store.getState().project).toBe(opened);
    expect(store.getState().getDerived().topology.loopCount).toBe(1);
  });

  test("openSeamDoors changes nothing outside the seams even when strands remain", () => {
    const walls = allWallsProject();
    const store = createDocumentStore(withProjectSeams(walls, [walls.edgeStates[0]!.vertices]));
    const before = otherEdges(store.getState().project);

    const result = store.getState().openSeamDoors();
    expect(result).toMatchObject({ beforeLoopCount: 12, afterLoopCount: 11 });
    expect(otherEdges(store.getState().project)).toEqual(before);
  });

  test("openSeamDoors records nothing without seams or when nothing flips", () => {
    const noSeams = createDocumentStore(allWallsProject());
    expect(noSeams.getState().openSeamDoors()).toMatchObject({ flips: [], afterLoopCount: 12 });
    expect(noSeams.getState().canUndo()).toBe(false);

    const store = createDocumentStore(weldedCapsules());
    store.getState().openSeamDoors();
    expect(store.getState().openSeamDoors().flips).toEqual([]);
    expect(store.temporal.getState().pastStates).toHaveLength(1);
  });

  test("closeSeamDoors walls every seam as one undo step and keeps them seams", () => {
    const project = weldedCapsules();
    const store = createDocumentStore(project);
    store.getState().closeSeamDoors();
    expect(store.getState().canUndo()).toBe(false);

    store.getState().openSeamDoors();
    store.getState().closeSeamDoors();
    expect(store.getState().project.edgeStates).toEqual(project.edgeStates);
    expect(store.getState().getDerived().topology.loopCount).toBe(2);
    expect(store.temporal.getState().pastStates).toHaveLength(2);

    store.getState().undo();
    expect(store.getState().getDerived().topology.loopCount).toBe(1);
    store.getState().redo();
    expect(store.getState().getDerived().topology.loopCount).toBe(2);
  });
});
