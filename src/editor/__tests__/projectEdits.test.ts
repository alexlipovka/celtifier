import { describe, expect, it } from "bun:test";
import { projectDataToMesh } from "../../core/index.ts";
import { createInitialProject } from "../pipeline.ts";
import { withProjectCornerOverride, withProjectEdgeState } from "../projectEdits.ts";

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
});
