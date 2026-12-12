import { describe, expect, test } from "bun:test";
import { generateMatrixMesh, HalfEdgeMesh } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import {
  DEFAULT_SYMMETRY_CONFIG,
  addSymmetricFaces,
  computeSymmetricVertexMoves,
  constrainSymmetricPosition,
  findSymmetricCrossEdges,
  findSymmetricEdges,
  findSymmetricFaces,
  findSymmetricVertices,
  getSymmetryAxes,
  getSymmetryTransforms,
  resolveSymmetryConfig,
} from "../symmetry.ts";
import type { SymmetryConfig } from "../symmetry.ts";

function sym(patch: Partial<SymmetryConfig>): SymmetryConfig {
  return resolveSymmetryConfig({ ...DEFAULT_SYMMETRY_CONFIG, ...patch });
}

function images(config: SymmetryConfig, p: Vec2): Vec2[] {
  return getSymmetryTransforms(config).map((t) => t.apply(p));
}

function close(points: readonly Vec2[], expected: readonly Vec2[]): void {
  expect(points).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(points[i]!.x).toBeCloseTo(expected[i]!.x, 9);
    expect(points[i]!.y).toBeCloseTo(expected[i]!.y, 9);
  }
}

describe("symmetry config", () => {
  test("defaults to off at the origin with angle 0", () => {
    expect(DEFAULT_SYMMETRY_CONFIG).toEqual({ mode: "off", order: 6, origin: { x: 0, y: 0 }, angleDeg: 0 });
  });

  test("clamps the order to 2..16 and rejects bad values", () => {
    expect(resolveSymmetryConfig({ order: 40 }).order).toBe(16);
    expect(resolveSymmetryConfig({ order: 1 }).order).toBe(2);
    expect(resolveSymmetryConfig({ order: 5.6 }).order).toBe(6);
    expect(() => resolveSymmetryConfig({ mode: "c7" as never })).toThrow();
    expect(() => resolveSymmetryConfig({ origin: { x: Number.NaN, y: 0 } })).toThrow();
    expect(() => resolveSymmetryConfig({ angleDeg: Number.POSITIVE_INFINITY })).toThrow();
  });
});

describe("symmetry transforms", () => {
  test("off is the identity only", () => {
    close(images(sym({ mode: "off" }), { x: 3, y: 4 }), [{ x: 3, y: 4 }]);
  });

  test("D1 mirrors across the axis through the origin at angleDeg", () => {
    // angle 0 = axis along +x, so the mirror flips y.
    close(images(sym({ mode: "d1" }), { x: 3, y: 4 }), [
      { x: 3, y: 4 },
      { x: 3, y: -4 },
    ]);
    // angle 90 around origin (10, 0): mirror flips x about x = 10.
    close(images(sym({ mode: "d1", angleDeg: 90, origin: { x: 10, y: 0 } }), { x: 13, y: 4 }), [
      { x: 13, y: 4 },
      { x: 7, y: 4 },
    ]);
  });

  test("D2 produces the four Klein-group images", () => {
    close(images(sym({ mode: "d2" }), { x: 3, y: 4 }), [
      { x: 3, y: 4 },
      { x: 3, y: -4 },
      { x: -3, y: 4 },
      { x: -3, y: -4 },
    ]);
  });

  test("Cn rotates by 360/n around the origin", () => {
    close(images(sym({ mode: "cn", order: 4, origin: { x: 1, y: 1 } }), { x: 2, y: 1 }), [
      { x: 2, y: 1 },
      { x: 1, y: 2 },
      { x: 0, y: 1 },
      { x: 1, y: 0 },
    ]);
  });

  test("Dn adds n mirrors to the n rotations", () => {
    const pts = images(sym({ mode: "dn", order: 3 }), { x: 1, y: 0.2 });
    expect(pts).toHaveLength(6);
    for (const p of pts) {
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(Math.hypot(1, 0.2), 9);
    }
    expect(getSymmetryTransforms(sym({ mode: "dn", order: 3 })).filter((t) => t.kind === "reflection")).toHaveLength(3);
  });

  test("reports mirror axes and rotation rays for overlays", () => {
    expect(getSymmetryAxes(sym({ mode: "off" }))).toEqual({ mirrorAnglesDeg: [], rayAnglesDeg: [], center: null });
    expect(getSymmetryAxes(sym({ mode: "d1", angleDeg: 30 })).mirrorAnglesDeg).toEqual([30]);
    expect(getSymmetryAxes(sym({ mode: "d2", angleDeg: 30 })).mirrorAnglesDeg).toEqual([30, 120]);
    const cn = getSymmetryAxes(sym({ mode: "cn", order: 4, angleDeg: 10, origin: { x: 5, y: 6 } }));
    expect(cn.rayAnglesDeg).toEqual([10, 100, 190, 280]);
    expect(cn.center).toEqual({ x: 5, y: 6 });
    expect(getSymmetryAxes(sym({ mode: "dn", order: 3 })).mirrorAnglesDeg).toEqual([0, 60, 120]);
  });
});

