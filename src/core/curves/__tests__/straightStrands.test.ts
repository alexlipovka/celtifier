import { describe, expect, test } from "bun:test";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { cross, cubicBezierTangent, dist, dot, evalCubicBezier, pointInPolygon, sub } from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import type { HalfEdgeMesh } from "../../mesh/index.ts";
import { VERTEX_CORNER_STYLES, buildStrandCurves } from "../index.ts";
import type { RibbonParams, StrandCurve } from "../index.ts";

const DEG = 180 / Math.PI;

function isLine(seg: CubicBezier): boolean {
  return [0.2, 0.5, 0.8].every((t) => {
    const p = evalCubicBezier(seg, t);
    return Math.abs(cross({ x: p.x - seg.p0.x, y: p.y - seg.p0.y }, cubicBezierTangent(seg, 0))) < 1e-9;
  });
}

function turnDeg(before: CubicBezier, after: CubicBezier): number {
  return angleDeg(cubicBezierTangent(before, 1), cubicBezierTangent(after, 0));
}

function angleDeg(a: Vec2, b: Vec2): number {
  return Math.atan2(Math.abs(cross(a, b)), dot(a, b)) * DEG;
}

/** The segments of each step of `curve`, in travel order. */
function stepPaths(curve: StrandCurve): CubicBezier[][] {
  const ends = curve.stepEndSegmentIndices!;
  return ends.map((end, i) => curve.segments.slice(i === 0 ? 0 : ends[i - 1]! + 1, end + 1));
}

/** Every step of every strand, with manual crossing angles unless `params` says otherwise. */
function steps(mesh: HalfEdgeMesh, params: Partial<RibbonParams>) {
  const topology = solveKnot(mesh);
  const curves = buildStrandCurves(mesh, topology, { crossingAngleMode: "manual", ...params });
  return topology.strands.flatMap((strand, s) => {
    const paths = stepPaths(curves[s]!);
    const n = strand.steps.length;
    const transition = (i: number) => strand.steps[(i + n) % n]!.transition;
    return strand.steps.map((step, i) => ({
      path: paths[i]!,
      faceId: step.faceId,
      from: transition(i - 1),
      to: transition(i),
      /** The step starts or ends at a wall hit that is not part of a wall-to-wall vertex corner. */
      atWallBounce:
        transition(i - 1) === "wall" !== (transition(i) === "wall") &&
        transition(i - 2) !== "wall" &&
        transition(i + 1) !== "wall",
    }));
  });
}

