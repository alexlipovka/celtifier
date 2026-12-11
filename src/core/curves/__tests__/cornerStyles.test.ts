import { describe, expect, test } from "bun:test";
import { generateHexagonalMesh, generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import {
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  normalize,
  perp,
  pointInPolygon,
  pointToSegmentDistance,
  sub,
} from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { armMiddleEdges, shieldMesh, singleWallBounces } from "../../__tests__/referenceKnots.ts";
import { ARC_SAGITTA_RATIO, buildStrandCurves } from "../index.ts";
import type { StrandCurve } from "../index.ts";

function wallInNormal(mesh: HalfEdgeMesh, halfEdgeId: string): Vec2 {
  const he = mesh.getHalfEdge(halfEdgeId)!;
  const a = mesh.getVertex(he.origin)!;
  const b = mesh.getHalfEdgeDest(he.id);
  return perp(normalize(sub(b, a)));
}

function expectFinite(seg: CubicBezier): void {
  for (const p of [seg.p0, seg.p1, seg.p2, seg.p3]) {
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  }
}

function segmentsAroundStepEnd(curve: StrandCurve, stepIndex: number): [CubicBezier, CubicBezier] {
  const end = curve.stepEndSegmentIndices![stepIndex]!;
  return [curve.segments[end]!, curve.segments[(end + 1) % curve.segments.length]!];
}

describe("buildStrandCurves — pinched corners", () => {
  test("pinched single-wall bounces form a teardrop cusp that arrives and departs exactly along the wall normal", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    const topo = solveKnot(mesh);
    const pinched = buildStrandCurves(mesh, topo, { cornerStyle: "pinched" });
    const pike = buildStrandCurves(mesh, topo, { cornerStyle: "pike" });
    expect(pinched[0]!.segments).not.toEqual(pike[0]!.segments);

    const steps = topo.strands[0]!.steps;
    const bounces = singleWallBounces(steps);
    expect(bounces.length).toBeGreaterThan(0);
    for (const i of bounces) {
      const [seg, next] = segmentsAroundStepEnd(pinched[0]!, i);
      expectFinite(seg);
      const inNormal = wallInNormal(mesh, steps[i]!.targetHalfEdgeId);
      expect(dot(cubicBezierTangent(seg, 1), inNormal)).toBeCloseTo(-1, 9);
      expect(dot(cubicBezierTangent(next, 0), inNormal)).toBeCloseTo(1, 9);
    }
  });
});

describe("buildStrandCurves — per-edge corner overrides", () => {
  test("an overridden single-bounce boundary edge uses its own corner style while other walls keep the global one", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    let topo = solveKnot(mesh);
    const steps0 = topo.strands[0]!.steps;
    const target = steps0[singleWallBounces(steps0)[0]!]!.targetEdgeId;
    mesh.setEdgeCornerStyle(target, "pinched");

    topo = solveKnot(mesh);
    const curve = buildStrandCurves(mesh, topo, { cornerStyle: "round" })[0]!;
    const steps = topo.strands[0]!.steps;
    let overriddenHits = 0;
    steps.forEach((step, i) => {
      if (step.transition !== "wall") {
        return;
      }
      const inNormal = wallInNormal(mesh, step.targetHalfEdgeId);
      const [seg] = segmentsAroundStepEnd(curve, i);
      const tIn = cubicBezierTangent(seg, 1);
      if (step.targetEdgeId === target) {
        overriddenHits++;
        expect(dot(tIn, inNormal)).toBeCloseTo(-1, 9);
      } else {
        // round: tangent runs parallel to the wall
        expect(dot(tIn, inNormal)).toBeCloseTo(0, 9);
      }
    });
    expect(overriddenHits).toBe(1);
  });

  test("an interior wall override applies symmetrically to strands on both sides", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const wall = mesh.findEdgeBetween(
      mesh.getVertices().find((v) => v.x === 100 && v.y === 100)!.id,
      mesh.getVertices().find((v) => v.x === 200 && v.y === 100)!.id,
    )!.id;
    mesh.setEdgeState(wall, "wall");
    mesh.setEdgeCornerStyle(wall, "pinched");

    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo, { cornerStyle: "round" });
    let hits = 0;
    topo.strands.forEach((strand, s) => {
      strand.steps.forEach((step, i) => {
        if (step.targetEdgeId !== wall) {
          return;
        }
        hits++;
        const [seg, next] = segmentsAroundStepEnd(curves[s]!, i);
        const inNormal = wallInNormal(mesh, step.targetHalfEdgeId);
        expect(dot(cubicBezierTangent(seg, 1), inNormal)).toBeCloseTo(-1, 9);
        expect(dot(cubicBezierTangent(next, 0), inNormal)).toBeCloseTo(1, 9);
      });
    });
    expect(hits).toBe(2);
  });
});

