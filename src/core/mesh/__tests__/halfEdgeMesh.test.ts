import { describe, expect, test } from "bun:test";
import {
  isCrossingChirality as isCoreCrossingChirality,
  validateEdgeChirality as validateCoreEdgeChirality,
} from "../../index.ts";
import { signedArea } from "../../math/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh, isCrossingChirality, validateEdgeChirality } from "../index.ts";
import type { CrossingChirality } from "../../index.ts";

describe("HalfEdgeMesh vertices", () => {
  test("addVertex creates vertices, merges within tolerance, and rejects non-finite coords or conflicting ids", () => {
    const mesh = new HalfEdgeMesh();

    const v0 = mesh.addVertex({ x: 10, y: 20 });
    expect(v0.x).toBe(10);
    expect(v0.y).toBe(20);
    expect(v0.incidentEdge).toBeNull();
    expect(mesh.getVertex(v0.id)).toEqual(v0);

    // Merges when within mergeTolerance
    const merged = mesh.addVertex({ x: 10.04, y: 19.97 }, 0.1);
    expect(merged.id).toBe(v0.id);
    expect(mesh.getVertices()).toHaveLength(1);

    // Does not merge when outside mergeTolerance or tolerance omitted/zero
    const v1 = mesh.addVertex({ x: 10.5, y: 20 }, 0.1);
    expect(v1.id).not.toBe(v0.id);
    const v2 = mesh.addVertex({ x: 10, y: 20 });
    expect(v2.id).not.toBe(v0.id);
    expect(mesh.getVertices()).toHaveLength(3);

    // Explicit id support and conflict rejection
    const vNamed = mesh.addVertex({ x: 5, y: 6 }, undefined, "custom-v");
    expect(vNamed.id).toBe("custom-v");
    expect(mesh.getVertex("custom-v")).toEqual(vNamed);
    expect(mesh.addVertex({ x: 5, y: 6 }, undefined, "custom-v").id).toBe("custom-v");
    expect(mesh.addVertex({ x: 5.02, y: 6.01 }, 0.1, "custom-v").id).toBe("custom-v");
    expect(() => mesh.addVertex({ x: 7, y: 8 }, undefined, "custom-v")).toThrow();

    // Unused explicit id alongside mergeTolerance > 0 must not silently discard explicit id
    expect(() => mesh.addVertex({ x: 5.02, y: 6.01 }, 0.1, "other-id")).toThrow(/custom-v|other-id/);
    expect(mesh.getVertex("other-id")).toBeUndefined();
    const vOther = mesh.addVertex({ x: 5.5, y: 6 }, 0.1, "other-id");
    expect(vOther.id).toBe("other-id");

    // Non-finite coords rejected
    expect(() => mesh.addVertex({ x: Number.NaN, y: 0 })).toThrow();
    expect(() => mesh.addVertex({ x: 0, y: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => mesh.addVertex({ x: 0, y: 0 }, -1)).toThrow();
  });
});

describe("HalfEdgeMesh single face & lookups", () => {
  test("addFace builds twin/next/prev loops, normalizes CW winding to CCW, and exposes face/edge lookups", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 4, y: 0 });
    const v2 = mesh.addVertex({ x: 4, y: 2 });
    const v3 = mesh.addVertex({ x: 0, y: 2 });

    // Pass CW order: v0 -> v3 -> v2 -> v1; addFace must normalize to CCW (signedArea > 0)
    const face = mesh.addFace([v0.id, v3.id, v2.id, v1.id], "quad0");
    expect(face.id).toBe("quad0");
    expect(mesh.getFace("quad0")).toEqual(face);
    expect(mesh.getFaces()).toHaveLength(1);
    expect(mesh.getEdges()).toHaveLength(4);
    expect(mesh.getHalfEdges()).toHaveLength(8);

    const faceHes = mesh.getFaceHalfEdges(face.id);
    expect(faceHes).toHaveLength(4);

    // Verify CCW winding of stored face vertices
    const faceVerts = mesh.getFaceVertices(face.id);
    expect(signedArea(faceVerts)).toBeGreaterThan(0);
    const ids = faceVerts.map((v) => v.id);
    const startIdx = ids.indexOf(v0.id);
    expect(startIdx).toBeGreaterThanOrEqual(0);
    const rotated = [...ids.slice(startIdx), ...ids.slice(0, startIdx)];
    expect(rotated).toEqual([v0.id, v1.id, v2.id, v3.id]);

    // Verify interior & boundary loop pointers
    for (let i = 0; i < faceHes.length; i++) {
      const he = faceHes[i]!;
      const next = faceHes[(i + 1) % faceHes.length]!;
      const prev = faceHes[(i + faceHes.length - 1) % faceHes.length]!;
      expect(he.face).toBe(face.id);
      expect(he.next).toBe(next.id);
      expect(he.prev).toBe(prev.id);
      expect(mesh.getHalfEdgeDest(he.id).id).toBe(next.origin);

      const twin = mesh.getHalfEdge(he.twin)!;
      expect(twin).toBeDefined();
      expect(twin.twin).toBe(he.id);
      expect(twin.face).toBeNull();
      expect(twin.edge).toBe(he.edge);
      expect(twin.origin).toBe(next.origin);

      const edge = mesh.getEdge(he.edge)!;
      expect(edge.state).toBe("cross");
      const [ep0, ep1] = mesh.getEdgeEndpoints(edge.id);
      expect(new Set([ep0.id, ep1.id])).toEqual(new Set([he.origin, next.origin]));
      const mid = mesh.getEdgeMidpoint(edge.id);
      expect(mid.x).toBeCloseTo((ep0.x + ep1.x) / 2, 12);
      expect(mid.y).toBeCloseTo((ep0.y + ep1.y) / 2, 12);
    }

    // Outer boundary half-edges also form a closed 4-edge loop
    const startBoundary = mesh.getHalfEdge(faceHes[0]!.twin)!;
    const boundaryIds: string[] = [];
    let cur = startBoundary;
    for (let i = 0; i < 4; i++) {
      expect(cur.face).toBeNull();
      boundaryIds.push(cur.id);
      const next = mesh.getHalfEdge(cur.next)!;
      expect(next.prev).toBe(cur.id);
      cur = next;
    }
    expect(cur.id).toBe(startBoundary.id);
    expect(new Set(boundaryIds).size).toBe(4);
  });

  test("addFace rejects invalid polygons, duplicate/overlapping interior half-edges, and leaves mesh atomic on failure", () => {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex({ x: 0, y: 0 });
    const b = mesh.addVertex({ x: 4, y: 0 });
    const c = mesh.addVertex({ x: 4, y: 4 });
    const d = mesh.addVertex({ x: 0, y: 4 });
    const mid = mesh.addVertex({ x: 2, y: 0 });

    // < 3 vertices, duplicate vertices, unknown vertex
    expect(() => mesh.addFace([a.id, b.id])).toThrow();
    expect(() => mesh.addFace([a.id, b.id, a.id])).toThrow();
    expect(() => mesh.addFace([a.id, b.id, "missing"])).toThrow();

    // Collinear / degenerate
    expect(() => mesh.addFace([a.id, mid.id, b.id])).toThrow();

    // Concave quad
    const concave = mesh.addVertex({ x: 1, y: 1 });
    expect(() => mesh.addFace([a.id, b.id, concave.id, d.id])).toThrow();

    // Bowtie / self-intersecting quad
    expect(() => mesh.addFace([a.id, b.id, d.id, c.id])).toThrow();

    // Mesh should still be completely empty
    expect(mesh.getFaces()).toHaveLength(0);
    expect(mesh.getEdges()).toHaveLength(0);
    expect(mesh.getHalfEdges()).toHaveLength(0);

    // Add valid triangle (a, b, c)
    const f0 = mesh.addFace([a.id, b.id, c.id], "f0");
    // Duplicate face id
    expect(() => mesh.addFace([a.id, c.id, d.id], f0.id)).toThrow();
    // Duplicate / overlapping directed interior half-edge (same triangle or overlapping face on a->b)
    expect(() => mesh.addFace([a.id, b.id, d.id])).toThrow();
    // Overlapping wedge at shared vertex `a` without sharing directed edge
    const inside1 = mesh.addVertex({ x: 3, y: 1 });
    const inside2 = mesh.addVertex({ x: 3, y: 2 });
    expect(() => mesh.addFace([a.id, inside1.id, inside2.id])).toThrow();

    expect(mesh.getFaces()).toHaveLength(1);
    expect(mesh.getEdges()).toHaveLength(3);
    expect(mesh.getHalfEdges()).toHaveLength(6);
  });
});