describe("straight strands", () => {
  test("hexagonal mesh: a step between crossings is two straight runs meeting 30 degrees off, halfway", () => {
    const inner = steps(generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 }), { strandStyle: "straight" }).filter(
      (s) => s.from === "cross" && s.to === "cross",
    );
    expect(inner.length).toBeGreaterThan(10);
    for (const { path } of inner) {
      // Edges meet at 120 degrees and strands leave them at 45, so the runs turn 180 - (360 - 120 - 2 * 45) = 30.
      expect(path).toHaveLength(2);
      expect(path.every(isLine)).toBe(true);
      expect(turnDeg(path[0]!, path[1]!)).toBeCloseTo(30, 6);
      expect(dist(path[0]!.p0, path[0]!.p3)).toBeCloseTo(dist(path[1]!.p0, path[1]!.p3), 6);
    }
  });

  test("matrix mesh: a strand runs straight from a crossing, then turns 45 degrees to run along the wall", () => {
    const params = { strandStyle: "straight", ribbonWidth: 10, crossingGap: 4 } as const;
    const toWall = steps(generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 }), params).filter(
      (s) => s.from === "cross" && s.to === "wall",
    );
    expect(toWall.length).toBeGreaterThan(0);
    for (const { path } of toWall) {
      expect(path).toHaveLength(2);
      expect(path.every(isLine)).toBe(true);
      expect(turnDeg(path[0]!, path[1]!)).toBeCloseTo(45, 6);
      // At 45 degrees the run to the wall inset line covers as much wall as depth; the 7 unit inset is what is left.
      expect(dist(path[1]!.p0, path[1]!.p3)).toBeCloseTo(7, 6);
    }
  });

  test("near-parallel tangents keep the curved step: rectangular cells away from the walls", () => {
    const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 600, height: 300 });
    const pick = (strandStyle: RibbonParams["strandStyle"]) =>
      steps(mesh, { strandStyle })
        .filter((s) => s.from === "cross" && s.to === "cross")
        .map((s) => s.path);
    expect(pick("straight").length).toBeGreaterThan(10);
    expect(pick("straight")).toEqual(pick("curved"));
  });

  test("tangents meeting behind an anchor or outside the face keep the curved step", () => {
    // Wide flat cells: steep tangents meet behind one anchor; the slanted cells' shallow ones meet beyond the far side.
    const flat = generateMatrixMesh({ rows: 3, cols: 3, width: 900, height: 150 });
    const slanted = generatePerspectiveMesh({ rows: 4, cols: 5, width: 600, height: 150 });
    for (const [mesh, weaveAngleDeg] of [[flat, 70], [slanted, 45], [slanted, 60]] as const) {
      const straight = steps(mesh, { strandStyle: "straight", weaveAngleDeg });
      const curved = steps(mesh, { strandStyle: "curved", weaveAngleDeg });
      const kept = straight.filter((s) => s.path.length === 1 && s.from === "cross" && s.to === "cross");
      expect(kept.length).toBeGreaterThan(0);
      straight.forEach((s, i) => {
        if (s.path.length === 1) {
          expect(s.path).toEqual(curved[i]!.path);
        } else if (s.from !== "wall" || s.to !== "wall") {
          const bend = s.path[0]!.p3;
          expect(pointInPolygon(bend, mesh.getFaceVertices(s.faceId), 0)).toBe(true);
          const chord = dist(s.path[0]!.p0, s.path[1]!.p3);
          expect(Math.max(...s.path.map((r) => dist(r.p0, r.p3)))).toBeLessThanOrEqual(chord + 1e-9);
        }
      });
    }
  });

  for (const [reason, sectors, weaveAngleDeg] of [
    ["inside the face but farther than the chord", 4, 20],
    ["within the chord but outside the face", 3, 60],
  ] as const) {
    test(`tangents meeting ${reason} keep the curved step`, () => {
      const mesh = generatePolarRingMesh({ rings: 2, sectors });
      const between = (strandStyle: RibbonParams["strandStyle"]) =>
        steps(mesh, { strandStyle, weaveAngleDeg })
          .filter((s) => s.from === "cross" && s.to === "cross")
          .map((s) => s.path);
      expect(between("straight").length).toBeGreaterThan(0);
      expect(between("straight")).toEqual(between("curved"));
    });
  }

  for (const cornerStyle of ["sharp", "pike", "pinched", "arc"] as const) {
    test(`${cornerStyle} wall corners keep their own approach curves and join the straight runs smoothly`, () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 });
      const straight = steps(mesh, { strandStyle: "straight", cornerStyle, vertexCornerStyle: "round" });
      const curved = steps(mesh, { strandStyle: "curved", cornerStyle, vertexCornerStyle: "round" });
      let explicit = 0;
      straight.forEach((s, i) => {
        if (s.atWallBounce) {
          explicit++;
          expect(s.path).toEqual(curved[i]!.path);
        }
      });
      expect(explicit).toBeGreaterThan(0);
      expect(straight.some((s) => s.path.length === 2 && s.path.every(isLine))).toBe(true);
    });
  }

  test("vertex corners are unchanged and the runs beside them still lead in along the wall", () => {
    const mesh = generateHexagonalMesh({ rows: 2, cols: 2, radius: 60 });
    for (const vertexCornerStyle of VERTEX_CORNER_STYLES) {
      const straight = steps(mesh, { strandStyle: "straight", vertexCornerStyle });
      const curved = steps(mesh, { strandStyle: "curved", vertexCornerStyle });
      straight.forEach((s, i) => {
        if (s.from === "wall" && s.to === "wall") {
          expect(s.path).toEqual(curved[i]!.path);
        }
      });
    }
  });

  test("centrelines stay closed and turn only at bends inside a step", () => {
    for (const mesh of [
      generateHexagonalMesh({ rows: 3, cols: 3, radius: 60 }),
      generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 }),
      generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 300 }),
    ]) {
      const topology = solveKnot(mesh);
      for (const angles of [{ crossingAngleMode: "manual" }, { crossingAngleMode: "manual", smoothing: 1 }, {}] as const) {
        for (const curve of buildStrandCurves(mesh, topology, { strandStyle: "straight", ...angles })) {
          const { segments, stepEndSegmentIndices: ends } = curve;
          segments.forEach((seg, i) => {
            const next = segments[(i + 1) % segments.length]!;
            expect(dist(seg.p3, next.p0)).toBeLessThan(1e-9);
            if (ends!.includes(i)) {
              expect(turnDeg(seg, next)).toBeLessThan(1e-4);
            }
          });
        }
      }
    }
  });

  test("smoothing sets the direction the straight runs leave a crossing in", () => {
    const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
    const params = { smoothing: 0.5 };
    const straight = steps(mesh, { ...params, strandStyle: "straight" });
    const smoothed = steps(mesh, params);
    const fixed = steps(mesh, { strandStyle: "straight" });
    const start = (s: { path: readonly CubicBezier[] }): Vec2 => cubicBezierTangent(s.path[0]!, 0);
    expect(straight.some((s) => s.path.length === 2)).toBe(true);
    straight.forEach((s, i) => {
      expect(angleDeg(start(s), start(smoothed[i]!))).toBeLessThan(1e-4);
    });
    expect(straight.some((s, i) => angleDeg(start(s), start(fixed[i]!)) > 1)).toBe(true);
  });

  describe("with automatic crossing angles", () => {
    const AUTO = { strandStyle: "straight", crossingAngleMode: "auto" } as const;

    for (const [name, mesh] of [
      ["default hexagon", generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 })],
      ["stretched matrix", generateMatrixMesh({ rows: 4, cols: 4, width: 600, height: 300 })],
    ] as const) {
      test(`${name}: steps between crossings are single lines and steps to a wall bend only where they reach it`, () => {
        const all = steps(mesh, AUTO);
        const inner = all.filter((s) => s.from === "cross" && s.to === "cross");
        expect(inner.length).toBeGreaterThan(10);
        for (const { path } of inner) {
          expect(path).toHaveLength(1);
          expect(path.every(isLine)).toBe(true);
        }
        const toWall = all.filter((s) => s.from === "cross" && s.to === "wall");
        const fromWall = all.filter((s) => s.from === "wall" && s.to === "cross");
        expect(toWall.length).toBeGreaterThan(0);
        expect(fromWall).toHaveLength(toWall.length);
        for (const { path } of [...toWall, ...fromWall]) {
          expect(path).toHaveLength(2);
          expect(path.every(isLine)).toBe(true);
        }
      });
    }

    test("side loops stay straight on stretched cells for any ribbon width", () => {
      const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 900, height: 300 });
      for (const [ribbonWidth, crossingGap] of [[2, 0], [10, 4], [24, 6]] as const) {
        const toWall = steps(mesh, { ...AUTO, ribbonWidth, crossingGap }).filter((s) => s.from === "cross" && s.to === "wall");
        expect(toWall.every((s) => s.path.length === 2 && s.path.every(isLine))).toBe(true);
      }
    });

    test("default hexagon matches the weave angle that suits its 120 degree corners", () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 });
      const params = { ...AUTO, weaveAngleDeg: 30 } as const;
      const auto = steps(mesh, params);
      const byHand = steps(mesh, { ...params, crossingAngleMode: "manual" });
      auto.forEach(({ path }, i) => {
        const expected = byHand[i]!.path;
        expect(path).toHaveLength(expected.length);
        path.forEach((seg, k) => {
          for (const t of [0, 0.5, 1]) {
            expect(dist(evalCubicBezier(seg, t), evalCubicBezier(expected[k]!, t))).toBeLessThan(1e-6);
          }
        });
      });
    });

    /** Each pass through a crossing: the transitions and edge middles on either side, and the strand's direction there. */
    const passes = (mesh: HalfEdgeMesh, params: Partial<RibbonParams> = {}) => {
      const topology = solveKnot(mesh);
      const curves = buildStrandCurves(mesh, topology, { ...AUTO, ...params });
      return topology.strands.flatMap((strand, s) => {
        const paths = stepPaths(curves[s]!);
        const n = strand.steps.length;
        const at = (i: number) => strand.steps[(i + n) % n]!;
        const middle = (i: number) => mesh.getEdgeMidpoint(at(i).targetEdgeId);
        return strand.steps.flatMap((step, i) =>
          step.transition === "cross"
            ? [{
                from: at(i - 1).transition,
                to: at(i + 1).transition,
                before: middle(i - 1),
                here: middle(i),
                after: middle(i + 1),
                direction: cubicBezierTangent(paths[i]!.at(-1)!, 1),
              }]
            : [],
        );
      });
    };

    test("uneven cells: a strand crosses along the line through the crossings before and after", () => {
      const between = passes(generatePerspectiveMesh({ rows: 5, cols: 5, width: 600, height: 450 })).filter(
        (p) => p.from === "cross" && p.to === "cross",
      );
      expect(between.length).toBeGreaterThan(10);
      for (const { before, after, direction } of between) {
        expect(angleDeg(direction, sub(after, before))).toBeLessThan(1e-4);
      }
    });

    test("uneven cells: a strand beside a wall with its own corner shape crosses along the line from its one neighbouring crossing", () => {
      const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
      for (const cornerStyle of ["arc", "pike"] as const) {
        const beside = passes(mesh, { cornerStyle }).filter((p) => (p.from === "wall") !== (p.to === "wall"));
        expect(beside.length).toBeGreaterThan(10);
        for (const { from, before, here, after, direction } of beside) {
          expect(angleDeg(direction, from === "wall" ? sub(after, here) : sub(here, before))).toBeLessThan(1e-4);
        }
      }
    });

    test("uneven cells: a strand between a crossing and an uncrossed edge crosses along the line from the crossing", () => {
      const mesh = generatePerspectiveMesh({ rows: 5, cols: 5, width: 600, height: 450 });
      const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
      interior.filter((_, i) => i % 9 === 4).forEach((e) => mesh.setEdgeState(e.id, "straight"));
      const beside = passes(mesh).filter((p) => [p.from, p.to].toSorted().join() === "cross,straight");
      expect(beside.length).toBeGreaterThan(5);
      for (const { from, before, here, after, direction } of beside) {
        expect(angleDeg(direction, from === "straight" ? sub(after, here) : sub(here, before))).toBeLessThan(1e-4);
      }
    });

    for (const [name, mesh] of [
      ["12-sector polar ring", generatePolarRingMesh({ rings: 3, sectors: 12 })],
      ["7-sector polar ring", generatePolarRingMesh({ rings: 3, sectors: 7 })],
      ["perspective", generatePerspectiveMesh({ rows: 4, cols: 5, width: 600, height: 450 })],
    ] as const) {
      test(`${name}: every step to or from a wall is two straight runs, whichever way the cells lean`, () => {
        for (const ribbonWidth of [6, 10, 20]) {
          const beside = steps(mesh, { ...AUTO, ribbonWidth }).filter((s) => (s.from === "wall") !== (s.to === "wall"));
          expect(beside.length).toBeGreaterThan(10);
          expect(beside.filter((s) => s.path.length !== 2 || !s.path.every(isLine))).toEqual([]);
        }
      });
    }

    test("a crossing between two walls keeps the weave angle", () => {
      // One crossing edge between two cells: both strands go wall, crossing, wall.
      const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
      for (const weaveAngleDeg of [35, 60]) {
        const params = { strandStyle: "straight", weaveAngleDeg } as const;
        const auto = steps(mesh, { ...params, crossingAngleMode: "auto" }).filter((s) => s.from === "cross");
        expect(auto.length).toBeGreaterThan(0);
        for (const { path } of auto) {
          const start = cubicBezierTangent(path[0]!, 0);
          expect(Math.atan2(Math.abs(start.x), Math.abs(start.y)) * DEG).toBeCloseTo(weaveAngleDeg, 6);
        }
      }
    });

    test("smoothing has no effect", () => {
      const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
      expect(steps(mesh, { ...AUTO, smoothing: 1 })).toEqual(steps(mesh, AUTO));
    });

    test("very flat cells still cross at 30 degrees or more", () => {
      const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 1800, height: 300 });
      const topology = solveKnot(mesh);
      const curves = new Map(buildStrandCurves(mesh, topology, AUTO).map((curve) => [curve.strandId, stepPaths(curve)]));
      for (const { overStrandId, overStepIndex, underStrandId, underStepIndex } of topology.crossings) {
        const over = cubicBezierTangent(curves.get(overStrandId)![overStepIndex]!.at(-1)!, 1);
        const under = cubicBezierTangent(curves.get(underStrandId)![underStepIndex]!.at(-1)!, 1);
        const angle = angleDeg(over, under);
        expect(Math.min(angle, 180 - angle)).toBeGreaterThan(29.99);
      }
    });

    describe("beside an uncrossed edge", () => {
      /** 100 unit square cells with the edges at `midpoints` uncrossed. */
      const uncrossedAt = (...midpoints: readonly Vec2[]): HalfEdgeMesh => {
        const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 400, height: 400, margin: 0, origin: { x: 0, y: 0 } });
        for (const p of midpoints) {
          const edge = mesh.getEdges().find((e) => dist(mesh.getEdgeMidpoint(e.id), p) < 1e-6)!;
          mesh.setEdgeState(edge.id, "straight");
        }
        return mesh;
      };

      test("the strand aims at the crossing on its other side, so it bends only at the uncrossed edge", () => {
        const all = steps(uncrossedAt({ x: 200, y: 150 }), AUTO);
        const inner = all.filter((s) => s.from === "cross" && s.to === "cross");
        expect(inner.every((s) => s.path.length === 1 && isLine(s.path[0]!))).toBe(true);
        const beside = all.filter((s) => s.from === "cross" && s.to === "straight");
        expect(beside.length).toBeGreaterThan(0);
        for (const { path } of beside) {
          expect(path).toHaveLength(2);
          expect(path.every(isLine)).toBe(true);
          expect(turnDeg(path[0]!, path[1]!)).toBeCloseTo(45, 6);
        }
      });

      test("between an uncrossed edge and a wall the strand aims at the uncrossed edge and bends only there and at the wall", () => {
        // The strand through the crossing at (200, 50) goes on to the uncrossed edge on one side and the top wall on the other.
        const mesh = uncrossedAt({ x: 150, y: 100 });
        const all = steps(mesh, { ...AUTO, weaveAngleDeg: 65 });
        const beside = all.filter((s) => s.from === "cross" && s.to === "straight" && s.path[0]!.p0.y < 100);
        expect(beside.length).toBeGreaterThan(0);
        for (const { path } of beside) {
          expect(path).toHaveLength(2);
          expect(path.every(isLine)).toBe(true);
          expect(turnDeg(path[0]!, path[1]!)).toBeCloseTo(45, 6);
        }
      });

      test("between two uncrossed edges the strand crosses along the line through their middles, not at the weave angle", () => {
        const mesh = uncrossedAt({ x: 150, y: 100 }, { x: 250, y: 100 }, { x: 150, y: 200 }, { x: 250, y: 200 });
        const curves = buildStrandCurves(mesh, solveKnot(mesh), { ...AUTO, weaveAngleDeg: 65 });
        const passes = curves.flatMap((curve) => {
          const paths = stepPaths(curve);
          return paths.flatMap((before, i) => {
            const after = paths[(i + 1) % paths.length]!;
            return dist(after[0]!.p0, { x: 200, y: 150 }) < 1e-6 ? [{ before, after }] : [];
          });
        });
        expect(passes).toHaveLength(2);
        for (const { before, after } of passes) {
          const { x, y } = cubicBezierTangent(after[0]!, 0);
          expect(Math.abs(x)).toBeCloseTo(Math.abs(y), 6);
          expect([...before, ...after].every(isLine)).toBe(true);
        }
      });
    });
  });
});
