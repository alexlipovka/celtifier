import { describe, expect, test } from "bun:test";
import {
  buildStrandCurves,
  evalCubicBezier,
  findLinkOverlaps,
  generateMatrixMesh,
  getStrandPasses,
  setPassWidthScale,
  solveKnot,
  splitCubicBezier,
  widthScaleAt,
} from "../../index.ts";
import type { HalfEdgeMesh, KnotTopology, StrandCurve } from "../../index.ts";

function matrix(): HalfEdgeMesh {
  return generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 });
}

/** Width scale where strand step `stepIndex` ends. */
function scaleAtStepEnd(curve: StrandCurve, stepIndex: number): number {
  return widthScaleAt(curve.segments[curve.stepEndSegmentIndices![stepIndex]!]!, 1);
}

function paint(mesh: HalfEdgeMesh, topology: KnotTopology, strandIndex: number, stepIndex: number, scale: number): void {
  const strand = topology.strands[strandIndex]!;
  const passes = getStrandPasses(mesh, strand);
  setPassWidthScale(mesh, passes[strand.closed ? (stepIndex + 1) % strand.steps.length : stepIndex + 1]!, scale);
}

describe("per-strand width scales", () => {
  test("a knot without overrides has no taper on any segment", () => {
    const mesh = matrix();
    const curves = buildStrandCurves(mesh, solveKnot(mesh));
    expect(curves.flatMap((c) => c.segments).some((s) => s.taper !== undefined)).toBe(false);
  });

  test("the two strands of one crossing hold different widths", () => {
    const mesh = matrix();
    const topology = solveKnot(mesh);
    const crossing = topology.crossings[5]!;
    const strandIndex = (id: string) => topology.strands.findIndex((s) => s.id === id);
    paint(mesh, topology, strandIndex(crossing.overStrandId), crossing.overStepIndex, 2);
    paint(mesh, topology, strandIndex(crossing.underStrandId), crossing.underStepIndex, 0.5);

    const curves = buildStrandCurves(mesh, topology);
    expect(scaleAtStepEnd(curves[strandIndex(crossing.overStrandId)]!, crossing.overStepIndex)).toBeCloseTo(2, 9);
    expect(scaleAtStepEnd(curves[strandIndex(crossing.underStrandId)]!, crossing.underStepIndex)).toBeCloseTo(0.5, 9);
  });

  test("flipping a crossing leaves each strand its width", () => {
    const mesh = matrix();
    const before = solveKnot(mesh);
    const crossing = before.crossings[5]!;
    paint(mesh, before, 0, crossing.overStepIndex, 2);
    mesh.flipEdgeChirality(crossing.edgeId);
    const after = solveKnot(mesh);
    const flipped = after.crossings.find((c) => c.edgeId === crossing.edgeId)!;
    expect(flipped.underStepIndex).toBe(crossing.overStepIndex);
    expect(scaleAtStepEnd(buildStrandCurves(mesh, after)[0]!, flipped.underStepIndex)).toBeCloseTo(2, 9);
  });

  test("toggling to a wall and back restores the widths, and the wall averages the two strands", () => {
    const mesh = matrix();
    const crossing = solveKnot(mesh).crossings[5]!;
    paint(mesh, solveKnot(mesh), 0, crossing.overStepIndex, 2);
    const painted = mesh.getEdgeWidthScales(crossing.edgeId);

    mesh.setEdgeState(crossing.edgeId, "wall");
    const walled = solveKnot(mesh);
    const curves = buildStrandCurves(mesh, walled);
    const bounces = walled.strands.flatMap((s, k) =>
      s.steps.flatMap((step, i) => (step.targetEdgeId === crossing.edgeId ? [scaleAtStepEnd(curves[k]!, i)] : [])),
    );
    expect(bounces).toHaveLength(2);
    for (const scale of bounces) expect(scale).toBeCloseTo(1.5, 9);

    mesh.setEdgeState(crossing.edgeId, "cross");
    expect(mesh.getEdgeWidthScales(crossing.edgeId)).toEqual(painted!);
  });

  test("an unpainted wall does not pull a wide strand back to the global width", () => {
    const mesh = matrix();
    const topology = solveKnot(mesh);
    const { steps } = topology.strands[0]!;
    const n = steps.length;
    const wall = steps.findIndex(
      (s, i) => s.transition === "wall" && steps[(i - 1 + n) % n]!.transition === "cross" && steps[(i + 1) % n]!.transition === "cross",
    );
    paint(mesh, topology, 0, (wall - 1 + n) % n, 2);
    paint(mesh, topology, 0, (wall + 1) % n, 2);
    const curve = buildStrandCurves(mesh, topology)[0]!;
    expect(scaleAtStepEnd(curve, wall)).toBeCloseTo(2, 9);
  });

  test("the width runs monotonically from a painted crossing to the global width at the next one", () => {
    const mesh = matrix();
    const topology = solveKnot(mesh);
    const { steps } = topology.strands[0]!;
    const from = steps.findIndex((s, i) => s.transition === "cross" && steps[i + 1]?.transition === "cross");
    paint(mesh, topology, 0, from, 3);
    const curve = buildStrandCurves(mesh, topology)[0]!;
    const segment = curve.segments[curve.stepEndSegmentIndices![from + 1]!]!;
    const scales = Array.from({ length: 21 }, (_, k) => widthScaleAt(segment, k / 20));
    expect(scales[0]).toBeCloseTo(3, 9);
    expect(scales[20]).toBeCloseTo(1, 9);
    for (let k = 1; k <= 20; k++) expect(scales[k]!).toBeLessThanOrEqual(scales[k - 1]! + 1e-12);
    expect(scales[1]! - scales[0]!).toBeGreaterThan(-0.05);
  });

  test("splitting a tapered segment keeps the width along it", () => {
    const segment = {
      p0: { x: 0, y: 0 }, p1: { x: 10, y: 0 }, p2: { x: 20, y: 0 }, p3: { x: 30, y: 0 },
      taper: [1, 1, 2, 2] as const,
    };
    const { left, right } = splitCubicBezier(segment, 0.25);
    expect(evalCubicBezier(left, 1)).toEqual(evalCubicBezier(right, 0));
    expect(widthScaleAt(segment, 0.5)).toBeCloseTo(1.5, 12);
    expect(widthScaleAt(right, 1 / 3)).toBeCloseTo(1.5, 12);
    expect(widthScaleAt(left, 1)).toBeCloseTo(widthScaleAt(segment, 0.25), 12);
  });

  test("rejects scales outside the allowed range", () => {
    const mesh = matrix();
    const edgeId = mesh.getEdges()[0]!.id;
    expect(() => mesh.setEdgeWidthScales(edgeId, [1, 1, 1, 4])).toThrow(/width scale/i);
    expect(() => mesh.setEdgeWidthScales(edgeId, [1, 1, 1, Number.NaN])).toThrow(/width scale/i);
  });
});

