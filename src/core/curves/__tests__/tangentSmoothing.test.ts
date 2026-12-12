import { describe, expect, test } from "bun:test";
import { generateMatrixMesh, generatePerspectiveMesh, generatePolarRingMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import type { KnotTopology, Strand, StrandStep } from "../../knot/index.ts";
import { cross, cubicBezierTangent, dist, dot, normalize, sub } from "../../math/index.ts";
import type { Vec2 } from "../../math/index.ts";
import type { HalfEdgeMesh } from "../../mesh/index.ts";
import { buildStrandCurves } from "../index.ts";
import type { RibbonParams } from "../index.ts";

const DEG = 180 / Math.PI;

interface MeasuredPass {
  readonly prev: Vec2;
  readonly point: Vec2;
  readonly next: Vec2;
  readonly tangent: Vec2;
  readonly handles: readonly [number, number];
}

function angleBetween(a: Vec2, b: Vec2): number {
  return Math.acos(Math.min(1, Math.max(-1, dot(a, b)))) * DEG;
}

/** Every strand pass through a crossing, as [over, under] pairs. Assumes round corners (one segment per step). */
function crossingPasses(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
  params: Partial<RibbonParams>,
): Array<readonly [MeasuredPass, MeasuredPass]> {
  const curves = new Map(buildStrandCurves(mesh, topology, params).map((c) => [c.strandId, c.segments]));
  const pass = (strandId: string, step: number): MeasuredPass => {
    const segments = curves.get(strandId)!;
    const before = segments[step]!;
    const after = segments[(step + 1) % segments.length]!;
    const tangent = cubicBezierTangent(before, 1);
    expect(dot(tangent, cubicBezierTangent(after, 0))).toBeCloseTo(1, 9);
    return { prev: before.p0, point: before.p3, next: after.p3, tangent, handles: [dist(before.p2, before.p3), dist(after.p0, after.p1)] };
  };
  return topology.crossings.map((c) => [
    pass(c.overStrandId, c.overStepIndex),
    pass(c.underStrandId, c.underStepIndex),
  ]);
}

const IRREGULAR_MESHES: ReadonlyArray<readonly [string, () => HalfEdgeMesh]> = [
  ["polar ring", () => generatePolarRingMesh({ rings: 3, sectors: 12 })],
  ["perspective", () => generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 300 })],
];

describe("tangent smoothing — direction blend", () => {
  for (const [name, makeMesh] of IRREGULAR_MESHES) {
    test(`${name}: each tangent turns toward its neighbour chord by the corner-damped smoothing share`, () => {
      const mesh = makeMesh();
      const topology = solveKnot(mesh);
      const fixed = crossingPasses(mesh, topology, {}).flat();
      for (const smoothing of [0.25, 0.5]) {
        const smoothed = crossingPasses(mesh, topology, { smoothing }).flat();
        smoothed.forEach((pass, i) => {
          const chord = normalize(sub(pass.next, pass.prev));
          const damping =
            (dot(normalize(sub(pass.next, pass.point)), normalize(sub(pass.point, pass.prev))) + 1) / 2;
          const before = angleBetween(fixed[i]!.tangent, chord);
          expect(angleBetween(pass.tangent, chord)).toBeCloseTo(before * (1 - smoothing * damping), 4);
        });
        expect(smoothed.some((pass, i) => angleBetween(pass.tangent, fixed[i]!.tangent) > 1)).toBe(true);
      }
    });
  }

  test("regular grid: crossings away from the boundary already follow their chord and keep their direction", () => {
    const mesh = generateMatrixMesh({ rows: 6, cols: 6, width: 600, height: 600 });
    const topology = solveKnot(mesh);
    const fixed = crossingPasses(mesh, topology, {});
    const smoothed = crossingPasses(mesh, topology, { smoothing: 1 });
    let interior = 0;
    topology.crossings.forEach(({ midpoint }, i) => {
      if (Math.min(midpoint.x, midpoint.y, 600 - midpoint.x, 600 - midpoint.y) < 150) {
        return;
      }
      interior++;
      for (const k of [0, 1] as const) {
        expect(dot(smoothed[i]![k].tangent, fixed[i]![k].tangent)).toBeCloseTo(1, 9);
      }
    });
    expect(interior).toBeGreaterThan(4);
  });
});

const GUARD_MESHES: ReadonlyArray<readonly [string, () => HalfEdgeMesh]> = [
  ["thin polar ring", () => generatePolarRingMesh({ rings: 6, sectors: 5, innerRadius: 20, outerRadius: 120 })],
  ["dense polar ring", () => generatePolarRingMesh({ rings: 2, sectors: 40 })],
  ["steep perspective", () => generatePerspectiveMesh({ rows: 6, cols: 4, width: 500, height: 200, topScale: 0.1 })],
  ["stretched grid", () => generateMatrixMesh({ rows: 8, cols: 4, width: 900, height: 120 })],
];

/** Acute angle, in degrees, between the two (undirected) lines through a crossing. */
function crossingAngle([a, b]: readonly [MeasuredPass, MeasuredPass]): number {
  return Math.atan2(Math.abs(cross(a.tangent, b.tangent)), Math.abs(dot(a.tangent, b.tangent))) * DEG;
}

