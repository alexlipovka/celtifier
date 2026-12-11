import { describe, expect, it } from "bun:test";
import { projectDataToMesh } from "../../core/index.ts";
import { createInitialProject } from "../pipeline.ts";
import {
  pruneProjectVertexCornerOverrides,
  withProjectCornerOverride,
  withProjectEdgeState,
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
});