function countBoundaryLoops(mesh: HalfEdgeMesh): number {
  const visited = new Set<string>();
  let loops = 0;
  for (const he of mesh.getHalfEdges()) {
    if (he.face !== null || visited.has(he.id)) {
      continue;
    }
    loops++;
    let cur = he;
    const limit = mesh.getHalfEdges().length + 1;
    let steps = 0;
    while (!visited.has(cur.id)) {
      expect(steps).toBeLessThan(limit);
      expect(cur.face).toBeNull();
      visited.add(cur.id);
      cur = mesh.getHalfEdge(cur.next)!;
      steps++;
    }
    expect(cur.id).toBe(he.id);
  }
  return loops;
}

function assertDcelInvariants(mesh: HalfEdgeMesh, expectedComponents = 1): void {
  const verts = mesh.getVertices();
  const hes = mesh.getHalfEdges();
  const edges = mesh.getEdges();
  const faces = mesh.getFaces();

  expect(hes.length).toBe(2 * edges.length);

  for (const he of hes) {
    const twin = mesh.getHalfEdge(he.twin)!;
    const next = mesh.getHalfEdge(he.next)!;
    const prev = mesh.getHalfEdge(he.prev)!;
    expect(twin).toBeDefined();
    expect(twin.id).not.toBe(he.id);
    expect(twin.twin).toBe(he.id);
    expect(twin.edge).toBe(he.edge);
    expect(next.prev).toBe(he.id);
    expect(prev.next).toBe(he.id);
    expect(next.origin).toBe(twin.origin);
    expect(next.face).toBe(he.face);
    expect(prev.face).toBe(he.face);
  }

  for (const edge of edges) {
    const he = mesh.getHalfEdge(edge.halfEdge)!;
    expect(he).toBeDefined();
    expect(he.edge).toBe(edge.id);
  }

  for (const face of faces) {
    const faceHes = mesh.getFaceHalfEdges(face.id);
    expect(faceHes.length).toBeGreaterThanOrEqual(3);
    for (const he of faceHes) {
      expect(he.face).toBe(face.id);
    }
  }

  for (const v of verts) {
    const expectedOut = hes.filter((h) => h.origin === v.id).map((h) => h.id);
    const actualOut = mesh.getVertexHalfEdges(v.id).map((h) => h.id);
    expect(new Set(actualOut)).toEqual(new Set(expectedOut));
    expect(actualOut.length).toBe(expectedOut.length);

    const actualEdges = mesh.getVertexEdges(v.id).map((e) => e.id);
    expect(new Set(actualEdges).size).toBe(expectedOut.length);
  }

  const boundaryLoops = countBoundaryLoops(mesh);
  if (faces.length > 0) {
    expect(verts.length - edges.length + faces.length + boundaryLoops).toBe(2 * expectedComponents);
  }
}

