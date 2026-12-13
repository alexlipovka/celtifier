import { describe, expect, test } from "bun:test";
import {
  CORNER_STYLES,
  VERTEX_CORNER_STYLES,
  generateMatrixMesh,
  getAllowedTurnPosition,
  getTurns,
  pointToTurnPosition,
  solveKnot,
  turnPositionToPoint,
} from "../index.ts";
import type { HalfEdgeMesh, RibbonParams, TurnPosition, VertexCornerStyle } from "../index.ts";
import { distanceToTurn, pointOf, renderChecked, sideOf, vertexAt } from "./movedTurnHelpers.ts";
import { shieldMesh, trefoilFanMesh } from "./referenceKnots.ts";

interface CornerCase {
  readonly name: string;
  readonly ribbon: Partial<RibbonParams>;
  readonly build: () => HalfEdgeMesh;
  /** Turns beside wall corners, with a modest move for each that stays clear of other strands. */
  readonly moves: (mesh: HalfEdgeMesh) => readonly (readonly [halfEdgeId: string, position: TurnPosition])[];
  /** The wall corners at the ends of the first moved turn's edge. */
  readonly corners: readonly (readonly [number, number])[];
}

function wallCornerMatrix(): HalfEdgeMesh {
  const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
  for (const [from, to] of [[[100, 100], [200, 100]], [[200, 100], [200, 200]]] as const) {
    mesh.setEdgeState(mesh.findEdgeBetween(
      mesh.getVertices().find((v) => v.x === from[0] && v.y === from[1])!.id,
      mesh.getVertices().find((v) => v.x === to[0] && v.y === to[1])!.id,
    )!.id, "wall");
  }
  return mesh;
}

const CASES: readonly CornerCase[] = [
  {
    name: "three boundary walls round a Shield Knot arm",
    ribbon: { ribbonWidth: 10, crossingGap: 4 },
    build: shieldMesh,
    corners: [[100, 0], [200, 0]],
    moves: (mesh) => [
      [sideOf(mesh, [100, 0], [200, 0]), { along: 0.1, inward: -0.25 }],
      [sideOf(mesh, [100, 0], [100, 100]), { along: 0.08, inward: 0.14 }],
      [sideOf(mesh, [200, 0], [200, 100]), { along: 0.05, inward: -0.1 }],
    ],
  },
  {
    name: "the 60 degree lobes of a trefoil",
    ribbon: { ribbonWidth: 14, crossingGap: 3 },
    build: () => trefoilFanMesh().mesh,
    corners: [[150, 0]],
    moves: (mesh) => {
      const lobe = [150, 0] as const;
      const side = [75 * Math.cos(Math.PI / 3), 75 * Math.sin(Math.PI / 3)] as const;
      return [
        [sideOf(mesh, lobe, side), { along: 0.06, inward: -0.12 }],
        [sideOf(mesh, lobe, [side[0], -side[1]]), { along: 0.05, inward: 0.12 }],
      ];
    },
  },
  {
    name: "a corner of interior walls, with a turn on both sides of one wall",
    ribbon: { ribbonWidth: 10, crossingGap: 4 },
    build: wallCornerMatrix,
    corners: [[200, 100]],
    moves: (mesh) => [
      [sideOf(mesh, [100, 100], [200, 100], { x: 150, y: 150 }), { along: 0.1, inward: 0.16 }],
      [sideOf(mesh, [100, 100], [200, 100], { x: 150, y: 50 }), { along: -0.1, inward: 0.2 }],
      [sideOf(mesh, [200, 100], [200, 200], { x: 150, y: 150 }), { along: -0.06, inward: 0.12 }],
    ],
  },
];

const joinFor = (corner: VertexCornerStyle) => (corner === "sharp" || corner === "pike" || corner === "pinched" ? "miter" : "round");

