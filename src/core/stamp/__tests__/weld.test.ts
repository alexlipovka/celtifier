import { describe, expect, test } from "bun:test";
import { deserializeProject, meshToProjectData, projectDataToMesh, serializeProject } from "../../export/index.ts";
import type { ProjectData, VertexPair } from "../../export/index.ts";
import { generateMatrixMesh, generatePolarRingMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { boundaryOutline, findStampSnap, weldStamp } from "../index.ts";
import type { StampPlacement, StampWeld } from "../index.ts";

type Welded = Extract<StampWeld, { ok: true }>;

/** `rows` x `cols` grid of square cells with its top-left corner at `(x, y)`. */
function gridMesh(rows: number, cols: number, x = 0, y = 0, cell = 100): HalfEdgeMesh {
  return generateMatrixMesh({ rows, cols, width: cols * cell, height: rows * cell, origin: { x, y } });
}

function grid(rows: number, cols: number, x = 0, y = 0, cell = 100): ProjectData {
  return meshToProjectData(gridMesh(rows, cols, x, y, cell));
}

function polygons(...faces: [number, number][][]): ProjectData {
  const mesh = new HalfEdgeMesh();
  for (const face of faces) {
    mesh.addFace(face.map(([x, y]) => mesh.addVertex({ x, y }).id));
  }
  return meshToProjectData(mesh);
}

const at = (x: number, y: number, rest: Partial<StampPlacement> = {}): StampPlacement => ({
  position: { x, y },
  rotationDeg: 0,
  scale: 1,
  mirrored: false,
  ...rest,
});

function weld(target: ProjectData, stamp: ProjectData, placement: StampPlacement, tolerance?: number): Welded {
  const result = weldStamp(target, stamp, placement, tolerance);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result;
}

function edgeAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  const hit = mesh.findNearestEdge({ x, y }, 1e-6);
  if (!hit) {
    throw new Error(`no edge at (${x}, ${y})`);
  }
  return hit.edge.id;
}

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  return mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!.id;
}

const strandCount = (project: ProjectData): number => solveKnot(projectDataToMesh(project)).strands.length;

/** Midpoints of `pairs` as sorted `x,y` strings. */
function midpoints(project: ProjectData, pairs: readonly VertexPair[]): string[] {
  const positions = new Map(project.vertices.map((v) => [v.id, v]));
  return pairs
    .map(([a, b]) => [positions.get(a)!, positions.get(b)!] as const)
    .map(([a, b]) => `${Math.round((a.x + b.x) / 2)},${Math.round((a.y + b.y) / 2)}`)
    .sort();
}