interface WallCorner {
  readonly strandIndex: number;
  readonly stepIndex: number;
  readonly vertex: Vec2;
  readonly vertexId: string;
}

function findWallCorners(mesh: HalfEdgeMesh, topo: ReturnType<typeof solveKnot>): WallCorner[] {
  const corners: WallCorner[] = [];
  topo.strands.forEach((strand, strandIndex) => {
    const n = strand.steps.length;
    strand.steps.forEach((step, stepIndex) => {
      const prev = strand.steps[(stepIndex - 1 + n) % n]!;
      if (prev.transition !== "wall" || step.transition !== "wall") {
        return;
      }
      const vertexId =
        step.dir === 1
          ? mesh.getHalfEdgeDest(step.halfEdgeId).id
          : mesh.requireHalfEdge(step.halfEdgeId).origin;
      corners.push({ strandIndex, stepIndex, vertexId, vertex: mesh.requireVertex(vertexId) });
    });
  });
  return corners;
}

describe("buildStrandCurves — vertex corners", () => {
  test("round vertex corners keep one segment per step with an identity step-end mapping", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo);
    topo.strands.forEach((strand, s) => {
      expect(curves[s]!.segments).toHaveLength(strand.steps.length);
      expect(curves[s]!.stepEndSegmentIndices).toEqual(strand.steps.map((_, i) => i));
    });
  });

  test("sharp vertex corners on Solomon's Cross split each outer corner exactly at the mesh vertex", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const corners = findWallCorners(mesh, topo);
    expect(corners).toHaveLength(4);

    const curves = buildStrandCurves(mesh, topo, { vertexCornerStyle: "sharp" });
    const total = curves.reduce((acc, c) => acc + c.segments.length, 0);
    const steps = topo.strands.reduce((acc, s) => acc + s.steps.length, 0);
    expect(total).toBe(steps + 4);

    for (const corner of corners) {
      const curve = curves[corner.strandIndex]!;
      const end = curve.stepEndSegmentIndices![corner.stepIndex]!;
      const first = curve.segments[end - 1]!;
      const second = curve.segments[end]!;
      expect(first.p3.x).toBeCloseTo(corner.vertex.x, 9);
      expect(first.p3.y).toBeCloseTo(corner.vertex.y, 9);
      // Both legs run along the boundary walls themselves.
      expect(first.p0.x === corner.vertex.x || first.p0.y === corner.vertex.y).toBe(true);
      expect(second.p3.x === corner.vertex.x || second.p3.y === corner.vertex.y).toBe(true);
      expect(second.p0).toEqual(first.p3);
      // crisp C0 corner: perpendicular tangents at the corner point
      expect(dot(cubicBezierTangent(first, 1), cubicBezierTangent(second, 0))).toBeCloseTo(0, 9);
    }
  });
});

const HALF_SEP = 7; // (ribbonWidth 10 + crossingGap 4) / 2

function cornerPoint(curve: StrandCurve, stepIndex: number): Vec2 {
  return curve.segments[curve.stepEndSegmentIndices![stepIndex]! - 1]!.p3;
}

function chordLength(seg: CubicBezier): number {
  return dist(seg.p0, seg.p3);
}