describe("widths along a strand link", () => {
  /** A row of two cells whose outer ends are cut and linked around the outside. */
  function linked() {
    const mesh = matrix();
    const top = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id) && mesh.getEdgeMidpoint(e.id).y === 0);
    const [a, b] = [top[0]!, top.at(-1)!];
    mesh.linkEdges(a.id, b.id);
    const topology = solveKnot(mesh);
    const strandIndex = topology.strands.findIndex((s) => s.steps.some((step) => step.linkedHalfEdgeId !== undefined));
    const strand = topology.strands[strandIndex]!;
    const stepIndex = strand.steps.findIndex((step) => step.linkedHalfEdgeId !== undefined);
    return { mesh, topology, strandIndex, strand, stepIndex };
  }

  test("a painted link has that width from one edge to the other", () => {
    const { mesh, topology, strandIndex, stepIndex } = linked();
    paint(mesh, topology, strandIndex, stepIndex, 2);
    const curve = buildStrandCurves(mesh, topology)[strandIndex]!;
    const thread = curve.segments[curve.stepEndSegmentIndices![stepIndex]!]!;
    for (const t of [0, 0.3, 0.7, 1]) expect(widthScaleAt(thread, t)).toBeCloseTo(2, 9);
  });

  test("an unpainted link passes the width of its neighbours on", () => {
    const { mesh, topology, strandIndex, strand, stepIndex } = linked();
    const n = strand.steps.length;
    const crossingFrom = (start: number, travel: 1 | -1): number => {
      let i = (start + n) % n;
      while (strand.steps[i]!.transition !== "cross") i = (i + travel + n) % n;
      return i;
    };
    paint(mesh, topology, strandIndex, crossingFrom(stepIndex - 1, -1), 2);
    paint(mesh, topology, strandIndex, crossingFrom(stepIndex + 1, 1), 2);
    const curve = buildStrandCurves(mesh, topology)[strandIndex]!;
    expect(widthScaleAt(curve.segments[curve.stepEndSegmentIndices![stepIndex]!]!, 0.5)).toBeCloseTo(2, 9);
  });

  test("threads painted wide enough to touch count as an overlap", () => {
    const { mesh, topology } = linked();
    const ribbonWidth = 24;
    expect(findLinkOverlaps(mesh, { ribbonWidth })).toEqual([]);
    topology.strands.forEach((strand, strandIndex) =>
      strand.steps.forEach((step, stepIndex) => {
        if (step.linkedHalfEdgeId !== undefined) paint(mesh, topology, strandIndex, stepIndex, 3);
      }),
    );
    expect(findLinkOverlaps(mesh, { ribbonWidth })).toHaveLength(1);
  });
});
