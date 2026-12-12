import { describe, expect, test } from "bun:test";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { cross, cubicBezierTangent, dist, dot, evalCubicBezier, pointInPolygon } from "../../math/index.ts";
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

function steps(mesh: HalfEdgeMesh, params: Partial<RibbonParams>) {
  const topology = solveKnot(mesh);
  const curves = buildStrandCurves(mesh, topology, params);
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
      for (const smoothing of [0, 1]) {
        for (const curve of buildStrandCurves(mesh, topology, { strandStyle: "straight", smoothing })) {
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
});