describe("weldStamp", () => {
  test("joins two grids side by side with walls, keeping both capsules intact", () => {
    const target = grid(2, 2);
    const stamp = grid(2, 4);
    const { project, seams } = weld(target, stamp, at(400, 100));

    expect(midpoints(project, seams)).toEqual(["200,150", "200,50"]);
    expect(project.vertices).toHaveLength(9 + 15 - 3);
    expect(project.faces).toHaveLength(4 + 8);
    const mesh = projectDataToMesh(project);
    for (const [a, b] of seams) {
      const edge = mesh.findEdgeBetween(a, b)!;
      expect(mesh.isBoundaryEdge(edge.id)).toBe(false);
      expect(edge.state).toBe("wall");
    }
    expect(strandCount(project)).toBe(strandCount(target) + strandCount(stamp));
  });

  test("leaves its inputs alone and returns a project that survives a JSON round trip", () => {
    const target = grid(2, 2);
    const stamp = grid(2, 2);
    const before = JSON.stringify([target, stamp]);
    const { project } = weld(target, stamp, at(300, 100));

    expect(JSON.stringify([target, stamp])).toBe(before);
    expect(deserializeProject(serializeProject(project))).toEqual(project);
  });

  test("welds a mirrored, rotated and scaled stamp", () => {
    const { project, seams } = weld(grid(2, 2), grid(2, 2, 7, 9, 50), at(300, 100, { rotationDeg: 270, scale: 2, mirrored: true }));

    expect(midpoints(project, seams)).toEqual(["200,150", "200,50"]);
  });

  test("a stamp that touches nothing stays a separate component", () => {
    const target = grid(2, 2);
    const { project, seams } = weld(target, target, at(1000, 100));

    expect(seams).toEqual([]);
    expect(project.vertices).toHaveLength(18);
    expect(strandCount(project)).toBe(2 * strandCount(target));
  });

  test("gives fresh ids when a project is stamped into itself over and over", () => {
    let project = grid(2, 2);
    for (let i = 1; i <= 3; i++) {
      project = weld(project, grid(2, 2), at(100 + 200 * i, 100)).project;
    }
    const doubled = weld(project, project, at(400, 300));

    expect(doubled.seams).toHaveLength(8);
    expect(new Set(doubled.project.vertices.map((v) => v.id)).size).toBe(doubled.project.vertices.length);
    expect(new Set(doubled.project.faces.map((f) => f.id)).size).toBe(32);
    expect(doubled.project.vertices.slice(0, project.vertices.length)).toEqual([...project.vertices]);
  });

  test("closes a ring through separate seams", () => {
    const ring = generatePolarRingMesh({ rings: 1, sectors: 8, innerRadius: 100, outerRadius: 200 });
    const arc = projectDataToMesh(meshToProjectData(ring));
    const piece = projectDataToMesh(meshToProjectData(ring));
    ring.getFaces().forEach((f, i) => (i < 6 ? piece : arc).deleteFace(f.id));
    // The missing two sectors span 270..360 degrees, so their bounding box is the lower-right quadrant.
    const { project, seams } = weld(meshToProjectData(arc), meshToProjectData(piece), at(100, -100));

    expect(midpoints(project, seams)).toEqual(["0,-150", "150,0"]);
    expect(project.vertices).toHaveLength(16);
    expect(project.faces).toHaveLength(8);
  });

  test("fills a U shape along three sides at once", () => {
    const u = gridMesh(2, 3);
    u.deleteFace(u.getFaces().find((f) => Math.hypot(u.getFaceCentroid(f.id).x - 150, u.getFaceCentroid(f.id).y - 50) < 1)!.id);
    const { project, seams } = weld(meshToProjectData(u), grid(1, 1), at(150, 50));

    expect(midpoints(project, seams)).toEqual(["100,50", "150,100", "200,50"]);
    expect(project.vertices).toHaveLength(12);
  });

  test("accepts the stamp's faces in any order, even when they first meet only at corners", () => {
    const stamp = grid(2, 2);
    for (const order of [[0, 3, 1, 2], [1, 2, 0, 3], [2, 1, 3, 0], [3, 0, 2, 1]]) {
      const faces = order.map((i) => stamp.faces[i]!);
      expect(weld(grid(2, 2), { ...stamp, faces }, at(300, 100)).seams).toHaveLength(2);
    }
  });

  test("welds every edge a snap laid on the target, at any angle and scale", () => {
    const turned = weld(meshToProjectData(new HalfEdgeMesh()), grid(3, 2), at(40, -70, { rotationDeg: 37, scale: 0.7 })).project;
    const stamp = grid(3, 3, 500, 500, 64);
    const away = (37 * Math.PI) / 180;
    const placement = at(40 + 177 * Math.cos(away), -70 + 177 * Math.sin(away), { rotationDeg: 45, scale: 1.2, mirrored: true });
    const snapped = findStampSnap(
      boundaryOutline(projectDataToMesh(turned)),
      boundaryOutline(projectDataToMesh(stamp)),
      placement,
      25,
    )!;

    const { project, seams } = weld(turned, stamp, snapped);
    expect(seams).toHaveLength(3);
    expect(strandCount(project)).toBe(strandCount(turned) + strandCount(stamp));
  });

  test("merges near-miss vertices only within the given tolerance", () => {
    expect(weld(grid(2, 2), grid(2, 2), at(303, 101), 5).seams).toHaveLength(2);
    expect(weld(grid(2, 2), grid(2, 2), at(303, 101), 1).seams).toHaveLength(0);
  });

  test("joins a stamp touching at one corner there, without a seam", () => {
    const { project, seams } = weld(grid(1, 1), grid(1, 1), at(150, 150));

    expect(seams).toEqual([]);
    expect(project.vertices).toHaveLength(7);
    expect(strandCount(project)).toBe(2);
  });
});

