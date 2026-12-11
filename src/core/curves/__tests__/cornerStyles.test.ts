import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { cubicBezierTangent, dot, normalize, perp, sub } from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import type { HalfEdgeMesh } from "../../mesh/index.ts";
import { buildStrandCurves } from "../index.ts";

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

describe("buildStrandCurves — pinched corners", () => {
  test("pinched walls form a teardrop cusp that arrives and departs exactly along the wall normal", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const topo = solveKnot(mesh);
    const pinched = buildStrandCurves(mesh, topo, { cornerStyle: "pinched" });
    const pike = buildStrandCurves(mesh, topo, { cornerStyle: "pike" });
    expect(pinched[0]!.segments).not.toEqual(pike[0]!.segments);

    const segs = pinched[0]!.segments;
    const steps = topo.strands[0]!.steps;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      const next = segs[(i + 1) % segs.length]!;
      expectFinite(seg);
      const inNormal = wallInNormal(mesh, steps[i]!.targetHalfEdgeId);
      expect(dot(cubicBezierTangent(seg, 1), inNormal)).toBeCloseTo(-1, 9);
      expect(dot(cubicBezierTangent(next, 0), inNormal)).toBeCloseTo(1, 9);
    }
  });
});

describe("buildStrandCurves — per-edge corner overrides", () => {
  test("an overridden boundary edge uses its own corner style while other walls keep the global one", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100 });
    const target = mesh.getEdges()[0]!.id;
    mesh.setEdgeCornerStyle(target, "pinched");

    const topo = solveKnot(mesh);
    const segs = buildStrandCurves(mesh, topo, { cornerStyle: "round" })[0]!.segments;
    const steps = topo.strands[0]!.steps;
    let overriddenHits = 0;
    for (let i = 0; i < segs.length; i++) {
      const inNormal = wallInNormal(mesh, steps[i]!.targetHalfEdgeId);
      const tIn = cubicBezierTangent(segs[i]!, 1);
      if (steps[i]!.targetEdgeId === target) {
        overriddenHits++;
        expect(dot(tIn, inNormal)).toBeCloseTo(-1, 9);
      } else {
        // round: tangent runs parallel to the wall
        expect(dot(tIn, inNormal)).toBeCloseTo(0, 9);
      }
    }
    expect(overriddenHits).toBe(1);
  });

  test("an interior wall override applies symmetrically to strands on both sides", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const wall = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!.id;
    mesh.setEdgeState(wall, "wall");
    mesh.setEdgeCornerStyle(wall, "pinched");

    const topo = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, topo, { cornerStyle: "round" });
    let hits = 0;
    topo.strands.forEach((strand, s) => {
      const segs = curves[s]!.segments;
      strand.steps.forEach((step, i) => {
        if (step.targetEdgeId !== wall) {
          return;
        }
        hits++;
        const inNormal = wallInNormal(mesh, step.targetHalfEdgeId);
        expect(dot(cubicBezierTangent(segs[i]!, 1), inNormal)).toBeCloseTo(-1, 9);
        expect(dot(cubicBezierTangent(segs[(i + 1) % segs.length]!, 0), inNormal)).toBeCloseTo(1, 9);
      });
    });
    expect(hits).toBe(2);
  });
});
