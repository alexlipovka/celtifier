import { describe, expect, test } from "bun:test";
import { deserializeProject, generateMatrixMesh, meshToProjectData, projectDataToMesh, serializeProject } from "../../index.ts";
import type { HalfEdgeMesh, ProjectData, ProjectTurnPosition } from "../../index.ts";

type Point = readonly [number, number];

const TOP: Point = [100, 0];
const BOTTOM: Point = [100, 100];

function vertexAt(mesh: HalfEdgeMesh, [x, y]: Point): string {
  return mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!.id;
}

/** The turn on the side of the half-edge running from `from` to `to`. */
function turnFrom(mesh: HalfEdgeMesh, from: Point, to: Point) {
  return mesh.getTurnPosition(mesh.findHalfEdgeBetween(vertexAt(mesh, from), vertexAt(mesh, to))!.id);
}

/** Two 100-unit cells side by side with a wall between them, `turns` listed for that wall from top to bottom. */
function pairProject(turns: readonly Omit<ProjectTurnPosition, "vertices">[] = []): ProjectData {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
  const vertices = [vertexAt(mesh, TOP), vertexAt(mesh, BOTTOM)] as const;
  mesh.setEdgeState(mesh.findEdgeBetween(...vertices)!.id, "wall");
  const project = meshToProjectData(mesh);
  return turns.length > 0 ? { ...project, turnPositions: turns.map((turn) => ({ vertices, ...turn })) } : project;
}

const BOTH_SIDES = [
  { side: "left", along: 0.25, inward: 0.5 },
  { side: "right", along: -0.125, inward: 0.75 },
] as const;