function squareAt(cx: number, cy: number, h: number): Vec2[] {
  return [
    { x: cx - h, y: cy - h },
    { x: cx + h, y: cy - h },
    { x: cx + h, y: cy + h },
    { x: cx - h, y: cy + h },
  ];
}

describe("addSymmetricFaces", () => {
  test("adds the mirrored copy in D1", () => {
    const mesh = new HalfEdgeMesh();
    const result = addSymmetricFaces(mesh, squareAt(5, 10, 2), sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getFaces()).toHaveLength(2);
    expect(mesh.getVertices()).toHaveLength(8);
  });

  test("welds copies that touch across the axis", () => {
    const mesh = new HalfEdgeMesh();
    // Left edge sits 0.1 from the vertical axis: it is snapped onto it and shared with the mirror copy.
    const poly = [
      { x: 0.1, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0.1, y: 4 },
    ];
    const result = addSymmetricFaces(mesh, poly, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getFaces()).toHaveLength(2);
    expect(mesh.getVertices()).toHaveLength(6);
    const onAxis = mesh.getVertices().filter((v) => v.x === 0);
    expect(onAxis).toHaveLength(2);
  });

  test("deduplicates a face that straddles the axis symmetrically", () => {
    const mesh = new HalfEdgeMesh();
    const result = addSymmetricFaces(mesh, squareAt(0, 10, 2), sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(result).toEqual({ ok: true, faceIds: [mesh.getFaces()[0]!.id] });
    expect(mesh.getFaces()).toHaveLength(1);
  });

  test("Cn of a square centred on the origin collapses to one face", () => {
    const mesh = new HalfEdgeMesh();
    const result = addSymmetricFaces(mesh, squareAt(0, 0, 3), sym({ mode: "cn", order: 4 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getFaces()).toHaveLength(1);
  });

  test("Dn ring: 8 triangles around the center share the center vertex", () => {
    const mesh = new HalfEdgeMesh();
    const tri = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10 * Math.cos(Math.PI / 4), y: 10 * Math.sin(Math.PI / 4) },
    ];
    const result = addSymmetricFaces(mesh, tri, sym({ mode: "dn", order: 4 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getFaces()).toHaveLength(8);
    expect(mesh.getVertices()).toHaveLength(9);
  });

  test("welds copies onto existing mesh vertices", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 20, height: 10, margin: 0, origin: { x: -10, y: 0 } });
    // A square glued under the right cell's bottom edge; its mirror glues under the left cell.
    const poly = [
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 20 },
      { x: 0, y: 20 },
    ];
    const result = addSymmetricFaces(mesh, poly, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getFaces()).toHaveLength(4);
    expect(mesh.getVertices()).toHaveLength(9);
  });

  test("rejects the whole step when a copy overlaps another and leaves the mesh untouched", () => {
    const mesh = new HalfEdgeMesh();
    // Straddles the axis but is not symmetric, so its mirror overlaps it.
    const poly = squareAt(1, 0, 2);
    const result = addSymmetricFaces(mesh, poly, sym({ mode: "d1", angleDeg: 90 }), 0.1);
    expect(result.ok).toBe(false);
    expect(mesh.getFaces()).toHaveLength(0);
    expect(mesh.getVertices()).toHaveLength(0);
  });

  test("preserves existing 'right' crossing chiralities on untouched interior edges", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 20, height: 10, margin: 0, origin: { x: -10, y: 0 } });
    const vTop = mesh.getVertices().find((v) => v.x === 0 && v.y === 0)!.id;
    const vBot = mesh.getVertices().find((v) => v.x === 0 && v.y === 10)!.id;
    const interior = mesh.findEdgeBetween(vTop, vBot)!;
    mesh.setEdgeChirality(interior.id, "right");

    const poly = [
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 20 },
      { x: 0, y: 20 },
    ];
    const result = addSymmetricFaces(mesh, poly, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(result.ok).toBe(true);
    expect(mesh.getEdgeChirality(interior.id)).toBe("right");
  });
});

