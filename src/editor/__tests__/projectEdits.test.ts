import { describe, expect, it } from "bun:test";
import { projectDataToMesh } from "../../core/index.ts";
import { createInitialProject } from "../pipeline.ts";
import {
  pruneProjectVertexCornerOverrides,
  withProjectCornerOverride,
  withProjectEdgeChirality,
  withProjectEdgeState,
  withProjectSeams,
  withProjectVertexCornerOverride,
} from "../projectEdits.ts";

describe("project edits", () => {
  const base = createInitialProject();
  const crossPair = base.edgeStates.find((e) => e.state === "cross")!.vertices;
  const boundaryPair: [string, string] = [base.faces[0]!.vertexIds[0]!, base.faces[0]!.vertexIds[1]!];

  it("sets a corner override on an interior wall, matching either vertex order", () => {
    const walled = withProjectEdgeState(base, crossPair, "wall");
    const styled = withProjectCornerOverride(walled, [crossPair[1], crossPair[0]], "sharp");
    expect(styled.cornerOverrides).toEqual([{ vertices: [crossPair[1], crossPair[0]], cornerStyle: "sharp" }]);

    const restyled = withProjectCornerOverride(styled, crossPair, "pike");
    expect(restyled.cornerOverrides).toEqual([{ vertices: [crossPair[1], crossPair[0]], cornerStyle: "pike" }]);

    const mesh = projectDataToMesh(restyled);
    expect(mesh.getEdgeCornerStyle(mesh.findEdgeBetween(crossPair[0], crossPair[1])!.id)).toBe("pike");
  });

  it("clears an override with null and returns the same project when nothing changes", () => {
    const styled = withProjectCornerOverride(base, boundaryPair, "round");
    expect(withProjectCornerOverride(styled, boundaryPair, null).cornerOverrides).toEqual([]);
    expect(withProjectCornerOverride(styled, boundaryPair, "round")).toBe(styled);
    expect(withProjectCornerOverride(base, boundaryPair, null)).toBe(base);
  });

  it("drops the override when an interior wall goes back to cross", () => {
    const walled = withProjectEdgeState(base, crossPair, "wall");
    const styled = withProjectCornerOverride(walled, crossPair, "pinched");
    const crossed = withProjectEdgeState(styled, crossPair, "cross");
    expect(crossed.cornerOverrides).toEqual([]);
    expect(() => projectDataToMesh(crossed)).not.toThrow();
  });

  describe("vertex corner overrides", () => {
    const vertexAt = (x: number, y: number) => base.vertices.find((v) => v.x === x && v.y === y)!.id;
    const corner = vertexAt(-200, -150);
    // 3x4 grid of 100-unit cells starting at (-200, -150): an interior vertex and its north/east neighbours
    const center = vertexAt(-100, -50);
    const north: [string, string] = [center, vertexAt(-100, -150)];
    const east: [string, string] = [center, vertexAt(0, -50)];

    it("sets, restyles and clears a vertex override, reaching the mesh", () => {
      const styled = withProjectVertexCornerOverride(base, corner, "bevel");
      expect(styled.vertexCornerOverrides).toEqual([{ vertexId: corner, cornerStyle: "bevel" }]);
      expect(projectDataToMesh(styled).getVertexCornerStyle(corner)).toBe("bevel");

      const restyled = withProjectVertexCornerOverride(styled, corner, "pike");
      expect(restyled.vertexCornerOverrides).toEqual([{ vertexId: corner, cornerStyle: "pike" }]);
      expect(withProjectVertexCornerOverride(restyled, corner, "pike")).toBe(restyled);

      expect(withProjectVertexCornerOverride(restyled, corner, null).vertexCornerOverrides).toEqual([]);
      expect(withProjectVertexCornerOverride(base, corner, null)).toBe(base);
    });

    it("drops vertex overrides whose L-corner is broken when an interior wall leaves wall", () => {
      let project = withProjectEdgeState(base, north, "wall");
      project = withProjectEdgeState(project, east, "wall");
      project = withProjectVertexCornerOverride(project, center, "sharp");
      project = withProjectVertexCornerOverride(project, corner, "round");

      const crossed = withProjectEdgeState(project, north, "cross");
      expect(crossed.vertexCornerOverrides).toEqual([{ vertexId: corner, cornerStyle: "round" }]);
      expect(() => projectDataToMesh(crossed)).not.toThrow();

      const straight = withProjectEdgeState(project, east, "straight");
      expect(straight.vertexCornerOverrides).toEqual([{ vertexId: corner, cornerStyle: "round" }]);
    });

    it("prunes overrides on vertices the mesh no longer has or that lost every wall->wall corner", () => {
      let project = withProjectVertexCornerOverride(base, corner, "sharp");
      project = { ...project, vertexCornerOverrides: [...project.vertexCornerOverrides!, { vertexId: center, cornerStyle: "bevel" }, { vertexId: "gone", cornerStyle: "pike" }] };
      const mesh = projectDataToMesh(base);

      const pruned = pruneProjectVertexCornerOverrides(project, mesh);
      expect(pruned.vertexCornerOverrides).toEqual([{ vertexId: corner, cornerStyle: "sharp" }]);

      const clean = withProjectVertexCornerOverride(base, corner, "sharp");
      expect(pruneProjectVertexCornerOverrides(clean, mesh)).toBe(clean);
    });
  });

  describe("crossing chirality", () => {
    it("sets 'right', omits 'left', handles reverse vertex order, and returns same ref when unchanged", () => {
      expect(withProjectEdgeChirality(base, crossPair, "left")).toBe(base);

      const right = withProjectEdgeChirality(base, [crossPair[1], crossPair[0]], "right");
      const entry = right.edgeStates.find((e) => e.vertices[0] === crossPair[0] && e.vertices[1] === crossPair[1]);
      expect(entry?.chirality).toBe("right");
      expect(withProjectEdgeChirality(right, crossPair, "right")).toBe(right);
      expect(projectDataToMesh(right).getEdgeChirality(projectDataToMesh(right).findEdgeBetween(crossPair[0], crossPair[1])!.id)).toBe("right");

      const backToLeft = withProjectEdgeChirality(right, crossPair, "left");
      const leftEntry = backToLeft.edgeStates.find((e) => e.vertices[0] === crossPair[0] && e.vertices[1] === crossPair[1]);
      expect(leftEntry).toEqual({ vertices: crossPair, state: "cross" });
      expect("chirality" in leftEntry!).toBe(false);
    });

    it("adds a 'cross' entry when edge is absent and chirality is 'right', and returns same ref for 'left'", () => {
      const stripped = {
        ...base,
        edgeStates: base.edgeStates.filter((e) => e.vertices !== crossPair),
      };
      expect(withProjectEdgeChirality(stripped, crossPair, "left")).toBe(stripped);

      const added = withProjectEdgeChirality(stripped, crossPair, "right");
      expect(added.edgeStates.at(-1)).toEqual({
        vertices: [crossPair[0], crossPair[1]],
        state: "cross",
        chirality: "right",
      });
    });

    it("rejects setting chirality on a non-cross edge or invalid chirality", () => {
      const walled = withProjectEdgeState(base, crossPair, "wall");
      expect(() => withProjectEdgeChirality(walled, crossPair, "right")).toThrow(/cross/i);
      expect(() => withProjectEdgeChirality(base, crossPair, "up" as never)).toThrow(/chirality/i);
    });

    it("drops chirality when leaving 'cross' and preserves it when staying 'cross'", () => {
      const right = withProjectEdgeChirality(base, crossPair, "right");
      expect(withProjectEdgeState(right, crossPair, "cross")).toBe(right);

      const walled = withProjectEdgeState(right, crossPair, "wall");
      const wallEntry = walled.edgeStates.find((e) => e.vertices === crossPair)!;
      expect(wallEntry).toEqual({ vertices: crossPair, state: "wall" });
      expect("chirality" in wallEntry).toBe(false);

      const straight = withProjectEdgeState(right, crossPair, "straight");
      const straightEntry = straight.edgeStates.find((e) => e.vertices === crossPair)!;
      expect(straightEntry).toEqual({ vertices: crossPair, state: "straight" });
      expect("chirality" in straightEntry).toBe(false);
    });
  });

  describe("seams", () => {
    const entryOf = (project: typeof base, pair: readonly [string, string]) =>
      project.edgeStates.find((e) => e.vertices.includes(pair[0]) && e.vertices.includes(pair[1]))!;

    it("marks the given pairs in either vertex order and leaves their states alone", () => {
      const wallPair = base.edgeStates.find((e) => e.vertices !== crossPair)!.vertices;
      const walled = withProjectEdgeState(base, wallPair, "wall");
      const marked = withProjectSeams(walled, [[crossPair[1], crossPair[0]], wallPair]);

      expect(marked.edgeStates.filter((e) => e.seam)).toHaveLength(2);
      expect(entryOf(marked, crossPair)).toMatchObject({ state: "cross", seam: true });
      expect(entryOf(marked, wallPair)).toMatchObject({ state: "wall", seam: true });
      expect(withProjectSeams(marked, [crossPair])).toBe(marked);
      expect(withProjectSeams(marked, [])).toBe(marked);
    });

    it("marks an interior edge that has no edgeStates entry", () => {
      const marked = withProjectSeams({ ...base, edgeStates: [] }, [crossPair]);
      expect(entryOf(marked, crossPair)).toMatchObject({ state: "cross", seam: true });
    });

    it("rejects boundary edges and pairs that are not an edge", () => {
      expect(() => withProjectSeams(base, [boundaryPair])).toThrow(/boundary/);
      expect(() => withProjectSeams(base, [[crossPair[0], "nope"]])).toThrow(/nope/);
    });

    it("keeps the flag through state and chirality edits", () => {
      let project = withProjectSeams(base, [crossPair]);
      for (const state of ["wall", "straight", "cross"] as const) {
        project = withProjectEdgeState(project, crossPair, state);
        expect(entryOf(project, crossPair)).toEqual({ vertices: entryOf(project, crossPair).vertices, state, seam: true });
      }
      project = withProjectEdgeChirality(project, crossPair, "right");
      expect(entryOf(project, crossPair)).toMatchObject({ chirality: "right", seam: true });
      project = withProjectEdgeChirality(project, crossPair, "left");
      expect(entryOf(project, crossPair).seam).toBe(true);
      expect("chirality" in entryOf(project, crossPair)).toBe(false);
    });
  });
});