describe("HalfEdgeMesh multi-face topology, circulators & Euler invariants", () => {
  test("shared edges, mixed polygons (quad + triangles), vertex circulators, and findEdgeBetween", () => {
    const mesh = new HalfEdgeMesh();
    // 2x1 quad plus a triangle roof on top:
    // v3(0,2) --- v2(2,2) --- v5(4,2)
    //   |           |           |
    // v0(0,0) --- v1(2,0) --- v4(4,0)
    // plus roof triangle (v3, v2, v6(1,3.5)) and (v2, v5, v6) -> wait: (v2,v5,v6) shares v2->v6!
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 2, y: 0 });
    const v2 = mesh.addVertex({ x: 2, y: 2 });
    const v3 = mesh.addVertex({ x: 0, y: 2 });
    const v4 = mesh.addVertex({ x: 4, y: 0 });
    const v5 = mesh.addVertex({ x: 4, y: 2 });
    const v6 = mesh.addVertex({ x: 2, y: 4 });

    mesh.addFace([v0.id, v1.id, v2.id, v3.id]);
    mesh.addFace([v1.id, v4.id, v5.id, v2.id]);
    mesh.addFace([v3.id, v2.id, v6.id]);
    mesh.addFace([v2.id, v5.id, v6.id]);

    // V = 7, E = 10, F = 4, B = 1 => 7 - 10 + 4 + 1 = 2
    expect(mesh.getVertices()).toHaveLength(7);
    expect(mesh.getEdges()).toHaveLength(10);
    expect(mesh.getFaces()).toHaveLength(4);
    assertDcelInvariants(mesh);

    // Central vertex v2 has degree 4 (connected to v1, v5, v6, v3)
    const v2Edges = mesh.getVertexEdges(v2.id);
    expect(v2Edges).toHaveLength(4);
    const v2Hes = mesh.getVertexHalfEdges(v2.id);
    expect(v2Hes).toHaveLength(4);
    expect(v2Hes.every((h) => h.face !== null)).toBe(true); // v2 is strictly interior!

    // findEdgeBetween works in both directions and returns null when absent
    const e12 = mesh.findEdgeBetween(v1.id, v2.id);
    expect(e12).not.toBeNull();
    expect(mesh.findEdgeBetween(v2.id, v1.id)?.id).toBe(e12!.id);
    expect(mesh.findEdgeBetween(v0.id, v5.id)).toBeNull();
    expect(mesh.findEdgeBetween(v0.id, "nonexistent")).toBeNull();
  });

  test("pinch vertices and annular hole boundary loops preserve twin/next/prev and Euler invariants", () => {
    // 1. Pinch vertex at origin: two quads touching only at (0, 0)
    const mesh = new HalfEdgeMesh();
    const o = mesh.addVertex({ x: 0, y: 0 });
    const a = mesh.addVertex({ x: 2, y: 0 });
    const b = mesh.addVertex({ x: 2, y: 2 });
    const c = mesh.addVertex({ x: 0, y: 2 });
    const d = mesh.addVertex({ x: -2, y: 0 });
    const e = mesh.addVertex({ x: -2, y: -2 });
    const f = mesh.addVertex({ x: 0, y: -2 });

    mesh.addFace([o.id, a.id, b.id, c.id]);
    mesh.addFace([o.id, d.id, e.id, f.id]);

    expect(mesh.getVertexHalfEdges(o.id)).toHaveLength(4);
    expect(countBoundaryLoops(mesh)).toBe(1);
    assertDcelInvariants(mesh, 1);

    // Bridge Quadrant IV between `a`, `o`, `f`, and new `g(2, -2)`
    const g = mesh.addVertex({ x: 2, y: -2 });
    mesh.addFace([o.id, f.id, g.id, a.id]);
    expect(mesh.getVertexHalfEdges(o.id)).toHaveLength(4);
    expect(countBoundaryLoops(mesh)).toBe(1);
    assertDcelInvariants(mesh, 1);

    // 2. Square annulus (4 quads surrounding an inner square hole -> 2 boundary loops)
    const ring = new HalfEdgeMesh();
    const i0 = ring.addVertex({ x: -1, y: -1 });
    const i1 = ring.addVertex({ x: 1, y: -1 });
    const i2 = ring.addVertex({ x: 1, y: 1 });
    const i3 = ring.addVertex({ x: -1, y: 1 });
    const o0 = ring.addVertex({ x: -2, y: -2 });
    const o1 = ring.addVertex({ x: 2, y: -2 });
    const o2 = ring.addVertex({ x: 2, y: 2 });
    const o3 = ring.addVertex({ x: -2, y: 2 });

    ring.addFace([o0.id, o1.id, i1.id, i0.id]);
    ring.addFace([o1.id, o2.id, i2.id, i1.id]);
    ring.addFace([o2.id, o3.id, i3.id, i2.id]);
    ring.addFace([o3.id, o0.id, i0.id, i3.id]);

    expect(countBoundaryLoops(ring)).toBe(2);
    assertDcelInvariants(ring, 1);
  });
});