describe("tangent smoothing — minimum crossing angle", () => {
  for (const [name, makeMesh] of GUARD_MESHES) {
    test(`${name}: strand pairs keep 30 degrees, or the weave angle's own crossing when that is shallower`, () => {
      const mesh = makeMesh();
      const topology = solveKnot(mesh);
      let reachedMinimum = false;
      for (const [weaveAngleDeg, minimum] of [
        [45, 30],
        [30, 30],
        [60, 30],
        [15, 30],
        [75, 30],
        [5, 10],
        [86, 8],
      ] as const) {
        const fixed = crossingPasses(mesh, topology, { weaveAngleDeg });
        for (const smoothing of [0.3, 1]) {
          const smoothed = crossingPasses(mesh, topology, { weaveAngleDeg, smoothing });
          topology.crossings.forEach(({ edgeId }, i) => {
            const [va, vb] = mesh.getEdgeEndpoints(edgeId);
            const edgeDir = normalize(sub(vb, va));
            const pair = smoothed[i]!;
            const angle = crossingAngle(pair);
            expect(angle).toBeGreaterThan(minimum - 1e-6);
            reachedMinimum ||= angle < minimum + 1e-6;
            pair.forEach((pass, k) => {
              const crossesEdge = cross(edgeDir, pass.tangent) * cross(edgeDir, fixed[i]![k]!.tangent);
              expect(crossesEdge).toBeGreaterThan(0);
            });
            // Same turn from one strand to the other: they never swap which way they lean.
            const turn = (p: readonly [MeasuredPass, MeasuredPass]): number => cross(p[0].tangent, p[1].tangent);
            expect(turn(pair) * turn(fixed[i]!)).toBeGreaterThan(0);
          });
        }
      }
      expect(reachedMinimum).toBe(true);
    });
  }

  test("tangents do not depend on strand order, start step or traversal direction", () => {
    const mesh = generatePolarRingMesh({ rings: 4, sectors: 5, innerRadius: 20, outerRadius: 120 });
    const topology = solveKnot(mesh);
    const params = { smoothing: 1 };
    const expected = crossingPasses(mesh, topology, params);

    const reversed = reverseTopology(mesh, topology);
    const actual = crossingPasses(mesh, reversed, params);
    expect(actual).toHaveLength(expected.length);
    expected.forEach((pair, i) => {
      pair.forEach((pass, k) => {
        const other = actual[i]![k]!;
        expect(other.tangent.x).toBeCloseTo(-pass.tangent.x, 9);
        expect(other.tangent.y).toBeCloseTo(-pass.tangent.y, 9);
      });
    });

    const shifted = crossingPasses(mesh, shiftTopology(topology), params);
    expect(shifted).toEqual(expected);
  });
});

describe("tangent smoothing — handle length", () => {
  test("handles shrink with the crossing angle: full length at 90 degrees, a third of it at 30", () => {
    const mesh = generateMatrixMesh({ rows: 8, cols: 4, width: 900, height: 120 });
    const topology = solveKnot(mesh);
    const fixed = crossingPasses(mesh, topology, {});
    const smoothed = crossingPasses(mesh, topology, { smoothing: 1 });
    const halfSmoothed = crossingPasses(mesh, topology, { smoothing: 0.5 });
    const ratios = (pairs: typeof fixed, i: number): number[] =>
      pairs[i]!.flatMap((pass, k) => pass.handles.map((h, side) => h / fixed[i]![k]!.handles[side]!));

    let atMinimum = 0;
    smoothed.forEach((pair, i) => {
      if (Math.abs(crossingAngle(pair) - 30) < 1e-6) {
        atMinimum++;
        ratios(smoothed, i).forEach((ratio) => expect(ratio).toBeCloseTo(1 / 3, 6));
      }
      const halfExpected = 1 - 0.5 * (1 - crossingAngle(halfSmoothed[i]!) / 90);
      ratios(halfSmoothed, i).forEach((ratio) => expect(ratio).toBeCloseTo(halfExpected, 6));
    });
    expect(atMinimum).toBeGreaterThan(0);
  });
});

/** The same knot with every strand walked backwards and the strand list reversed. */
function reverseTopology(mesh: HalfEdgeMesh, topology: KnotTopology): KnotTopology {
  const lengths = new Map(topology.strands.map((s) => [s.id, s.steps.length]));
  const reverseStrand = (strand: Strand): Strand => {
    const n = strand.steps.length;
    const steps = strand.steps.map((step, i): StrandStep => {
      const before = strand.steps[(i - 1 + n) % n]!;
      return {
        halfEdgeId: step.targetHalfEdgeId,
        faceId: step.faceId,
        dir: step.dir === 1 ? -1 : 1,
        targetHalfEdgeId: step.halfEdgeId,
        targetEdgeId: mesh.requireHalfEdge(step.halfEdgeId).edge,
        transition: before.transition,
        parity: before.parity,
      };
    });
    return { id: strand.id, steps: steps.reverse(), closed: strand.closed };
  };
  const reverseIndex = (strandId: string, index: number): number => {
    const n = lengths.get(strandId)!;
    return (2 * n - 2 - index) % n;
  };
  return {
    ...topology,
    strands: topology.strands.map(reverseStrand).reverse(),
    crossings: topology.crossings.map((c) => ({
      ...c,
      overStepIndex: reverseIndex(c.overStrandId, c.overStepIndex),
      underStepIndex: reverseIndex(c.underStrandId, c.underStepIndex),
    })),
  };
}

/** The same knot with every strand starting one step later. */
function shiftTopology(topology: KnotTopology): KnotTopology {
  const lengths = new Map(topology.strands.map((s) => [s.id, s.steps.length]));
  const shift = (strandId: string, index: number): number =>
    (index - 1 + lengths.get(strandId)!) % lengths.get(strandId)!;
  return {
    ...topology,
    strands: topology.strands.map((s) => ({ id: s.id, steps: [...s.steps.slice(1), s.steps[0]!], closed: s.closed })),
    crossings: topology.crossings.map((c) => ({
      ...c,
      overStepIndex: shift(c.overStrandId, c.overStepIndex),
      underStepIndex: shift(c.underStrandId, c.underStepIndex),
    })),
  };
}