describe("buildStrandCurves — vertex corner styles on reference knots", () => {
  test("Love Knot: sharp single-wall peaks with round heart lobes at the corner vertices", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    const topo = solveKnot(mesh);
    const curve = buildStrandCurves(mesh, topo, { cornerStyle: "sharp", vertexCornerStyle: "round" })[0]!;
    const steps = topo.strands[0]!.steps;
    expect(curve.segments).toHaveLength(steps.length);

    for (const corner of findWallCorners(mesh, topo)) {
      const seg = curve.segments[curve.stepEndSegmentIndices![corner.stepIndex]!]!;
      const prev = steps[(corner.stepIndex - 1 + steps.length) % steps.length]!;
      // Smooth along both walls: leaves parallel to the first wall, arrives parallel to the second.
      expect(dot(cubicBezierTangent(seg, 0), wallInNormal(mesh, prev.targetHalfEdgeId))).toBeCloseTo(0, 9);
      expect(dot(cubicBezierTangent(seg, 1), wallInNormal(mesh, steps[corner.stepIndex]!.targetHalfEdgeId))).toBeCloseTo(0, 9);
    }
    for (const i of singleWallBounces(steps)) {
      const [seg, next] = segmentsAroundStepEnd(curve, i);
      expect(dot(cubicBezierTangent(seg, 1), cubicBezierTangent(next, 0))).toBeLessThan(0.9);
      // The sharp peak sits on the boundary edge itself, not inset from it.
      const mid = mesh.getEdgeMidpoint(steps[i]!.targetEdgeId);
      expect(dist(seg.p3, mid)).toBeCloseTo(0, 9);
    }
  });

  test("a sharp bounce on an interior wall stays inset so strands on both sides keep apart", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const vid = (x: number, y: number): string => mesh.getVertices().find((v) => v.x === x && v.y === y)!.id;
    const wall = mesh.findEdgeBetween(vid(100, 100), vid(200, 100))!.id;
    mesh.setEdgeState(wall, "wall");
    mesh.setEdgeCornerStyle(wall, "sharp");
    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo, { cornerStyle: "round" });
    const mid = mesh.getEdgeMidpoint(wall);
    let hits = 0;
    topo.strands.forEach((strand, s) => {
      strand.steps.forEach((step, i) => {
        if (step.targetEdgeId !== wall) {
          return;
        }
        hits++;
        const [seg] = segmentsAroundStepEnd(curves[s]!, i);
        expect(dist(seg.p3, mid)).toBeCloseTo(HALF_SEP, 9);
      });
    });
    expect(hits).toBe(2);
  });

  test("Sailor's Knot: round arches with sharp outer corners", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 5, width: 500, height: 200 });
    const topo = solveKnot(mesh);
    const curve = buildStrandCurves(mesh, topo, { cornerStyle: "round", vertexCornerStyle: "sharp" })[0]!;
    const steps = topo.strands[0]!.steps;
    const corners = findWallCorners(mesh, topo);
    expect(corners).toHaveLength(4);
    expect(curve.segments).toHaveLength(steps.length + 4);
    for (const corner of corners) {
      expect(dist(cornerPoint(curve, corner.stepIndex), corner.vertex)).toBeCloseTo(0, 9);
    }
    for (const i of singleWallBounces(steps)) {
      const [seg, next] = segmentsAroundStepEnd(curve, i);
      expect(dot(cubicBezierTangent(seg, 1), cubicBezierTangent(next, 0))).toBeCloseTo(1, 9);
    }
  });

  test("Shield Knot: 8 sharp corners over runs of 3 walls, with arc-bowed middle arm edges", () => {
    const mesh = shieldMesh();
    const topo = solveKnot(mesh);
    expect(topo.strands).toHaveLength(1);
    const corners = findWallCorners(mesh, topo);
    expect(corners).toHaveLength(8);

    const plain = buildStrandCurves(mesh, topo, { vertexCornerStyle: "sharp" })[0]!;
    const steps = topo.strands[0]!.steps;
    expect(plain.segments).toHaveLength(steps.length + 8);
    for (const seg of plain.segments) {
      expect(chordLength(seg)).toBeGreaterThan(1);
    }

    // The middle edge of each arm sits between two corner vertices.
    const middleEdges = mesh
      .getEdges()
      .filter((e) => mesh.getEdgeEndpoints(e.id).every((v) => mesh.getVertexEdges(v.id).length === 2));
    expect(middleEdges).toHaveLength(4);
    for (const e of middleEdges) {
      mesh.setEdgeCornerStyle(e.id, "arc");
    }
    const curve = buildStrandCurves(mesh, topo, { vertexCornerStyle: "sharp" })[0]!;
    expect(curve.segments).toHaveLength(steps.length + 8);

    let arcs = 0;
    steps.forEach((step, i) => {
      if (!middleEdges.some((e) => e.id === step.targetEdgeId)) {
        return;
      }
      arcs++;
      const end = curve.stepEndSegmentIndices![i]!;
      const into = curve.segments[end]!;
      const outOf = curve.segments[(end + 1) % curve.segments.length]!;
      const bowed = into.p3;
      const [a, b] = mesh.getEdgeEndpoints(step.targetEdgeId);
      const span = dist(a, b);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const inNormal = wallInNormal(mesh, step.targetHalfEdgeId);
      // Flanked by sharp boundary corners, the arc bows out from the mesh edge itself.
      expect(dot(sub(bowed, mid), inNormal)).toBeCloseTo(-ARC_SAGITTA_RATIO * span, 9);
      const edgeDir = normalize(sub(b, a));
      expect(Math.abs(dot(cubicBezierTangent(into, 1), edgeDir))).toBeCloseTo(1, 9);
      expect(dot(cubicBezierTangent(into, 1), cubicBezierTangent(outOf, 0))).toBeCloseTo(1, 9);
      // Both halves lie on one circle through (V_1, A_bowed, V_2).
      const v1 = into.p0;
      const v2 = outOf.p3;
      const center = circumcenter(v1, bowed, v2);
      const r = dist(center, bowed);
      for (const seg of [into, outOf]) {
        for (const t of [0.25, 0.5, 0.75]) {
          expect(Math.abs(dist(evalCubicBezier(seg, t), center) - r) / r).toBeLessThan(2e-3);
        }
      }
    });
    expect(arcs).toBe(4);
  });

  test("every vertex corner style leaves an arc-bowed anchor G1 along the wall, on the exact arc when it has a corner point", () => {
    const mesh = shieldMesh();
    const middleEdges = armMiddleEdges(mesh);
    for (const id of middleEdges) {
      mesh.setEdgeCornerStyle(id, "arc");
    }
    const topo = solveKnot(mesh);
    const steps = topo.strands[0]!.steps;
    for (const vertexCornerStyle of ["round", "sharp", "pike", "pinched", "bevel"] as const) {
      const curve = buildStrandCurves(mesh, topo, { vertexCornerStyle })[0]!;
      let arcs = 0;
      steps.forEach((step, i) => {
        if (!middleEdges.includes(step.targetEdgeId)) {
          return;
        }
        arcs++;
        const end = curve.stepEndSegmentIndices![i]!;
        const into = curve.segments[end]!;
        const outOf = curve.segments[(end + 1) % curve.segments.length]!;
        const [a, b] = mesh.getEdgeEndpoints(step.targetEdgeId);
        const edgeDir = normalize(sub(b, a));
        expect(Math.abs(dot(cubicBezierTangent(into, 1), edgeDir))).toBeCloseTo(1, 9);
        expect(dot(cubicBezierTangent(into, 1), cubicBezierTangent(outOf, 0))).toBeCloseTo(1, 9);
        if (vertexCornerStyle === "round" || vertexCornerStyle === "bevel") {
          return;
        }
        const center = circumcenter(into.p0, into.p3, outOf.p3);
        const r = dist(center, into.p3);
        for (const seg of [into, outOf]) {
          for (const t of [0.25, 0.5, 0.75]) {
            expect(Math.abs(dist(evalCubicBezier(seg, t), center) - r) / r).toBeLessThan(2e-3);
          }
        }
      });
      expect(arcs).toBe(4);
    }
  });

  test("global arc on an interior wall falls back to round without bowing", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const wall = mesh.findEdgeBetween(
      mesh.getVertices().find((v) => v.x === 100 && v.y === 100)!.id,
      mesh.getVertices().find((v) => v.x === 200 && v.y === 100)!.id,
    )!.id;
    mesh.setEdgeState(wall, "wall");
    const topo = solveKnot(mesh);
    const arc = buildStrandCurves(mesh, topo, { cornerStyle: "arc" });
    topo.strands.forEach((strand, s) => {
      strand.steps.forEach((step, i) => {
        if (step.targetEdgeId !== wall) {
          return;
        }
        const [seg] = segmentsAroundStepEnd(arc[s]!, i);
        expect(Math.abs(seg.p3.y - 100)).toBeCloseTo(HALF_SEP, 9);
      });
    });
  });
});

