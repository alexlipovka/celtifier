import { describe, expect, test } from "bun:test";
import {
  HalfEdgeMesh,
  deserializeProject,
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  sameVertexPair,
  serializeProject,
  weldStamp,
} from "../../index.ts";
import type { ProjectData, StampPlacement, VertexPair } from "../../index.ts";

const LEFT_EDGE: VertexPair = ["a1", "a2"];
const RIGHT_EDGE: VertexPair = ["b0", "b3"];

/** Two unit-100 squares, 200 apart, whose facing edges are linked. */
function linkedSquares(): ProjectData {
  const mesh = new HalfEdgeMesh();
  for (const [name, x] of [["a", 0], ["b", 300]] as const) {
    const corners = [[0, 0], [100, 0], [100, 100], [0, 100]] as const;
    mesh.addFace(corners.map(([dx, dy], i) => mesh.addVertex({ x: x + dx, y: dy }, 0, `${name}${i}`).id));
  }
  mesh.linkEdges(mesh.findEdgeBetween(...LEFT_EDGE)!.id, mesh.findEdgeBetween(...RIGHT_EDGE)!.id);
  return meshToProjectData(mesh);
}

function withRawLinks(links: unknown): unknown {
  return { ...JSON.parse(serializeProject(linkedSquares())), links };
}

describe("strand links in project files", () => {
  test("a link survives saving and loading, with both edges cut", () => {
    const loaded = deserializeProject(serializeProject(linkedSquares()));
    expect(loaded.version).toBe(2);
    expect(loaded.links).toHaveLength(1);
    const mesh = projectDataToMesh(loaded);
    const left = mesh.findEdgeBetween(...LEFT_EDGE)!.id;
    const right = mesh.findEdgeBetween(...RIGHT_EDGE)!.id;
    expect(mesh.getLinkedEdge(left)).toBe(right);
    expect(mesh.isEdgeCut(left) && mesh.isEdgeCut(right)).toBe(true);
  });

  test("a project without links has no links field", () => {
    const project = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1 }));
    expect("links" in project).toBe(false);
    expect("links" in JSON.parse(serializeProject(project))).toBe(false);
  });

  test.each([
    ["not a list", {}, "links must be an array"],
    ["an entry without edges", [{}], "links[0].edges"],
    ["only one edge", [{ edges: [LEFT_EDGE] }], "links[0].edges"],
    ["an unknown vertex", [{ edges: [LEFT_EDGE, ["b0", "nope"]] }], "unknown vertex"],
    ["an edge used twice", [{ edges: [LEFT_EDGE, ["a2", "a1"]] }], "Duplicate links entry"],
    ["an edge that is not cut", [{ edges: [["a0", "a1"], RIGHT_EDGE] }], "must be cut"],
    ["a pair that is not an edge", [{ edges: [["a0", "a2"], RIGHT_EDGE] }], "must be cut"],
  ])("rejects %s", (_name, links, message) => {
    expect(() => deserializeProject(withRawLinks(links))).toThrow(message);
  });
});

describe("stamping linked pieces", () => {
  const at = (x: number, y: number): StampPlacement => ({ position: { x, y }, rotationDeg: 0, scale: 1, mirrored: false });

  test("stamp and target both keep their links", () => {
    const result = weldStamp(linkedSquares(), linkedSquares(), at(200, 550));
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.project.links).toHaveLength(2);
    expect(projectDataToMesh(result.project).getLinks()).toHaveLength(2);
  });

  test("welding over a linked edge drops its link and leaves the other edge cut", () => {
    const square = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 }));
    const result = weldStamp(linkedSquares(), square, at(150, 50));
    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(result.seams.some((s) => sameVertexPair(s, LEFT_EDGE))).toBe(true);
    const mesh = projectDataToMesh(result.project);
    expect(mesh.getLinks()).toEqual([]);
    expect(mesh.isEdgeCut(mesh.findEdgeBetween(...RIGHT_EDGE)!.id)).toBe(true);
  });
});
