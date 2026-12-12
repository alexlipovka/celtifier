import { describe, expect, test } from "bun:test";
import {
  deserializeProject,
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
  subdivideCatmullClark,
  weldStamp,
} from "../../index.ts";
import type { EdgeWidthScales, HalfEdgeMesh, ProjectData } from "../../index.ts";

const SCALES: EdgeWidthScales = [2, 1, 0.5, 1.5];

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!.id;
}

function edgeIdAt(mesh: HalfEdgeMesh, a: readonly [number, number], b: readonly [number, number]): string {
  return mesh.findEdgeBetween(vertexAt(mesh, ...a), vertexAt(mesh, ...b))!.id;
}

/** Scales of the edge from `a` to `b`, listed in that direction. */
function scalesFrom(mesh: HalfEdgeMesh, a: readonly [number, number], b: readonly [number, number]) {
  const id = edgeIdAt(mesh, a, b);
  const scales = mesh.getEdgeWidthScales(id);
  return scales && mesh.getEdgeEndpoints(id)[0].id !== vertexAt(mesh, ...a) ? [...scales].reverse() : scales;
}

/** Two 100-unit cells side by side, with widths on the edge between them. */
function pairProject(): ProjectData {
  const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
  const id = edgeIdAt(mesh, [100, 0], [100, 100]);
  mesh.setEdgeWidthScales(id, SCALES, vertexAt(mesh, 100, 0));
  return meshToProjectData(mesh);
}

describe("width overrides in project data", () => {
  test("survive saving and loading", () => {
    const project = pairProject();
    expect(project.widthOverrides).toHaveLength(1);
    const loaded = projectDataToMesh(deserializeProject(serializeProject(project)));
    expect(scalesFrom(loaded, [100, 0], [100, 100])).toEqual(SCALES);
  });

  test("mean the same edge quarters when the vertex pair is listed the other way round", () => {
    const project = pairProject();
    const { vertices, scales } = project.widthOverrides![0]!;
    const turned: ProjectData = {
      ...project,
      widthOverrides: [{ vertices: [vertices[1], vertices[0]], scales: [scales[3], scales[2], scales[1], scales[0]] }],
    };
    expect(scalesFrom(projectDataToMesh(turned), [100, 0], [100, 100])).toEqual(SCALES);
  });

  test("a project without overrides has no field for them, and old files load", () => {
    const project = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 }));
    expect("widthOverrides" in project).toBe(false);
    expect(deserializeProject(JSON.stringify(project))).toEqual(project);
  });

  test("bad entries are rejected", () => {
    const project = pairProject();
    const [entry] = project.widthOverrides!;
    const load = (widthOverrides: unknown) => () => deserializeProject({ ...project, widthOverrides });
    expect(load("wide")).toThrow(/widthOverrides/);
    expect(load([{ ...entry, scales: [1, 1, 1] }])).toThrow(/widthOverrides\[0\]/);
    expect(load([{ ...entry, scales: [1, 1, 1, 9] }])).toThrow(/widthOverrides\[0\]/);
    expect(load([entry, entry])).toThrow(/Duplicate/);
    expect(load([{ ...entry, vertices: ["v0", "nope"] }])).toThrow(/unknown vertex/);
  });
});

describe("width overrides through mesh edits", () => {
  test("subdividing gives both halves of an edge its widths", () => {
    const mesh = subdivideCatmullClark(projectDataToMesh(pairProject()));
    const [top, middle, bottom] = mesh
      .getVertices()
      .filter((v) => Math.abs(v.x - 100) < 1e-6)
      .sort((a, b) => a.y - b.y)
      .map((v) => [v.x, v.y] as const);
    expect(scalesFrom(mesh, top!, middle!)).toEqual(SCALES);
    expect(scalesFrom(mesh, middle!, bottom!)).toEqual(SCALES);
    expect(() => solveKnot(mesh)).not.toThrow();
  });

  test("a mirrored stamp swaps the two sides of its edges", () => {
    const stamp = pairProject();
    const target = meshToProjectData(generateMatrixMesh({ rows: 1, cols: 1, width: 10, height: 10, origin: { x: 500, y: 500 } }));
    const place = (mirrored: boolean) => {
      const welded = weldStamp(target, stamp, { position: { x: 100, y: 50 }, rotationDeg: 0, scale: 1, mirrored });
      if (!welded.ok) throw new Error(welded.error);
      return scalesFrom(projectDataToMesh(welded.project), [100, 0], [100, 100]);
    };
    expect(place(false)).toEqual(SCALES);
    expect(place(true)).toEqual([SCALES[2], SCALES[3], SCALES[0], SCALES[1]]);
  });

  test("a seam keeps the widths each piece had on its own side", () => {
    const cell = (x: number, scale: number): ProjectData => {
      const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100, origin: { x, y: 0 } });
      const side = [[100, 0], [100, 100]] as const;
      const [pass] = [edgeIdAt(mesh, ...side)];
      const he = mesh.getHalfEdges().find((h) => h.edge === pass && h.face !== null)!;
      const scales: [number, number, number, number] = [1, 1, 1, 1];
      scales[mesh.getEdgeQuarter(he.id, 1)] = scale;
      scales[mesh.getEdgeQuarter(he.id, -1)] = scale;
      mesh.setEdgeWidthScales(pass, scales);
      return meshToProjectData(mesh);
    };
    const welded = weldStamp(cell(0, 2), cell(100, 0.5), { position: { x: 150, y: 50 }, rotationDeg: 0, scale: 1, mirrored: false });
    if (!welded.ok) throw new Error(welded.error);
    const mesh = projectDataToMesh(welded.project);
    const seam = edgeIdAt(mesh, [100, 0], [100, 100]);
    for (const he of mesh.getHalfEdges().filter((h) => h.edge === seam)) {
      const expected = mesh.getFaceCentroid(he.face!).x < 100 ? 2 : 0.5;
      expect(mesh.getEdgeWidthScales(seam)![mesh.getEdgeQuarter(he.id, 1)]).toBe(expected);
    }
  });
});