describe("partner matching", () => {
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 20, height: 20, margin: 0, origin: { x: -10, y: -10 } });

  function vertexAt(x: number, y: number): string {
    return mesh.getVertices().find((v) => v.x === x && v.y === y)!.id;
  }

  test("finds mirrored edges in D1, including the edge itself first", () => {
    const edge = mesh.findEdgeBetween(vertexAt(0, -10), vertexAt(10, -10))!;
    const partners = findSymmetricEdges(mesh, edge.id, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    const mirror = mesh.findEdgeBetween(vertexAt(0, -10), vertexAt(-10, -10))!;
    expect(partners).toEqual([edge.id, mirror.id]);
  });

  test("an edge on the axis is its own partner", () => {
    const edge = mesh.findEdgeBetween(vertexAt(0, -10), vertexAt(0, 0))!;
    expect(findSymmetricEdges(mesh, edge.id, sym({ mode: "d1", angleDeg: 90 }), 0.5)).toEqual([edge.id]);
  });

  test("findSymmetricCrossEdges returns only interior 'cross' partners across D1, D2, Cn, Dn, including on-axis edges", () => {
    const m = generateMatrixMesh({ rows: 2, cols: 2, width: 20, height: 20, margin: 0, origin: { x: -10, y: -10 } });
    const at = (x: number, y: number) => m.getVertices().find((v) => v.x === x && v.y === y)!.id;

    // Right interior horizontal edge (0,0)-(10,0) and left partner (-10,0)-(0,0)
    const rightHoriz = m.findEdgeBetween(at(0, 0), at(10, 0))!;
    const leftHoriz = m.findEdgeBetween(at(-10, 0), at(0, 0))!;
    const topVert = m.findEdgeBetween(at(0, -10), at(0, 0))!;
    const botVert = m.findEdgeBetween(at(0, 0), at(0, 10))!;

    // D1 across x=0: rightHoriz <-> leftHoriz, topVert is on-axis (self only)
    expect(findSymmetricCrossEdges(m, rightHoriz.id, sym({ mode: "d1", angleDeg: 90 }), 0.5)).toEqual([
      rightHoriz.id,
      leftHoriz.id,
    ]);
    expect(findSymmetricCrossEdges(m, topVert.id, sym({ mode: "d1", angleDeg: 90 }), 0.5)).toEqual([topVert.id]);

    // D2: topVert <-> botVert, rightHoriz <-> leftHoriz
    expect(findSymmetricCrossEdges(m, topVert.id, sym({ mode: "d2" }), 0.5)).toEqual([topVert.id, botVert.id]);

    // C4 / D4: all four interior edges form one orbit
    expect(new Set(findSymmetricCrossEdges(m, rightHoriz.id, sym({ mode: "cn", order: 4 }), 0.5))).toEqual(
      new Set([rightHoriz.id, leftHoriz.id, topVert.id, botVert.id]),
    );
    expect(new Set(findSymmetricCrossEdges(m, rightHoriz.id, sym({ mode: "dn", order: 4 }), 0.5))).toEqual(
      new Set([rightHoriz.id, leftHoriz.id, topVert.id, botVert.id]),
    );

    // Filter out non-cross partner & boundary edges
    m.setEdgeState(leftHoriz.id, "wall");
    expect(findSymmetricCrossEdges(m, rightHoriz.id, sym({ mode: "d1", angleDeg: 90 }), 0.5)).toEqual([rightHoriz.id]);
    const boundary = m.findEdgeBetween(at(0, -10), at(10, -10))!;
    expect(findSymmetricCrossEdges(m, boundary.id, sym({ mode: "d1", angleDeg: 90 }), 0.5)).toEqual([]);
  });

  test("finds the four outer corners in C4, the vertex itself first, and skips duplicate or missing images", () => {
    const corner = vertexAt(-10, -10);
    const partners = findSymmetricVertices(mesh, corner, sym({ mode: "cn", order: 4 }), 0.5);
    expect(partners[0]).toBe(corner);
    expect(new Set(partners)).toEqual(new Set([vertexAt(-10, -10), vertexAt(10, -10), vertexAt(10, 10), vertexAt(-10, 10)]));
    expect(findSymmetricVertices(mesh, vertexAt(0, 0), sym({ mode: "cn", order: 4 }), 0.5)).toEqual([vertexAt(0, 0)]);
    // A 45-degree image of a grid corner lands on no vertex.
    expect(findSymmetricVertices(mesh, corner, sym({ mode: "cn", order: 8 }), 0.5)).toHaveLength(4);
  });

  test("finds the four faces of a 2x2 grid in C4 and skips missing partners", () => {
    const face = mesh.getFaces()[0]!;
    expect(findSymmetricFaces(mesh, face.id, sym({ mode: "cn", order: 4 }), 0.5)).toHaveLength(4);
    // C3 images of a grid cell do not exist, so only the face itself matches.
    expect(findSymmetricFaces(mesh, face.id, sym({ mode: "cn", order: 3 }), 0.5)).toEqual([face.id]);
  });
});