describe("Seam 1 E2E — moved turns beside wall corners", () => {
  for (const { name, ribbon, build, moves, corners } of CASES) {
    for (const cornerStyle of CORNER_STYLES) {
      for (const vertexCornerStyle of VERTEX_CORNER_STYLES) {
        const params = { ...ribbon, cornerStyle, vertexCornerStyle };

        test(`${name}: ${cornerStyle} bends, ${vertexCornerStyle} corners, modest moves`, () => {
          const mesh = build();
          const placed = moves(mesh);
          for (const [halfEdgeId, position] of placed) {
            mesh.setTurnPosition(halfEdgeId, position);
          }
          const { geometry } = renderChecked(mesh, params, { cornerJoin: joinFor(vertexCornerStyle) });
          for (const [halfEdgeId, position] of placed) {
            expect(distanceToTurn(geometry, pointOf(mesh, halfEdgeId, position))).toBeLessThan(1e-6);
          }
        });

        test(`${name}: ${cornerStyle} bends, ${vertexCornerStyle} corners, dragged along as far as the corner allows`, () => {
          for (const corner of corners) {
            const mesh = build();
            const [halfEdgeId, modest] = moves(mesh)[0]!;
            const direction = mesh.getHalfEdgeDest(halfEdgeId).id === vertexAt(mesh, ...corner) ? 1 : -1;
            const requested = { along: 3 * direction, inward: modest.inward };
            mesh.setTurnPosition(halfEdgeId, requested);
            const topology = solveKnot(mesh);
            const allowed = getAllowedTurnPosition(mesh, topology, halfEdgeId, requested, params);
            expect(Math.abs(allowed.along)).toBeLessThan(0.5);
            expect(allowed.along * direction).toBeGreaterThan(0);
            const again = getAllowedTurnPosition(mesh, topology, halfEdgeId, allowed, params);
            expect(again.along).toBeCloseTo(allowed.along, 9);
            expect(again.inward).toBeCloseTo(allowed.inward, 9);

            const { geometry } = renderChecked(mesh, params, { cornerJoin: joinFor(vertexCornerStyle) });
            expect(distanceToTurn(geometry, pointOf(mesh, halfEdgeId, allowed))).toBeLessThan(1e-6);
            const turn = getTurns(mesh, topology, params).find((t) => t.halfEdgeId === halfEdgeId)!;
            expect(turn.position.along).toBeCloseTo(allowed.along, 9);
            expect(turn.position.inward).toBeCloseTo(allowed.inward, 9);
          }
        });
      }
    }
  }

  test("beside a wall corner a turn stays short of the tip, on its own side of the bisector, and clear of a hook", () => {
    const mesh = shieldMesh();
    const end = sideOf(mesh, [100, 0], [200, 0]);
    const topology = solveKnot(mesh);
    // Round corners: the inset wall lines of the arm's top right corner meet at (193, 7).
    const allowedPoint = (x: number, y: number, ribbon: Partial<RibbonParams> = {}) =>
      turnPositionToPoint(mesh, end, getAllowedTurnPosition(mesh, topology, end, pointToTurnPosition(mesh, end, { x, y }), ribbon));

    const pastTip = allowedPoint(260, 7);
    expect(pastTip.x).toBeCloseTo(191, 9);
    expect(pastTip.y).toBeCloseTo(7, 9);

    // The bisector runs from the tip to the middle of the square: x + y = 200.
    const pastBisector = allowedPoint(190, 30);
    expect(pastBisector.x).toBeCloseTo(180, 9);
    expect(pastBisector.y).toBeCloseTo(20, 9);
    expect(allowedPoint(160, 30)).toEqual({ x: 160, y: 30 });

    // Outside, an arc of 135 degrees must still reach the tip: 1 along the edge for every 2.41 out from it.
    const hooked = allowedPoint(195, -50);
    expect(193 - hooked.x).toBeCloseTo((Math.SQRT2 - 1) * (7 - hooked.y), 9);
    expect(hooked.x).toBeGreaterThan(165);
    const farOut = allowedPoint(150, -300);
    expect(farOut.x).toBeCloseTo(150, 9);
    expect(farOut.y).toBeCloseTo(-96.8, 1);

    // A sharp corner on the boundary has its tip on the vertex itself.
    const sharp = allowedPoint(260, 0, { vertexCornerStyle: "sharp" });
    expect(sharp.x).toBeCloseTo(198, 9);
    expect(sharp.y).toBeCloseTo(0, 9);
  });
});