describe("HalfEdgeMesh moveVertex deformation & rollback", () => {
  test("moveVertex deforms shared multi-face vertex and rolls back cleanly on invalid geometry", () => {
    const mesh = new HalfEdgeMesh();
    // 2x2 quad grid centered at `c(2, 2)`
    const v00 = mesh.addVertex({ x: 0, y: 0 });
    const v10 = mesh.addVertex({ x: 2, y: 0 });
    const v20 = mesh.addVertex({ x: 4, y: 0 });
    const v01 = mesh.addVertex({ x: 0, y: 2 });
    const c = mesh.addVertex({ x: 2, y: 2 });
    const v21 = mesh.addVertex({ x: 4, y: 2 });
    const v02 = mesh.addVertex({ x: 0, y: 4 });
    const v12 = mesh.addVertex({ x: 2, y: 4 });
    const v22 = mesh.addVertex({ x: 4, y: 4 });

    mesh.addFace([v00.id, v10.id, c.id, v01.id]);
    mesh.addFace([v10.id, v20.id, v21.id, c.id]);
    mesh.addFace([v01.id, c.id, v12.id, v02.id]);
    mesh.addFace([c.id, v21.id, v22.id, v12.id]);

    // Valid deformation keeping all 4 quads strictly convex & positive area
    mesh.moveVertex(c.id, { x: 2.3, y: 1.7 });
    expect(mesh.getVertex(c.id)).toMatchObject({ x: 2.3, y: 1.7 });
    assertDcelInvariants(mesh);

    // Invalid: unknown vertex & non-finite coords
    expect(() => mesh.moveVertex("missing", { x: 1, y: 1 })).toThrow();
    expect(() => mesh.moveVertex(c.id, { x: Number.NaN, y: 1 })).toThrow();
    expect(() => mesh.moveVertex(c.id, { x: 1, y: Number.POSITIVE_INFINITY })).toThrow();
    expect(mesh.getVertex(c.id)).toMatchObject({ x: 2.3, y: 1.7 });

    // Invalid: moves `c` past diagonal (v12-v21) making top-right quad concave (3, 3) -> wait: (3.5, 3.5) crosses (2,4)-(4,2)
    expect(() => mesh.moveVertex(c.id, { x: 3.5, y: 3.5 })).toThrow();
    expect(mesh.getVertex(c.id)).toMatchObject({ x: 2.3, y: 1.7 });

    // Invalid: moves `c` outside grid causing flipped winding / bowtie
    expect(() => mesh.moveVertex(c.id, { x: 5, y: 2 })).toThrow();
    expect(mesh.getVertex(c.id)).toMatchObject({ x: 2.3, y: 1.7 });

    // Invalid: collinear edge (c at (2, 4) collapses top-left and top-right edges or aligns with v12)
    expect(() => mesh.moveVertex(c.id, { x: 2, y: 4 })).toThrow();
    expect(mesh.getVertex(c.id)).toMatchObject({ x: 2.3, y: 1.7 });
  });

  test("moveVertex rejects crossing non-incident edges/faces, landing in another face, or swallowing a face, and rolls back cleanly", () => {
    // C-shaped mesh: bottom arm f0, left spine f1, top arm f2
    const mesh = new HalfEdgeMesh();
    const b0 = mesh.addVertex({ x: 0, y: 0 });
    const b1 = mesh.addVertex({ x: 4, y: 0 });
    const b2 = mesh.addVertex({ x: 4, y: 1 });
    const b3 = mesh.addVertex({ x: 1, y: 1 });
    const t0 = mesh.addVertex({ x: 0, y: 3 });
    const t1 = mesh.addVertex({ x: 1, y: 3 });
    const t2 = mesh.addVertex({ x: 6, y: 3.2 });
    const t3 = mesh.addVertex({ x: 6, y: 4 });
    const t4 = mesh.addVertex({ x: 0, y: 4 });

    mesh.addFace([b0.id, b1.id, b2.id, b3.id]);
    mesh.addFace([b0.id, b3.id, t1.id, t0.id]);
    mesh.addFace([t0.id, t1.id, t2.id, t3.id, t4.id]);

    // 1. Move b2 across gap so it lands inside top arm f2 (while f0 stays strictly convex)
    expect(() => mesh.moveVertex(b2.id, { x: 4, y: 3.5 })).toThrow();
    expect(mesh.getVertex(b2.id)).toMatchObject({ x: 4, y: 1 });

    // 2. Move b2 completely past top arm f2 so b2 is outside f2, yet incident edges cross f2 (f0 stays strictly convex)
    expect(() => mesh.moveVertex(b2.id, { x: 5.5, y: 5 })).toThrow();
    expect(mesh.getVertex(b2.id)).toMatchObject({ x: 4, y: 1 });

    // 3. Move b2 onto another face's vertex t2 (f0 stays strictly convex)
    expect(() => mesh.moveVertex(b2.id, { x: 6, y: 3.2 })).toThrow();
    expect(mesh.getVertex(b2.id)).toMatchObject({ x: 4, y: 1 });
    assertDcelInvariants(mesh, 1);

    // 4. Separate triangle f0 swallowing a smaller triangle f1 with zero edge intersections
    const twoTris = new HalfEdgeMesh();
    const p0 = twoTris.addVertex({ x: -2, y: 0 });
    const p1 = twoTris.addVertex({ x: 4, y: 0 });
    const tip = twoTris.addVertex({ x: 1, y: 1 });
    twoTris.addFace([p0.id, p1.id, tip.id]);

    const q0 = twoTris.addVertex({ x: 0, y: 2 });
    const q1 = twoTris.addVertex({ x: 2, y: 2 });
    const q2 = twoTris.addVertex({ x: 1, y: 3 });
    twoTris.addFace([q0.id, q1.id, q2.id]);

    expect(() => twoTris.moveVertex(tip.id, { x: 1, y: 10 })).toThrow();
    expect(twoTris.getVertex(tip.id)).toMatchObject({ x: 1, y: 1 });
    assertDcelInvariants(twoTris, 2);
  });
});