describe("weldStamp rejections", () => {
  function error(target: ProjectData, stamp: ProjectData, placement: StampPlacement, tolerance?: number): string {
    const result = weldStamp(target, stamp, placement, tolerance);
    return result.ok ? "" : result.error;
  }

  test("overlapping faces, whether crossing, stacked or contained", () => {
    expect(error(grid(2, 2), grid(2, 2), at(250, 100))).toContain("overlaps");
    expect(error(grid(2, 2), grid(2, 2), at(100, 100))).toContain("overlaps");
    expect(error(grid(2, 2), grid(1, 1), at(50, 50, { scale: 0.2 }))).toContain("overlaps");
    expect(error(grid(1, 1), grid(1, 1), at(50, 50, { scale: 5 }))).toContain("overlaps");
    expect(error(grid(1, 1), grid(1, 1), at(50, 50, { rotationDeg: 45 }))).toContain("overlaps");
  });

  test("a corner resting against the middle of an edge", () => {
    expect(error(grid(2, 2), grid(2, 2), at(300, 150))).toContain("middle of an edge");
    expect(error(grid(2, 1), grid(1, 1, 0, 0, 200), at(200, 100))).toContain("middle of an edge");
  });

  test("a merge that bends a stamp face out of shape", () => {
    // The left side bulges out to x = 108, which turns inward once its ends are pulled from 110 to 100.
    const bulging = polygons([[110, 0], [160, 0], [160, 100], [110, 100], [108, 50]]);
    expect(error(grid(1, 1), bulging, at(134, 50), 10.5)).toContain("convex");
    expect(error(grid(1, 1), bulging, at(134, 50))).toBe("");
  });

  test("a merge that pulls one stamp face over another", () => {
    const pair = polygons(
      [[110, 0], [210, 0], [210, 100], [110, 100]],
      [[106, 30], [108, 30], [108, 32], [106, 32]],
    );
    expect(error(grid(1, 1), pair, at(158, 50), 10.5)).toContain("own faces overlap");
    expect(error(grid(1, 1), pair, at(158, 50))).toBe("");
  });

  test("an empty stamp, a bad placement and a bad tolerance", () => {
    expect(error(grid(1, 1), meshToProjectData(new HalfEdgeMesh()), at(0, 0))).toContain("no faces");
    expect(error(grid(1, 1), grid(1, 1), at(150, 50, { scale: -1 }))).toContain("scale");
    expect(error(grid(1, 1), grid(1, 1), at(150, 50), -1)).toContain("tolerance");
  });
});