describe("moved turns in project data", () => {
  test("each side of a wall survives saving and loading", () => {
    const saved = serializeProject(pairProject(BOTH_SIDES));
    const loaded = deserializeProject(saved);
    expect(loaded.turnPositions).toHaveLength(2);

    const mesh = projectDataToMesh(loaded);
    expect(turnFrom(mesh, TOP, BOTTOM)).toEqual({ along: 0.25, inward: 0.5 });
    expect(turnFrom(mesh, BOTTOM, TOP)).toEqual({ along: -0.125, inward: 0.75 });
    expect(deserializeProject(serializeProject(meshToProjectData(mesh))).turnPositions).toHaveLength(2);
  });

  test("a mesh writes its moved turns so that they load back onto the same sides", () => {
    const mesh = projectDataToMesh(pairProject(BOTH_SIDES));
    const again = projectDataToMesh(meshToProjectData(mesh));
    expect(turnFrom(again, TOP, BOTTOM)).toEqual({ along: 0.25, inward: 0.5 });
    expect(turnFrom(again, BOTTOM, TOP)).toEqual({ along: -0.125, inward: 0.75 });
  });

  test("an entry means the same turn when its vertex pair is listed the other way round", () => {
    const project = pairProject([BOTH_SIDES[0]]);
    const { vertices, along, inward } = project.turnPositions![0]!;
    const turned: ProjectData = {
      ...project,
      turnPositions: [{ vertices: [vertices[1], vertices[0]], side: "right", along, inward }],
    };
    const mesh = projectDataToMesh(turned);
    expect(turnFrom(mesh, TOP, BOTTOM)).toEqual({ along: 0.25, inward: 0.5 });
    expect(turnFrom(mesh, BOTTOM, TOP)).toBeUndefined();
  });

  test("a boundary turn pulled outside its face is kept as stored", () => {
    const base = pairProject();
    const mesh = projectDataToMesh(base);
    const vertices = [vertexAt(mesh, [0, 0]), vertexAt(mesh, [0, 100])] as const;
    const inner = mesh.getInnerHalfEdge(mesh.findEdgeBetween(...vertices)!.id);
    const side = inner.origin === vertices[0] ? "left" : "right";
    const project: ProjectData = { ...base, turnPositions: [{ vertices, side, along: 3, inward: -8 }] };

    const loaded = projectDataToMesh(deserializeProject(serializeProject(project)));
    expect(loaded.getTurnPosition(inner.id)).toEqual({ along: 3, inward: -8 });
  });

  test("a project without moved turns has no field for them, and old files load", () => {
    const project = pairProject();
    expect("turnPositions" in project).toBe(false);
    expect("turnPositions" in meshToProjectData(projectDataToMesh(project))).toBe(false);
    expect(deserializeProject(JSON.stringify(project))).toEqual(project);
    expect("turnPositions" in deserializeProject({ ...project, turnPositions: [] })).toBe(false);
  });

  test("bad entries are rejected", () => {
    const project = pairProject([BOTH_SIDES[0]]);
    const [entry] = project.turnPositions!;
    const load = (turnPositions: unknown) => () => deserializeProject({ ...project, turnPositions });
    expect(load("moved")).toThrow(/turnPositions/);
    expect(load(["moved"])).toThrow(/turnPositions\[0\]/);
    expect(load([{ ...entry, side: "middle" }])).toThrow(/turnPositions\[0\]\.side/);
    expect(load([{ ...entry, side: undefined }])).toThrow(/turnPositions\[0\]\.side/);
    expect(load([{ ...entry, along: "0.5" }])).toThrow(/turnPositions\[0\].*finite/);
    expect(load([{ ...entry, inward: undefined }])).toThrow(/turnPositions\[0\].*finite/);
    expect(load([{ ...entry, inward: Number.NaN }])).toThrow(/turnPositions\[0\].*finite/);
    expect(load([{ ...entry, along: Infinity }])).toThrow(/turnPositions\[0\].*finite/);
    expect(load([{ ...entry, vertices: ["v0", "nope"] }])).toThrow(/unknown vertex/);
    expect(load([{ ...entry, vertices: [entry!.vertices[0]] }])).toThrow(/turnPositions\[0\]\.vertices/);
  });

  test("two entries for the same side are rejected, however the pair is listed", () => {
    const project = pairProject([BOTH_SIDES[0]]);
    const [entry] = project.turnPositions!;
    const load = (turnPositions: unknown) => () => deserializeProject({ ...project, turnPositions });
    const turned = { ...entry, vertices: [entry!.vertices[1], entry!.vertices[0]], side: "right" };
    expect(load([entry, { ...entry, along: 0 }])).toThrow(/Duplicate turnPositions/);
    expect(load([entry, turned])).toThrow(/Duplicate turnPositions/);
    expect(load([entry, { ...turned, side: "left" }])).not.toThrow();
  });

  test("entries where no strand turns are rejected", () => {
    const project = pairProject([BOTH_SIDES[0]]);
    const [entry] = project.turnPositions!;
    const mesh = projectDataToMesh(project);
    const corners = { topLeft: vertexAt(mesh, [0, 0]), bottomLeft: vertexAt(mesh, [0, 100]), bottomRight: vertexAt(mesh, [200, 100]) };

    const noEdge = { ...entry, vertices: [corners.topLeft, corners.bottomRight] };
    expect(() => deserializeProject({ ...project, turnPositions: [noEdge] })).toThrow(/non-existent mesh edge/);

    const crossing = { ...project, edgeStates: project.edgeStates.map((e) => ({ ...e, state: "cross" })) };
    expect(() => deserializeProject(crossing)).toThrow(/wall/);

    const left = [corners.topLeft, corners.bottomLeft] as const;
    const inner = mesh.getInnerHalfEdge(mesh.findEdgeBetween(...left)!.id);
    const innerSide = inner.origin === left[0] ? "left" : "right";
    const outerSide = innerSide === "left" ? "right" : "left";
    const onBoundary = (side: string) => ({ ...project, turnPositions: [{ ...entry, vertices: left, side }] });
    expect(() => deserializeProject(onBoundary(innerSide))).not.toThrow();
    expect(() => deserializeProject(onBoundary(outerSide))).toThrow(/face/);

    const cut = { ...onBoundary(innerSide), edgeStates: [...project.edgeStates, { vertices: left, state: "wall", cut: true }] };
    expect(() => deserializeProject(cut)).toThrow(/cut/);
  });
});