describe("HalfEdgeMesh deleteFace cleanup & boundary repair", () => {
  test("deleteFace removes unshared edges, prunes isolated vertices, creates holes/pinches cleanly, and repairs boundary loops", () => {
    // Build 3x3 quad grid
    const mesh = new HalfEdgeMesh();
    const gridVerts: string[][] = [];
    for (let r = 0; r <= 3; r++) {
      const row: string[] = [];
      for (let c = 0; c <= 3; c++) {
        row.push(mesh.addVertex({ x: c, y: r }).id);
      }
      gridVerts.push(row);
    }
    const faceIds: string[][] = [];
    for (let r = 0; r < 3; r++) {
      const row: string[] = [];
      for (let c = 0; c < 3; c++) {
        const f = mesh.addFace([
          gridVerts[r]![c]!,
          gridVerts[r]![c + 1]!,
          gridVerts[r + 1]![c + 1]!,
          gridVerts[r + 1]![c]!,
        ]);
        row.push(f.id);
      }
      faceIds.push(row);
    }

    expect(() => mesh.deleteFace("missing")).toThrow();

    // 1. Delete center face (1,1) -> creates a hole (2 boundary loops), no vertices pruned
    mesh.deleteFace(faceIds[1]![1]!);
    expect(mesh.getFace(faceIds[1]![1]!)).toBeUndefined();
    expect(mesh.getFaces()).toHaveLength(8);
    expect(mesh.getVertices()).toHaveLength(16);
    expect(countBoundaryLoops(mesh)).toBe(2);
    assertDcelInvariants(mesh, 1);

    // 2. Delete corner face (0,0) -> prunes outer corner vertex (0,0) and its 2 unshared edges
    mesh.deleteFace(faceIds[0]![0]!);
    expect(mesh.getVertex(gridVerts[0]![0]!)).toBeUndefined();
    expect(mesh.getVertices()).toHaveLength(15);
    expect(mesh.getFaces()).toHaveLength(7);
    assertDcelInvariants(mesh, 1);

    // 3. On a fresh 2x2 grid, delete two opposite faces -> creates a pinch vertex at center
    const grid2 = new HalfEdgeMesh();
    const p: string[][] = [];
    for (let r = 0; r <= 2; r++) {
      const row: string[] = [];
      for (let c = 0; c <= 2; c++) {
        row.push(grid2.addVertex({ x: c, y: r }).id);
      }
      p.push(row);
    }
    const f00 = grid2.addFace([p[0]![0]!, p[0]![1]!, p[1]![1]!, p[1]![0]!]);
    const f01 = grid2.addFace([p[0]![1]!, p[0]![2]!, p[1]![2]!, p[1]![1]!]);
    const f10 = grid2.addFace([p[1]![0]!, p[1]![1]!, p[2]![1]!, p[2]![0]!]);
    const f11 = grid2.addFace([p[1]![1]!, p[1]![2]!, p[2]![2]!, p[2]![1]!]);

    grid2.deleteFace(f01.id);
    grid2.deleteFace(f10.id);
    expect(grid2.getFaces()).toHaveLength(2);
    expect(grid2.getEdges()).toHaveLength(8);
    expect(grid2.getVertices()).toHaveLength(7);
    expect(countBoundaryLoops(grid2)).toBe(1);
    assertDcelInvariants(grid2, 1);

    // Deleting remaining faces leaves empty mesh
    grid2.deleteFace(f00.id);
    grid2.deleteFace(f11.id);
    expect(grid2.getFaces()).toHaveLength(0);
    expect(grid2.getEdges()).toHaveLength(0);
    expect(grid2.getHalfEdges()).toHaveLength(0);
    expect(grid2.getVertices()).toHaveLength(0);
  });
});

