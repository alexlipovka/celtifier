import { describe, expect, test } from "bun:test";
import {
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
} from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import {
  approxCubicBezierLength,
  cubicBezierTangent,
  dist,
  evalCubicBezier,
  pointToSegmentDistance,
} from "../../math/index.ts";
import type { CubicBezier, Vec2 } from "../../math/index.ts";
import { bridgeSegments, buildKnotGeometry } from "../index.ts";

const length = (path: readonly CubicBezier[]): number => path.reduce((sum, seg) => sum + approxCubicBezierLength(seg), 0);

describe("bridges in straight strand style", () => {
  for (const [name, mesh] of [
    ["hexagonal", generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 })],
    ["matrix", generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 })],
    ["perspective", generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 300 })],
    ["polar ring", generatePolarRingMesh({ rings: 3, sectors: 12 })],
  ] as const) {
    test(`${name}: bridges follow the over-strand round bends, never stop short and clear the under-strand`, () => {
      const topology = solveKnot(mesh);
      let aroundBend = 0;
      for (const angles of [
        { crossingAngleMode: "manual" },
        { crossingAngleMode: "manual", weaveAngleDeg: 70 },
        { crossingAngleMode: "manual", smoothing: 1 },
        { crossingAngleMode: "auto" },
      ] as const) {
        const params = { strandStyle: "straight", ribbonWidth: 6, crossingGap: 2, ...angles } as const;
        const maxShare = angles.crossingAngleMode === "auto" ? 0.49 : 0.45;
        const { strands, bridges } = buildKnotGeometry(mesh, topology, params);
        bridges.forEach((bridge, i) => {
          const { overStrandId, overStepIndex, underStrandId, underStepIndex, midpoint } = topology.crossings[i]!;
          const around = (strandId: string, step: number): readonly [CubicBezier[], CubicBezier[]] => {
            const { segments, stepEndSegmentIndices: ends } = strands.find((s) => s.strandId === strandId)!;
            const pathOf = (k: number) => segments.slice(k === 0 ? 0 : ends![k - 1]! + 1, ends![k]! + 1);
            return [pathOf(step), pathOf((step + 1) % ends!.length)];
          };
          const [overIn, overOut] = around(overStrandId, overStepIndex);
          const path = bridgeSegments(bridge);
          const split = path.indexOf(bridge.outSegment);
          expect(dist(bridge.inSegment.p3, midpoint)).toBeLessThan(1e-9);
          expect(dist(bridge.outSegment.p0, midpoint)).toBeLessThan(1e-9);
          path.slice(1).forEach((seg, k) => expect(dist(path[k]!.p3, seg.p0)).toBeLessThan(1e-9));
          for (const [half, step] of [[path.slice(0, split), overIn], [path.slice(split), overOut]] as const) {
            if (half.length === 2) aroundBend++;
            if (step.length === 2) {
              // 6 wide plus a gap of 2, capped below half of the step so that both ends of a step fit.
              expect(length(half)).toBeGreaterThan(Math.min(8, 0.45 * length(step)) - 0.01);
              expect(length(half)).toBeLessThanOrEqual(maxShare * length(step) + 0.01);
            }
          }

          const underLine = around(underStrandId, underStepIndex)
            .flat()
            .flatMap((seg) => Array.from({ length: 101 }, (_, k) => evalCubicBezier(seg, k / 100)));
          const first = path[0]!;
          const last = path.at(-1)!;
          for (const [end, tangent] of [
            [first.p0, cubicBezierTangent(first, 0)],
            [last.p3, cubicBezierTangent(last, 1)],
          ] as const) {
            const corner = (side: number): Vec2 => ({ x: end.x - side * tangent.y * 5, y: end.y + side * tangent.x * 5 });
            const clearance = Math.min(...underLine.map((p) => pointToSegmentDistance(p, corner(1), corner(-1))));
            expect(clearance).toBeGreaterThan(2.99);
          }
        });
      }
      if (name === "perspective" || name === "polar ring") {
        expect(aroundBend).toBeGreaterThan(0);
      }
    });
  }

  test("with automatic crossing angles the weave angle does not change bridges between crossings", () => {
    const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 40 });
    const bridges = (weaveAngleDeg: number) =>
      buildKnotGeometry(mesh, solveKnot(mesh), { strandStyle: "straight", crossingAngleMode: "auto", weaveAngleDeg }).bridges;
    expect(bridges(15)).toEqual(bridges(45));
  });
});