describe("weldStamp carry-over", () => {
  test("keeps edge states and chirality of both projects, and the seams already inside the stamp", () => {
    const target = gridMesh(1, 2);
    target.setEdgeState(edgeAt(target, 100, 50), "straight");
    const stamp = gridMesh(1, 3);
    stamp.setEdgeChirality(edgeAt(stamp, 100, 50), "right");
    stamp.setEdgeState(edgeAt(stamp, 200, 50), "wall");
    stamp.setEdgeSeam(edgeAt(stamp, 200, 50), true);

    const { project } = weld(meshToProjectData(target), meshToProjectData(stamp), at(350, 50));
    const mesh = projectDataToMesh(project);

    expect(mesh.getEdge(edgeAt(mesh, 100, 50))!.state).toBe("straight");
    expect(mesh.getEdgeChirality(edgeAt(mesh, 300, 50))).toBe("right");
    expect(mesh.getEdge(edgeAt(mesh, 400, 50))!.state).toBe("wall");
    expect(midpoints(project, project.edgeStates.filter((e) => e.seam).map((e) => e.vertices))).toEqual(["400,50"]);
  });

  test("keeps corner overrides, dropping arcs on seams and preferring the target's", () => {
    const target = gridMesh(3, 1);
    target.setEdgeCornerStyle(edgeAt(target, 100, 50), "pike");
    target.setEdgeCornerStyle(edgeAt(target, 100, 150), "arc");
    target.setEdgeCornerStyle(edgeAt(target, 0, 50), "arc");
    target.setVertexCornerStyle(vertexAt(target, 100, 0), "pike");
    const stamp = gridMesh(3, 1);
    stamp.setEdgeCornerStyle(edgeAt(stamp, 0, 50), "sharp");
    stamp.setEdgeCornerStyle(edgeAt(stamp, 0, 150), "sharp");
    stamp.setEdgeCornerStyle(edgeAt(stamp, 0, 250), "arc");
    stamp.setEdgeCornerStyle(edgeAt(stamp, 100, 50), "arc");
    stamp.setVertexCornerStyle(vertexAt(stamp, 0, 0), "sharp");
    stamp.setVertexCornerStyle(vertexAt(stamp, 0, 300), "sharp");

    const { project } = weld(meshToProjectData(target), meshToProjectData(stamp), at(150, 150));
    const mesh = projectDataToMesh(project);
    const style = (x: number, y: number) => mesh.getEdgeCornerStyle(edgeAt(mesh, x, y));

    expect(style(100, 50)).toBe("pike");
    expect(style(100, 150)).toBe("sharp");
    expect(style(100, 250)).toBeUndefined();
    expect(style(0, 50)).toBe("arc");
    expect(style(200, 50)).toBe("arc");
    expect(mesh.getVertexCornerStyle(vertexAt(mesh, 100, 0))).toBe("pike");
    expect(mesh.getVertexCornerStyle(vertexAt(mesh, 100, 300))).toBe("sharp");
  });

  test("keeps the target's ribbon, stroke, style and generator", () => {
    const target = meshToProjectData(gridMesh(1, 1), { ribbonWidth: 11 }, { kind: "matrix" }, { style: { backgroundColor: "#112233" } });
    const stamp = meshToProjectData(gridMesh(1, 1), { ribbonWidth: 22 }, { kind: "polar" }, { style: { backgroundColor: "#445566" } });
    const { project } = weld(target, stamp, at(150, 50));

    expect(project.ribbon).toEqual(target.ribbon);
    expect(project.ribbonStroke).toEqual(target.ribbonStroke);
    expect(project.style).toEqual(target.style);
    expect(project.generator).toEqual({ kind: "matrix" });
    expect(weld(grid(1, 1), stamp, at(150, 50)).project.generator).toBeUndefined();
  });

  test("preserves cuts on unwelded boundaries and strips cuts on welded seams", () => {
    const target = gridMesh(1, 1);
    target.setEdgeCut(edgeAt(target, 100, 50), true);
    target.setEdgeCut(edgeAt(target, 0, 50), true);
    const stamp = gridMesh(1, 1);
    stamp.setEdgeCut(edgeAt(stamp, 0, 50), true);
    stamp.setEdgeCut(edgeAt(stamp, 100, 50), true);

    const { project } = weld(meshToProjectData(target), meshToProjectData(stamp), at(150, 50));
    const mesh = projectDataToMesh(project);
    expect(mesh.isEdgeCut(edgeAt(mesh, 100, 50))).toBe(false);
    expect(mesh.isEdgeCut(edgeAt(mesh, 0, 50))).toBe(true);
    expect(mesh.isEdgeCut(edgeAt(mesh, 200, 50))).toBe(true);
  });
});