describe("HalfEdgeMesh edge states & findNearestEdge", () => {
  test("edge states enforce implicit boundary wall and support cross/wall/straight transitions", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 10, y: 0 });
    const v2 = mesh.addVertex({ x: 10, y: 10 });
    const v3 = mesh.addVertex({ x: 0, y: 10 });
    const v4 = mesh.addVertex({ x: 20, y: 0 });
    const v5 = mesh.addVertex({ x: 20, y: 10 });

    const f0 = mesh.addFace([v0.id, v1.id, v2.id, v3.id]);
    const shared = mesh.findEdgeBetween(v1.id, v2.id)!;
    const outer = mesh.findEdgeBetween(v0.id, v1.id)!;

    // Before adding second face, `shared` is still a boundary edge => effective state is "wall"
    expect(mesh.isBoundaryEdge(shared.id)).toBe(true);
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("wall");

    // Add adjacent face => `shared` becomes interior edge with default "cross"
    mesh.addFace([v1.id, v4.id, v5.id, v2.id]);
    expect(mesh.isBoundaryEdge(shared.id)).toBe(false);
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("cross");

    // Interior edge toggles & sets
    expect(mesh.toggleEdgeState(shared.id)).toBe("wall");
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("wall");
    expect(mesh.toggleEdgeState(shared.id)).toBe("cross");
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("cross");

    mesh.setEdgeState(shared.id, "straight");
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("straight");
    expect(mesh.toggleEdgeState(shared.id)).toBe("cross");
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("cross");

    // Boundary edge stays "wall" and ignores set/toggle
    expect(mesh.isBoundaryEdge(outer.id)).toBe(true);
    expect(mesh.getEffectiveEdgeState(outer.id)).toBe("wall");
    mesh.setEdgeState(outer.id, "straight");
    expect(mesh.getEffectiveEdgeState(outer.id)).toBe("wall");
    expect(mesh.toggleEdgeState(outer.id)).toBe("wall");
    expect(mesh.getEffectiveEdgeState(outer.id)).toBe("wall");

    // Deleting f0 turns `shared` back into a boundary edge -> effective state becomes "wall"
    mesh.deleteFace(f0.id);
    expect(mesh.isBoundaryEdge(shared.id)).toBe(true);
    expect(mesh.getEffectiveEdgeState(shared.id)).toBe("wall");

    // Unknown edge throws
    expect(() => mesh.isBoundaryEdge("missing")).toThrow();
    expect(() => mesh.getEffectiveEdgeState("missing")).toThrow();
    expect(() => mesh.setEdgeState("missing", "wall")).toThrow();
    expect(() => mesh.toggleEdgeState("missing")).toThrow();
  });

  test("findNearestEdge uses true point-to-segment distance and honors maxDistance", () => {
    const empty = new HalfEdgeMesh();
    expect(empty.findNearestEdge({ x: 0, y: 0 })).toBeNull();

    const mesh = new HalfEdgeMesh();
    // Very long horizontal base edge of length 500 to verify perpendicular distance vs ellipse bug
    const a = mesh.addVertex({ x: 0, y: 0 });
    const b = mesh.addVertex({ x: 500, y: 0 });
    const c = mesh.addVertex({ x: 250, y: 300 });
    mesh.addFace([a.id, b.id, c.id]);

    const bottom = mesh.findEdgeBetween(a.id, b.id)!;
    const right = mesh.findEdgeBetween(b.id, c.id)!;

    // Point at (250, 20): true perpendicular distance to `bottom` is 20
    expect(mesh.findNearestEdge({ x: 250, y: 20 }, 10)).toBeNull();
    const hit = mesh.findNearestEdge({ x: 250, y: 20 }, 25);
    expect(hit).not.toBeNull();
    expect(hit!.edge.id).toBe(bottom.id);
    expect(hit!.distance).toBeCloseTo(20, 9);

    // Closest to `right` edge endpoint `b` from outside (503, -4) -> distance 5
    const hitRightOrBottom = mesh.findNearestEdge({ x: 503, y: -4 });
    expect(hitRightOrBottom).not.toBeNull();
    expect(hitRightOrBottom!.distance).toBeCloseTo(5, 9);

    // Closer to interior of `right` edge
    const midRight = mesh.getEdgeMidpoint(right.id);
    const hitRight = mesh.findNearestEdge({ x: midRight.x + 1, y: midRight.y + 1 }, 5);
    expect(hitRight).not.toBeNull();
    expect(hitRight!.edge.id).toBe(right.id);

    expect(() => mesh.findNearestEdge({ x: Number.NaN, y: 0 })).toThrow();
    expect(() => mesh.findNearestEdge({ x: 0, y: 0 }, -1)).toThrow();
  });

  test("supports polygon-agnostic faces (pentagon + hexagon + triangles) with Euler invariants", () => {
    const mesh = new HalfEdgeMesh();
    // Regular-ish hexagon with a triangle attached on one edge and a pentagon on another
    const h0 = mesh.addVertex({ x: 1, y: 0 });
    const h1 = mesh.addVertex({ x: 0.5, y: 0.866 });
    const h2 = mesh.addVertex({ x: -0.5, y: 0.866 });
    const h3 = mesh.addVertex({ x: -1, y: 0 });
    const h4 = mesh.addVertex({ x: -0.5, y: -0.866 });
    const h5 = mesh.addVertex({ x: 0.5, y: -0.866 });

    const hex = mesh.addFace([h0.id, h1.id, h2.id, h3.id, h4.id, h5.id]);
    expect(mesh.getFaceVertices(hex.id)).toHaveLength(6);

    // Attach triangle on edge (h0, h1)
    const tTip = mesh.addVertex({ x: 1.8, y: 0.9 });
    const tri = mesh.addFace([h0.id, tTip.id, h1.id]);
    expect(mesh.getFaceVertices(tri.id)).toHaveLength(3);

    // Attach convex pentagon on edge (h3, h4)
    const p1 = mesh.addVertex({ x: -1.8, y: -0.2 });
    const p2 = mesh.addVertex({ x: -1.9, y: -0.9 });
    const p3 = mesh.addVertex({ x: -1.1, y: -1.3 });
    const pent = mesh.addFace([h3.id, p1.id, p2.id, p3.id, h4.id]);
    expect(mesh.getFaceVertices(pent.id)).toHaveLength(5);

    assertDcelInvariants(mesh, 1);
  });

  test("getFaceCentroid returns the vertex average of a face and rejects unknown face IDs", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 6, y: 0 });
    const v2 = mesh.addVertex({ x: 6, y: 4 });
    const v3 = mesh.addVertex({ x: 0, y: 4 });
    const quad = mesh.addFace([v0.id, v1.id, v2.id, v3.id]);

    const v4 = mesh.addVertex({ x: 9, y: 2 });
    const tri = mesh.addFace([v1.id, v4.id, v2.id]);

    expect(mesh.getFaceCentroid(quad.id)).toEqual({ x: 3, y: 2 });
    expect(mesh.getFaceCentroid(tri.id)).toEqual({ x: 7, y: 2 });
    expect(() => mesh.getFaceCentroid("missing-face")).toThrow();
  });
});