describe("vertex constraints and moves", () => {
  test("pins a vertex on the rotation center", () => {
    const config = sym({ mode: "cn", order: 3, origin: { x: 2, y: 2 } });
    expect(constrainSymmetricPosition(config, { x: 2, y: 2 }, { x: 9, y: 9 }, 0.5)).toEqual({ x: 2, y: 2 });
  });

  test("slides an on-axis vertex along its mirror line", () => {
    const config = sym({ mode: "d1", angleDeg: 90 });
    const p = constrainSymmetricPosition(config, { x: 0, y: 5 }, { x: 3, y: 8 }, 0.5);
    expect(p.x).toBeCloseTo(0, 12);
    expect(p.y).toBeCloseTo(8, 12);
  });

  test("leaves off-axis vertices free and does not constrain in off mode", () => {
    expect(constrainSymmetricPosition(sym({ mode: "d1" }), { x: 4, y: 4 }, { x: 6, y: 1 }, 0.5)).toEqual({ x: 6, y: 1 });
    expect(constrainSymmetricPosition(sym({ mode: "off" }), { x: 0, y: 0 }, { x: 6, y: 1 }, 0.5)).toEqual({ x: 6, y: 1 });
  });

  test("moves the mirrored partner with the dragged vertex", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 20, height: 10, margin: 0, origin: { x: -10, y: 0 } });
    const dragged = mesh.getVertices().find((v) => v.x === 10 && v.y === 10)!;
    const partner = mesh.getVertices().find((v) => v.x === -10 && v.y === 10)!;
    const moves = computeSymmetricVertexMoves(mesh, dragged.id, { x: 12, y: 13 }, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect(moves.get(dragged.id)).toEqual({ x: 12, y: 13 });
    const p = moves.get(partner.id)!;
    expect(p.x).toBeCloseTo(-12, 9);
    expect(p.y).toBeCloseTo(13, 9);
    expect(moves.size).toBe(2);
  });

  test("best-effort: moves only the dragged vertex when partners are missing", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 10, height: 10, margin: 0, origin: { x: 3, y: 0 } });
    const v = mesh.getVertices()[0]!;
    const moves = computeSymmetricVertexMoves(mesh, v.id, { x: v.x + 1, y: v.y }, sym({ mode: "d1", angleDeg: 90 }), 0.5);
    expect([...moves.keys()]).toEqual([v.id]);
  });
});