describe("buildStrandCurves — vertex corner robustness", () => {
  test("1x1 quad: every style gives finite, non-degenerate segments; bevel is a straight chord", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo = solveKnot(mesh);
    for (const vertexCornerStyle of ["round", "sharp", "pike", "pinched", "bevel"] as const) {
      const curve = buildStrandCurves(mesh, topo, { vertexCornerStyle })[0]!;
      const split = vertexCornerStyle !== "round" && vertexCornerStyle !== "bevel";
      expect(curve.segments).toHaveLength(split ? 8 : 4);
      for (const seg of curve.segments) {
        expectFinite(seg);
        expect(chordLength(seg)).toBeGreaterThan(1);
      }
      if (vertexCornerStyle === "bevel") {
        for (const seg of curve.segments) {
          const chord = normalize(sub(seg.p3, seg.p0));
          expect(dot(cubicBezierTangent(seg, 0), chord)).toBeCloseTo(1, 9);
          expect(dot(cubicBezierTangent(seg, 1), chord)).toBeCloseTo(1, 9);
        }
      }
    }
  });

  test("pike and pinched put one unified tip on the corner bisector", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo = solveKnot(mesh);
    for (const vertexCornerStyle of ["pike", "pinched"] as const) {
      const curve = buildStrandCurves(mesh, topo, { vertexCornerStyle })[0]!;
      for (const corner of findWallCorners(mesh, topo)) {
        const tip = cornerPoint(curve, corner.stepIndex);
        expect(Math.abs(tip.x - corner.vertex.x)).toBeCloseTo(Math.abs(tip.y - corner.vertex.y), 9);
        const end = curve.stepEndSegmentIndices![corner.stepIndex]!;
        const arrive = cubicBezierTangent(curve.segments[end - 1]!, 1);
        const towardVertex = normalize(sub(corner.vertex, tip));
        expect(dot(arrive, towardVertex)).toBeGreaterThan(vertexCornerStyle === "pinched" ? 0.999 : 0.9);
      }
    }
  });

  test("pike and pinched tips reach further toward the vertex than the inset corner point, inside the face", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const topo = solveKnot(mesh);
    const corners = findWallCorners(mesh, topo);
    for (const vertexCornerStyle of ["pike", "pinched"] as const) {
      const tipped = buildStrandCurves(mesh, topo, { vertexCornerStyle });
      for (const corner of corners) {
        const step = topo.strands[corner.strandIndex]!.steps[corner.stepIndex]!;
        const tip = cornerPoint(tipped[corner.strandIndex]!, corner.stepIndex);
        // The inset corner point of a 90deg corner is halfSep inside both walls.
        expect(dist(tip, corner.vertex)).toBeLessThan(HALF_SEP * Math.SQRT2 - 1);
        expect(pointInPolygon(tip, mesh.getFaceVertices(step.faceId))).toBe(true);
      }
    }
  });

  test("acute triangles clamp the corner point inside the face within the miter reach", () => {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex({ x: 0, y: 0 }).id;
    const b = mesh.addVertex({ x: 200, y: 0 }).id;
    const c = mesh.addVertex({ x: 200, y: 20 }).id;
    mesh.addFace([a, b, c]);
    const small = new HalfEdgeMesh();
    const d = small.addVertex({ x: 0, y: 0 }).id;
    const e = small.addVertex({ x: 12, y: 0 }).id;
    const f = small.addVertex({ x: 12, y: 1.5 }).id;
    small.addFace([d, e, f]);

    for (const m of [mesh, small]) {
      const topo = solveKnot(m);
      const face = m.getFaces()[0]!;
      const polygon = m.getFaceVertices(face.id);
      for (const vertexCornerStyle of ["sharp", "pike", "pinched"] as const) {
        const curves = buildStrandCurves(m, topo, { vertexCornerStyle });
        for (const corner of findWallCorners(m, topo)) {
          const curve = curves[corner.strandIndex]!;
          const p = cornerPoint(curve, corner.stepIndex);
          if (vertexCornerStyle === "sharp") {
            expect(dist(p, corner.vertex)).toBeCloseTo(0, 9);
          } else {
            expect(pointInPolygon(p, polygon)).toBe(true);
          }
          expect(dist(p, corner.vertex)).toBeLessThanOrEqual(2.5 * HALF_SEP + 1e-9);
          for (const seg of curve.segments) {
            expectFinite(seg);
            expect(chordLength(seg)).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  test("a sliver triangle whose anchor midpoint leaves the face still keeps corner points strictly inside", () => {
    const mesh = new HalfEdgeMesh();
    const ids = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 30, y: 10 },
    ].map((p) => mesh.addVertex(p).id);
    mesh.addFace(ids);
    const topo = solveKnot(mesh);
    const polygon = mesh.getFaceVertices(mesh.getFaces()[0]!.id);
    for (const vertexCornerStyle of ["pike", "pinched"] as const) {
      const curves = buildStrandCurves(mesh, topo, { vertexCornerStyle });
      for (const corner of findWallCorners(mesh, topo)) {
        const p = cornerPoint(curves[corner.strandIndex]!, corner.stepIndex);
        expect(pointInPolygon(p, polygon)).toBe(true);
        const edgeDistances = polygon.map((a, k) => pointToSegmentDistance(p, a, polygon[(k + 1) % polygon.length]!));
        expect(Math.min(...edgeDistances)).toBeGreaterThan(0);
      }
    }
  });

  test("obtuse hexagon pinched tips stay inside their faces; sharp corners sit on the vertex", () => {
    const mesh = generateHexagonalMesh({ rows: 2, cols: 2, radius: 50 });
    const topo = solveKnot(mesh);
    const corners = findWallCorners(mesh, topo);
    expect(corners.length).toBeGreaterThan(0);
    const curves = buildStrandCurves(mesh, topo, { vertexCornerStyle: "pinched" });
    const sharp = buildStrandCurves(mesh, topo, { vertexCornerStyle: "sharp" });
    for (const corner of corners) {
      const step = topo.strands[corner.strandIndex]!.steps[corner.stepIndex]!;
      expect(dist(cornerPoint(sharp[corner.strandIndex]!, corner.stepIndex), corner.vertex)).toBeCloseTo(0, 9);
      const p = cornerPoint(curves[corner.strandIndex]!, corner.stepIndex);
      expect(pointInPolygon(p, mesh.getFaceVertices(step.faceId))).toBe(true);
      // Obtuse corners never need clamping: the reach stays within halfSep / sin(60deg).
      expect(dist(p, corner.vertex)).toBeLessThanOrEqual(HALF_SEP / Math.sin(Math.PI / 3) + 1e-9);
    }
  });

  test("an interior L-shaped breakline corner is styled like an outer corner", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const vid = (x: number, y: number): string => mesh.getVertices().find((v) => v.x === x && v.y === y)!.id;
    mesh.setEdgeState(mesh.findEdgeBetween(vid(100, 100), vid(200, 100))!.id, "wall");
    mesh.setEdgeState(mesh.findEdgeBetween(vid(200, 100), vid(200, 200))!.id, "wall");
    const topo = solveKnot(mesh);
    const lCorners = findWallCorners(mesh, topo).filter((c) => c.vertex.x === 200 && c.vertex.y === 100);
    expect(lCorners).toHaveLength(1);
    const corner = lCorners[0]!;
    const curve = buildStrandCurves(mesh, topo, { vertexCornerStyle: "sharp" })[corner.strandIndex]!;
    const p = cornerPoint(curve, corner.stepIndex);
    expect(p.x).toBeCloseTo(200 - HALF_SEP, 9);
    expect(p.y).toBeCloseTo(100 + HALF_SEP, 9);
  });

  test("a per-vertex override styles only the corners at that vertex", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const target = mesh.getVertices().find((v) => v.x === 0 && v.y === 0)!;
    mesh.setVertexCornerStyle(target.id, "sharp");
    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo, { vertexCornerStyle: "round" });
    const total = curves.reduce((acc, c) => acc + c.segments.length, 0);
    const steps = topo.strands.reduce((acc, s) => acc + s.steps.length, 0);
    expect(total).toBe(steps + 1);
    const corner = findWallCorners(mesh, topo).find((c) => c.vertexId === target.id)!;
    const p = cornerPoint(curves[corner.strandIndex]!, corner.stepIndex);
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(0, 9);
  });
});

function circumcenter(a: Vec2, b: Vec2, c: Vec2): Vec2 {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  return {
    x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d,
    y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d,
  };
}