describe("HalfEdgeMesh crossing chirality", () => {
  test("isCrossingChirality validates only 'left' and 'right', and interior cross edges default to 'left', set, and flip", () => {
    expect(isCrossingChirality("left")).toBe(true);
    expect(isCrossingChirality("right")).toBe(true);
    expect(isCrossingChirality("up")).toBe(false);
    expect(isCrossingChirality(null)).toBe(false);
    expect(isCrossingChirality(undefined)).toBe(false);

    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 10, y: 0 });
    const v2 = mesh.addVertex({ x: 10, y: 10 });
    const v3 = mesh.addVertex({ x: 0, y: 10 });
    const v4 = mesh.addVertex({ x: 20, y: 0 });
    const v5 = mesh.addVertex({ x: 20, y: 10 });
    mesh.addFace([v0.id, v1.id, v2.id, v3.id]);
    mesh.addFace([v1.id, v4.id, v5.id, v2.id]);

    const shared = mesh.findEdgeBetween(v1.id, v2.id)!;
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");
    expect(shared.chirality).toBeUndefined();

    mesh.setEdgeChirality(shared.id, "right");
    expect(mesh.getEdgeChirality(shared.id)).toBe("right");
    expect(shared.chirality).toBe("right");

    mesh.setEdgeChirality(shared.id, "left");
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");
    expect(shared.chirality).toBeUndefined();

    expect(mesh.flipEdgeChirality(shared.id)).toBe("right");
    expect(mesh.getEdgeChirality(shared.id)).toBe("right");
    expect(mesh.flipEdgeChirality(shared.id)).toBe("left");
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");
    expect(isCoreCrossingChirality("right")).toBe(true);
  });

  test("rejects chirality on boundary/non-cross/invalid inputs and clears chirality when leaving 'cross'", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 10, y: 0 });
    const v2 = mesh.addVertex({ x: 10, y: 10 });
    const v3 = mesh.addVertex({ x: 0, y: 10 });
    const v4 = mesh.addVertex({ x: 20, y: 0 });
    const v5 = mesh.addVertex({ x: 20, y: 10 });
    mesh.addFace([v0.id, v1.id, v2.id, v3.id]);
    mesh.addFace([v1.id, v4.id, v5.id, v2.id]);

    const shared = mesh.findEdgeBetween(v1.id, v2.id)!;
    const boundary = mesh.findEdgeBetween(v0.id, v1.id)!;

    expect(() => mesh.setEdgeChirality(shared.id, "bogus" as unknown as CrossingChirality)).toThrow();
    expect(() => mesh.setEdgeChirality(boundary.id, "right")).toThrow();
    expect(() => mesh.flipEdgeChirality(boundary.id)).toThrow();
    expect(() => mesh.getEdgeChirality("missing")).toThrow();

    mesh.setEdgeChirality(shared.id, "right");
    expect(mesh.getEdgeChirality(shared.id)).toBe("right");

    // Leaving "cross" -> "wall" clears chirality
    mesh.setEdgeState(shared.id, "wall");
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");
    expect(shared.chirality).toBeUndefined();
    expect(() => mesh.setEdgeChirality(shared.id, "right")).toThrow();
    expect(() => mesh.flipEdgeChirality(shared.id)).toThrow();

    // Restoring to "cross" keeps cleared default "left"
    mesh.setEdgeState(shared.id, "cross");
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");

    // Leaving "cross" -> "straight" also clears chirality
    mesh.setEdgeChirality(shared.id, "right");
    mesh.setEdgeState(shared.id, "straight");
    expect(mesh.getEdgeChirality(shared.id)).toBe("left");
    expect(shared.chirality).toBeUndefined();
    expect(() => mesh.setEdgeChirality(shared.id, "right")).toThrow();
  });

  test("validateEdgeChirality normalizes 'left' to undefined, preserves 'right', and rejects invalid/non-cross", () => {
    expect(validateEdgeChirality("wall", undefined, "edgeStates[0]")).toBeUndefined();
    expect(validateEdgeChirality("cross", undefined, "edgeStates[0]")).toBeUndefined();
    expect(validateEdgeChirality("cross", "left", "edgeStates[0]")).toBeUndefined();
    expect(validateCoreEdgeChirality("cross", "right", "edgeStates[0]")).toBe("right");

    expect(() => validateEdgeChirality("cross", "up", "edgeStates[2]")).toThrow(
      'Invalid crossing chirality "up" at edgeStates[2]; expected "left" or "right"',
    );
    expect(() => validateEdgeChirality("wall", "right", "edgeStates[1]")).toThrow(/cross/i);
    expect(() => validateEdgeChirality("straight", "left", "edgeStates[3]")).toThrow(/cross/i);
  });

  test("a welded seam survives state changes and is dropped when the edge becomes a boundary", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const shared = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    expect(shared.seam).toBeUndefined();

    mesh.setEdgeSeam(shared.id, true);
    for (const state of ["wall", "cross", "straight"] as const) {
      mesh.setEdgeState(shared.id, state);
      expect(shared.seam).toBe(true);
    }
    mesh.setEdgeSeam(shared.id, false);
    expect("seam" in shared).toBe(false);
    expect(() => mesh.setEdgeSeam(boundary.id, true)).toThrow(/boundary/);

    mesh.setEdgeSeam(shared.id, true);
    const face = mesh.getFaces()[1]!;
    const corners = mesh.getFaceVertices(face.id).map((v) => ({ id: v.id, x: v.x, y: v.y }));
    mesh.deleteFace(face.id);
    expect(mesh.isBoundaryEdge(shared.id)).toBe(true);
    for (const c of corners) {
      mesh.addVertex(c, 0, c.id);
    }
    mesh.addFace(corners.map((c) => c.id));
    expect(mesh.isBoundaryEdge(shared.id)).toBe(false);
    expect(shared.seam).toBeUndefined();
  });

  test("boundary cut flags enforce boundary-only, clear corner overrides, and prune on addFace", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100, margin: 0 });
    const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!;
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    const [b0, b1] = mesh.getEdgeEndpoints(boundary.id);

    expect(() => mesh.setEdgeCut(interior.id, true)).toThrow(/boundary/);
    expect(mesh.toggleEdgeCut(interior.id)).toBe(false);

    mesh.setEdgeCornerStyle(boundary.id, "pike");
    mesh.setVertexCornerStyle(b0.id, "sharp");
    expect(mesh.hasWallCornerAtVertex(b0.id)).toBe(true);

    expect(mesh.toggleEdgeCut(boundary.id)).toBe(true);
    expect(mesh.isEdgeCut(boundary.id)).toBe(true);
    expect(mesh.getEdgeCornerStyle(boundary.id)).toBeUndefined();
    expect(mesh.getVertexCornerStyle(b0.id)).toBeUndefined();
    expect(mesh.hasWallCornerAtVertex(b0.id)).toBe(false);
    expect(() => mesh.setEdgeCornerStyle(boundary.id, "round")).toThrow(/cut/);

    // Adding a face across the cut edge turns it interior and prunes `cut`
    const face = mesh.getFaces()[0]!;
    const faceVerts = mesh.getFaceVertices(face.id);
    const outDir = (() => {
      const mid = mesh.getEdgeMidpoint(boundary.id);
      const cen = mesh.getFaceCentroid(face.id);
      return { x: mid.x - cen.x, y: mid.y - cen.y };
    })();
    void faceVerts;
    const nv0 = mesh.addVertex({ x: b0.x + outDir.x, y: b0.y + outDir.y });
    const nv1 = mesh.addVertex({ x: b1.x + outDir.x, y: b1.y + outDir.y });
    mesh.addFace([b0.id, b1.id, nv1.id, nv0.id]);
    expect(mesh.isBoundaryEdge(boundary.id)).toBe(false);
    expect(mesh.isEdgeCut(boundary.id)).toBe(false);
    expect(boundary.cut).toBeUndefined();
  });
});
