import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh, subdivideCatmullClark } from "../index.ts";

function unitSquare(): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const ids = [
    mesh.addVertex({ x: 0, y: 0 }).id,
    mesh.addVertex({ x: 100, y: 0 }).id,
    mesh.addVertex({ x: 100, y: 100 }).id,
    mesh.addVertex({ x: 0, y: 100 }).id,
  ];
  mesh.addFace(ids);
  return mesh;
}

function hasVertexAt(mesh: HalfEdgeMesh, x: number, y: number): boolean {
  return mesh.getVertices().some((v) => Math.abs(v.x - x) < 1e-9 && Math.abs(v.y - y) < 1e-9);
}

function edgeAt(mesh: HalfEdgeMesh, x: number, y: number): string {
  const hit = mesh.findNearestEdge({ x, y }, 1e-6);
  if (!hit) {
    throw new Error(`no edge at (${x}, ${y})`);
  }
  return hit.edge.id;
}

describe("subdivideCatmullClark", () => {
  test("splits an n-gon into n quads around the face point", () => {
    const mesh = new HalfEdgeMesh();
    const ids = [
      mesh.addVertex({ x: 0, y: 0 }).id,
      mesh.addVertex({ x: 90, y: 0 }).id,
      mesh.addVertex({ x: 0, y: 90 }).id,
    ];
    mesh.addFace(ids);

    const out = subdivideCatmullClark(mesh);

    expect(out.getFaces()).toHaveLength(3);
    expect(out.getFaces().every((f) => out.getFaceVertices(f.id).length === 4)).toBe(true);
    expect(hasVertexAt(out, 30, 30)).toBe(true);
    expect(mesh.getFaces()).toHaveLength(1);
  });

  test("pinCorners keeps the corners of a square in place", () => {
    const out = subdivideCatmullClark(unitSquare(), { boundaryMode: "pinCorners" });

    for (const [x, y] of [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
      [50, 0],
      [50, 50],
    ] as const) {
      expect(hasVertexAt(out, x, y)).toBe(true);
    }
    expect(out.getVertices()).toHaveLength(9);
  });

  test("pinCorners smooths gently bent boundary vertices but keeps sharp corners fixed", () => {
    const mesh = new HalfEdgeMesh();
    const [a, b, c, d, e, f] = [
      { x: 0, y: 0 },
      { x: 100, y: -10 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ].map((p) => mesh.addVertex(p).id) as [string, string, string, string, string, string];
    mesh.addFace([a, b, e, f]);
    mesh.addFace([b, c, d, e]);

    const out = subdivideCatmullClark(mesh, { boundaryMode: "pinCorners" });

    // (100, -10) turns ~11 degrees: 3/4 * (100, -10) + 1/8 * ((0, 0) + (200, 0))
    expect(hasVertexAt(out, 100, -7.5)).toBe(true);
    expect(hasVertexAt(out, 100, -10)).toBe(false);
    for (const [x, y] of [
      [0, 0],
      [200, 0],
      [200, 100],
      [0, 100],
    ] as const) {
      expect(hasVertexAt(out, x, y)).toBe(true);
    }
  });

  test("pinCorners keeps reflex corners fixed", () => {
    const mesh = new HalfEdgeMesh();
    const p = (x: number, y: number) => mesh.addVertex({ x, y }).id;
    const [v00, v10, v20, v01, v11, v21, v02, v12] = [
      p(0, 0), p(100, 0), p(200, 0), p(0, 100), p(100, 100), p(200, 100), p(0, 200), p(100, 200),
    ] as [string, string, string, string, string, string, string, string];
    mesh.addFace([v00, v10, v11, v01]);
    mesh.addFace([v10, v20, v21, v11]);
    mesh.addFace([v01, v11, v12, v02]);

    const out = subdivideCatmullClark(mesh, { boundaryMode: "pinCorners" });

    expect(hasVertexAt(out, 200, 100)).toBe(true);
    expect(hasVertexAt(out, 100, 200)).toBe(true);
    expect(hasVertexAt(out, 100, 100)).toBe(true);
  });

  test("smooth boundary applies the cubic B-spline rule to boundary vertices", () => {
    const out = subdivideCatmullClark(unitSquare(), { boundaryMode: "smooth" });

    // 3/4 * (0,0) + 1/8 * (100,0) + 1/8 * (0,100)
    expect(hasVertexAt(out, 12.5, 12.5)).toBe(true);
    expect(hasVertexAt(out, 87.5, 87.5)).toBe(true);
    expect(hasVertexAt(out, 0, 0)).toBe(false);
  });

  test("moves interior vertices by the Catmull-Clark rule", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const centre = mesh.getVertices().find((v) => v.x === 100 && v.y === 100)!;
    mesh.moveVertex(centre.id, { x: 110, y: 100 });

    const out = subdivideCatmullClark(mesh);

    // F = (102.5, 100), R = (105, 100), P = (110, 100): (F + 2R + P) / 4
    expect(hasVertexAt(out, 105.625, 100)).toBe(true);
    expect(out.getFaces()).toHaveLength(16);
  });

  test("children inherit parent edge states and corner overrides; spokes are cross", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const inner = mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id;
    mesh.setEdgeState(inner, "wall");
    mesh.setEdgeCornerStyle(inner, "pinched");
    const top = mesh.findNearestEdge({ x: 50, y: 0 })!.edge.id;
    mesh.setEdgeCornerStyle(top, "sharp");

    const out = subdivideCatmullClark(mesh);

    for (const y of [25, 75]) {
      const child = edgeAt(out, 100, y);
      expect(out.getEffectiveEdgeState(child)).toBe("wall");
      expect(out.getEdgeCornerStyle(child)).toBe("pinched");
    }
    for (const x of [25, 75]) {
      expect(out.getEdgeCornerStyle(edgeAt(out, x, 0))).toBe("sharp");
    }
    const spoke = edgeAt(out, 50, 25);
    expect(out.getEffectiveEdgeState(spoke)).toBe("cross");
    expect(out.getEdgeCornerStyle(spoke)).toBeUndefined();
  });

  test("inherits straight edge states", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    mesh.setEdgeState(mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id, "straight");

    const out = subdivideCatmullClark(mesh);

    expect(out.getEffectiveEdgeState(edgeAt(out, 100, 25))).toBe("straight");
    expect(out.getEffectiveEdgeState(edgeAt(out, 100, 75))).toBe("straight");
  });

  test("split cross child edges inherit 'right' chirality while other edges stay 'left'", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 100, margin: 0 });
    const flipped = mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id;
    mesh.setEdgeChirality(flipped, "right");

    const out = subdivideCatmullClark(mesh);

    expect(out.getEdgeChirality(edgeAt(out, 100, 25))).toBe("right");
    expect(out.getEdgeChirality(edgeAt(out, 100, 75))).toBe("right");
    expect(out.getEdgeChirality(edgeAt(out, 200, 25))).toBe("left");
    expect(out.getEdgeChirality(edgeAt(out, 200, 75))).toBe("left");
    // Newly created interior spoke edge defaults to "left"
    expect(out.getEdgeChirality(edgeAt(out, 50, 25))).toBe("left");
  });

  test("preserves vertex corner overrides on surviving boundary and interior wall->wall corners", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const vertAt = (m: HalfEdgeMesh, x: number, y: number) =>
      m.getVertices().find((v) => Math.abs(v.x - x) < 1e-6 && Math.abs(v.y - y) < 1e-6)!;

    const tl = vertAt(mesh, 0, 0);
    const center = vertAt(mesh, 100, 100);
    const north = mesh.findEdgeBetween(center.id, vertAt(mesh, 100, 0).id)!.id;
    const east = mesh.findEdgeBetween(center.id, vertAt(mesh, 200, 100).id)!.id;
    mesh.setEdgeState(north, "wall");
    mesh.setEdgeState(east, "wall");
    mesh.setVertexCornerStyle(tl.id, "sharp");
    mesh.setVertexCornerStyle(center.id, "bevel");

    const out = subdivideCatmullClark(mesh, { boundaryMode: "pinCorners" });
    const outTl = vertAt(out, 0, 0);
    const outCenter = vertAt(out, 100, 100);
    expect(out.getVertexCornerStyle(outTl.id)).toBe("sharp");
    expect(out.getVertexCornerStyle(outCenter.id)).toBe("bevel");

    // Newly introduced edge midpoint and face centroid vertices carry no override
    expect(out.getVertexCornerStyle(vertAt(out, 50, 0).id)).toBeUndefined();
    expect(out.getVertexCornerStyle(vertAt(out, 50, 50).id)).toBeUndefined();
    const styledCount = out.getVertices().filter((v) => out.getVertexCornerStyle(v.id) !== undefined).length;
    expect(styledCount).toBe(2);

    // Smooth boundary mode shifts the outer corner but still preserves its override
    const sq = unitSquare();
    const sqOrigin = vertAt(sq, 0, 0);
    sq.setVertexCornerStyle(sqOrigin.id, "pike");
    const smoothed = subdivideCatmullClark(sq, { boundaryMode: "smooth" });
    expect(smoothed.getVertexCornerStyle(vertAt(smoothed, 12.5, 12.5).id)).toBe("pike");
  });

  test("rejects results above the face cap before building", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2 });
    expect(() => subdivideCatmullClark(mesh, { maxFaces: 15 })).toThrow(/16 faces.*15/);
    expect(subdivideCatmullClark(mesh, { maxFaces: 16 }).getFaces()).toHaveLength(16);
  });

  test("default cap is 4000 faces", () => {
    const mesh = generateMatrixMesh({ rows: 32, cols: 32 });
    expect(() => subdivideCatmullClark(mesh)).toThrow(/4096 faces.*4000/);
  });

  test("rejects invalid options", () => {
    const mesh = unitSquare();
    expect(() => subdivideCatmullClark(mesh, { maxFaces: 0 })).toThrow();
    expect(() =>
      subdivideCatmullClark(mesh, { boundaryMode: "bogus" as unknown as "smooth" }),
    ).toThrow();
  });

  test("both halves of a seam stay seams and no other edge becomes one", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 100, margin: 0 });
    const seam = mesh.findNearestEdge({ x: 100, y: 50 })!.edge.id;
    mesh.setEdgeState(seam, "wall");
    mesh.setEdgeSeam(seam, true);

    const out = subdivideCatmullClark(mesh);

    const seams = out.getEdges().filter((e) => e.seam);
    expect(seams.map((e) => e.id).sort()).toEqual([edgeAt(out, 100, 25), edgeAt(out, 100, 75)].sort());
    expect(seams.every((e) => e.state === "wall")).toBe(true);
  });

  test("subdivision clears boundary cut flags instead of doubling or biasing them", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(boundary.id, true);

    const out = subdivideCatmullClark(mesh);
    expect(out.getEdges().some((e) => e.cut)).toBe(false);
  });
});
