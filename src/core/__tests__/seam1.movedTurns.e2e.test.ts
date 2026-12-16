import { describe, expect, test } from "bun:test";
import {
  ARC_SAGITTA_RATIO,
  CORNER_STYLES,
  buildKnotGeometry,
  RIBBON_STYLES,
  cross,
  dist,
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  getAllowedTurnPosition,
  getTurns,
  normalize,
  pointInPolygon,
  pointToTurnPosition,
  solveKnot,
  sub,
  turnPositionToPoint,
} from "../index.ts";
import type { CubicBezier, HalfEdgeMesh, KnotGeometry, RibbonParams, Vec2 } from "../index.ts";
import { distanceToCenterline, distanceToTurn, pointOf, renderChecked, sideOf, vertexAt } from "./movedTurnHelpers.ts";
import { shieldMesh } from "./referenceKnots.ts";

const WALL = [[200, 100], [200, 200]] as const;

/** 3 by 4 squares of 100, with a wall between the two middle cells. */
function walledMatrix(): HalfEdgeMesh {
  const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 });
  mesh.setEdgeState(mesh.findEdgeBetween(vertexAt(mesh, ...WALL[0]), vertexAt(mesh, ...WALL[1]))!.id, "wall");
  return mesh;
}

/** A boundary turn with crossings on both sides, and the two turns of the interior wall. */
function singleTurns(mesh: HalfEdgeMesh): { boundary: string; left: string; right: string } {
  return {
    boundary: sideOf(mesh, [100, 0], [200, 0]),
    left: sideOf(mesh, ...WALL, { x: 150, y: 150 }),
    right: sideOf(mesh, ...WALL, { x: 250, y: 150 }),
  };
}

function segmentsEndingAt(geometry: KnotGeometry, point: Vec2): CubicBezier[] {
  return geometry.strands.flatMap((s) => s.segments.filter(({ p3 }) => dist(p3, point) < 1e-6));
}

function segmentsStartingAt(geometry: KnotGeometry, point: Vec2): CubicBezier[] {
  return geometry.strands.flatMap((s) => s.segments.filter(({ p0 }) => dist(p0, point) < 1e-6));
}

const arrival = ({ p2, p3 }: CubicBezier): Vec2 => normalize(sub(p3, p2));
const departure = ({ p0, p1 }: CubicBezier): Vec2 => normalize(sub(p1, p0));
const isLine = ({ p0, p1, p2, p3 }: CubicBezier): boolean =>
  Math.abs(cross(sub(p1, p0), sub(p3, p0))) < 1e-6 && Math.abs(cross(sub(p2, p0), sub(p3, p0))) < 1e-6;

describe("Seam 1 E2E — moved turns", () => {
  for (const cornerStyle of CORNER_STYLES) {
    test(`${cornerStyle} bends pass through moved positions on a boundary edge and on both sides of an interior wall`, () => {
      const mesh = walledMatrix();
      const { boundary, left, right } = singleTurns(mesh);
      const placed = [
        [boundary, { along: 0.2, inward: -0.3 }],
        [left, { along: -0.15, inward: 0.25 }],
        [right, { along: 0.1, inward: 0.3 }],
      ] as const;
      for (const [halfEdgeId, position] of placed) {
        mesh.setTurnPosition(halfEdgeId, position);
      }
      const { geometry } = renderChecked(mesh, { cornerStyle });
      for (const [halfEdgeId, position] of placed) {
        expect(distanceToTurn(geometry, pointOf(mesh, halfEdgeId, position))).toBeLessThan(1e-6);
      }
    });
  }

  test("a round or arc turn dragged sideways stays parallel to its edge, while a sharp one is a tip", () => {
    for (const cornerStyle of ["round", "arc", "sharp"] as const) {
      const mesh = walledMatrix();
      const { boundary } = singleTurns(mesh);
      mesh.setTurnPosition(boundary, { along: 0.25, inward: 0.2 });
      const point = pointOf(mesh, boundary, { along: 0.25, inward: 0.2 });
      const { geometry } = renderChecked(mesh, { cornerStyle });
      const [before] = segmentsEndingAt(geometry, point);
      const [after] = segmentsStartingAt(geometry, point);
      if (cornerStyle === "sharp") {
        expect(Math.abs(cross(arrival(before!), departure(after!)))).toBeGreaterThan(0.5);
      } else {
        expect(Math.abs(arrival(before!).y)).toBeLessThan(1e-9);
        expect(Math.abs(departure(after!).y)).toBeLessThan(1e-9);
      }
    }
  });

  test("a sharp turn runs straight into its tip however far it is dragged", () => {
    for (const inward of [-0.9, -0.5, -0.2, 0.2]) {
      const mesh = walledMatrix();
      const { boundary } = singleTurns(mesh);
      const position = { along: 0.05, inward };
      mesh.setTurnPosition(boundary, position);
      const point = pointOf(mesh, boundary, position);
      const { geometry } = renderChecked(mesh, { cornerStyle: "sharp" });
      const { p1, p2, p3 } = segmentsEndingAt(geometry, point)[0]!;
      const next = segmentsStartingAt(geometry, point)[0]!;
      // Handles in line with the tip leave the curve no curvature there.
      expect(cross(normalize(sub(p3, p2)), normalize(sub(p3, p1)))).toBeCloseTo(0, 9);
      expect(cross(normalize(sub(next.p1, next.p0)), normalize(sub(next.p2, next.p0)))).toBeCloseTo(0, 9);
    }
  });

  test("an arc turn bulges by its own amount until it is moved, then sits where it was put", () => {
    const mesh = walledMatrix();
    const { boundary } = singleTurns(mesh);
    const bulge = { along: 0, inward: 0.07 - ARC_SAGITTA_RATIO };
    const atRest = renderChecked(mesh, { cornerStyle: "arc" }).geometry;
    expect(distanceToTurn(atRest, pointOf(mesh, boundary, bulge))).toBeLessThan(1e-6);

    mesh.setTurnPosition(boundary, { along: 0, inward: 0.2 });
    const moved = renderChecked(mesh, { cornerStyle: "arc" }).geometry;
    expect(distanceToTurn(moved, pointOf(mesh, boundary, { along: 0, inward: 0.2 }))).toBeLessThan(1e-6);
    expect(distanceToCenterline(moved, pointOf(mesh, boundary, bulge))).toBeGreaterThan(5);
  });

  for (const ribbonStyle of RIBBON_STYLES) {
    for (const strands of [
      { strandStyle: "curved" },
      { strandStyle: "straight", crossingAngleMode: "auto" },
      { strandStyle: "straight", crossingAngleMode: "manual" },
    ] as const) {
      test(`${ribbonStyle} ribbons with ${JSON.stringify(strands)} export with moved turns`, () => {
        for (const cornerStyle of ["round", "pike"] as const) {
          const mesh = shieldMesh();
          const placed = [
            [sideOf(mesh, [100, 0], [200, 0]), { along: 0.1, inward: -0.25 }],
            [sideOf(mesh, [0, 100], [0, 200]), { along: -0.1, inward: 0.15 }],
            [sideOf(mesh, [300, 100], [300, 200]), { along: 0, inward: -0.4 }],
          ] as const;
          for (const [halfEdgeId, position] of placed) {
            mesh.setTurnPosition(halfEdgeId, position);
          }
          const params: Partial<RibbonParams> = { ...strands, cornerStyle, ribbonWidth: 8, crossingGap: 3 };
          const { geometry, svg, fabricationSvg } = renderChecked(mesh, params, { ribbonStyle });
          for (const [halfEdgeId, position] of placed) {
            expect(distanceToTurn(geometry, pointOf(mesh, halfEdgeId, position))).toBeLessThan(1e-6);
          }
          const unmoved = renderChecked(shieldMesh(), params, { ribbonStyle });
          expect(svg).not.toBe(unmoved.svg);
          expect(fabricationSvg).not.toBe(unmoved.fabricationSvg);
        }
      });
    }
  }

  test("straight strands run straight up to a moved round turn where that fits, and curve where it does not", () => {
    const straight = { strandStyle: "straight", crossingAngleMode: "manual", ribbonWidth: 8, crossingGap: 3 } as const;
    const mesh = walledMatrix();
    const { boundary } = singleTurns(mesh);

    const inside = { along: 0.05, inward: 0.12 };
    mesh.setTurnPosition(boundary, inside);
    const fitting = renderChecked(mesh, straight).geometry;
    const insidePoint = pointOf(mesh, boundary, inside);
    expect(segmentsEndingAt(fitting, insidePoint).every(isLine)).toBe(true);
    expect(segmentsStartingAt(fitting, insidePoint).every(isLine)).toBe(true);
    expect(Math.abs(arrival(segmentsEndingAt(fitting, insidePoint)[0]!).y)).toBeLessThan(1e-9);

    const outside = { along: 0.05, inward: -0.3 };
    mesh.setTurnPosition(boundary, outside);
    const curving = renderChecked(mesh, straight).geometry;
    const outsidePoint = pointOf(mesh, boundary, outside);
    expect(segmentsEndingAt(curving, outsidePoint).some(isLine)).toBe(false);
    expect(segmentsStartingAt(curving, outsidePoint).some(isLine)).toBe(false);
  });

  test("moving a turn keeps the weave, while smoothed neighbouring crossings turn towards it without getting too shallow", () => {
    const tangentsAt = (geometry: KnotGeometry, point: Vec2): Vec2[] => segmentsEndingAt(geometry, point).map(arrival);
    const crossingBeside = { x: 100, y: 50 };
    const build = (moved: boolean, ribbon: Partial<RibbonParams>) => {
      const mesh = walledMatrix();
      if (moved) {
        mesh.setTurnPosition(singleTurns(mesh).boundary, { along: 0.2, inward: 0.3 });
      }
      return renderChecked(mesh, ribbon);
    };

    for (const ribbon of [{}, { smoothing: 1 }]) {
      const rest = build(false, ribbon);
      const moved = build(true, ribbon);
      expect(moved.topology).toEqual(rest.topology);
      expect(moved.geometry.bridges.map((b) => [b.edgeId, b.overStrandId, b.underStrandId])).toEqual(
        rest.geometry.bridges.map((b) => [b.edgeId, b.overStrandId, b.underStrandId]),
      );
      const [a, b] = tangentsAt(moved.geometry, crossingBeside);
      const restTangents = tangentsAt(rest.geometry, crossingBeside);
      const turned = Math.max(...[a!, b!].map((t, i) => Math.abs(cross(t, restTangents[i]!))));
      if (ribbon.smoothing === undefined) {
        expect(turned).toBeLessThan(1e-9);
      } else {
        expect(turned).toBeGreaterThan(0.05);
      }
      // No two strands cross at less than 30 degrees.
      expect(Math.abs(cross(a!, b!))).toBeGreaterThanOrEqual(0.5 - 1e-9);
    }
  });

  test("changing the ribbon width moves turns at rest but not a moved one", () => {
    const mesh = walledMatrix();
    const { boundary, left } = singleTurns(mesh);
    mesh.setTurnPosition(left, { along: 0.1, inward: 0.2 });
    const topology = solveKnot(mesh);
    const turnsAt = (ribbonWidth: number) => {
      const turns = getTurns(mesh, topology, { ribbonWidth });
      return { moved: turns.find((t) => t.halfEdgeId === left)!, rest: turns.find((t) => t.halfEdgeId === boundary)! };
    };
    const narrow = turnsAt(6);
    const wide = turnsAt(16);
    expect(wide.moved.point).toEqual(narrow.moved.point);
    expect(wide.moved.restPoint).not.toEqual(narrow.moved.restPoint);
    expect(dist(wide.rest.point, narrow.rest.point)).toBeCloseTo(5, 9);
    for (const ribbonWidth of [6, 16]) {
      const { geometry } = renderChecked(mesh, { ribbonWidth });
      expect(distanceToTurn(geometry, pointOf(mesh, left, { along: 0.1, inward: 0.2 }))).toBeLessThan(1e-6);
    }
  });

  test("a turn that no longer fits its face is drawn at the nearest point that does, and returns when the face grows back", () => {
    const mesh = walledMatrix();
    const { left } = singleTurns(mesh);
    const stored = { along: 0, inward: 0.8 };
    mesh.setTurnPosition(left, stored);
    const storedPoint = pointOf(mesh, left, stored);
    const corner = vertexAt(mesh, 100, 100);
    expect(distanceToTurn(renderChecked(mesh, {}).geometry, storedPoint)).toBeLessThan(1e-6);

    mesh.moveVertex(corner, { x: 150, y: 100 });
    const squeezed = renderChecked(mesh, {});
    const turn = getTurns(mesh, squeezed.topology).find((t) => t.halfEdgeId === left)!;
    const face = mesh.getFaceVertices(mesh.requireHalfEdge(left).face!);
    expect(pointInPolygon(storedPoint, face)).toBe(false);
    expect(pointInPolygon(turn.point, face)).toBe(true);
    // The nearest point of the slanted side from (150, 100) to (100, 200).
    expect(turn.point.x).toBeCloseTo(124, 9);
    expect(turn.point.y).toBeCloseTo(152, 9);
    expect(turn.isMoved).toBe(true);
    expect(distanceToTurn(squeezed.geometry, turn.point)).toBeLessThan(1e-6);
    expect(mesh.getTurnPosition(left)).toEqual(stored);

    mesh.moveVertex(corner, { x: 100, y: 100 });
    expect(distanceToTurn(renderChecked(mesh, {}).geometry, storedPoint)).toBeLessThan(1e-6);
  });

  test("a turn follows its edge when the mesh is scaled and turned", () => {
    const mesh = walledMatrix();
    const { left } = singleTurns(mesh);
    mesh.setTurnPosition(left, { along: 0.1, inward: 0.3 });
    const before = pointOf(mesh, left, { along: 0.1, inward: 0.3 });
    // A quarter turn about the origin, doubled in size.
    const project = meshToProjectData(mesh);
    const turned = projectDataToMesh({ ...project, vertices: project.vertices.map((v) => ({ ...v, x: -2 * v.y, y: 2 * v.x })) });
    const { geometry } = renderChecked(turned, {});
    expect(distanceToTurn(geometry, { x: -2 * before.y, y: 2 * before.x })).toBeLessThan(1e-6);
  });

  test("a boundary turn pulled outward and then enclosed by a seam is drawn on the seam, inside its own face", () => {
    const mesh = walledMatrix();
    const { left } = singleTurns(mesh);
    mesh.setEdgeSeam(mesh.requireHalfEdge(left).edge, true);
    mesh.setTurnPosition(left, { along: 0.1, inward: -0.3 });
    // Narrow enough to clear the turn on the other side of the seam.
    const ribbon = { cornerStyle: "arc", ribbonWidth: 3, crossingGap: 6 } as const;
    const { geometry, topology } = renderChecked(mesh, ribbon);
    const turn = getTurns(mesh, topology, ribbon).find((t) => t.halfEdgeId === left)!;
    expect(turn.bendStyle).toBe("round");
    expect(turn.position.along).toBeCloseTo(0.1, 9);
    expect(turn.position.inward).toBeCloseTo(0, 9);
    expect(distanceToTurn(geometry, pointOf(mesh, left, { along: 0.1, inward: 0 }))).toBeLessThan(1e-6);
  });

  test("setting a position and clearing it again leaves every export as it was", () => {
    for (const cornerStyle of CORNER_STYLES) {
      const mesh = shieldMesh();
      const before = renderChecked(mesh, { cornerStyle, vertexCornerStyle: "sharp" });
      const side = sideOf(mesh, [100, 0], [200, 0]);
      mesh.setTurnPosition(side, { along: 0.2, inward: -0.2 });
      expect(renderChecked(mesh, { cornerStyle, vertexCornerStyle: "sharp" }).svg).not.toBe(before.svg);
      mesh.setTurnPosition(side, undefined);
      const after = renderChecked(mesh, { cornerStyle, vertexCornerStyle: "sharp" });
      expect(after.geometry).toEqual(before.geometry);
      expect(after.svg).toBe(before.svg);
      expect(after.fabricationSvg).toBe(before.fabricationSvg);
    }
  });
});

describe("Seam 1 — where turns are and where they may go", () => {
  test("every side of an uncut wall has one turn, at rest where its Bend style puts it", () => {
    const mesh = walledMatrix();
    const { boundary, left, right } = singleTurns(mesh);
    const topology = solveKnot(mesh);
    const turns = getTurns(mesh, topology);
    // 14 boundary edges, and two sides of the interior wall.
    expect(turns).toHaveLength(16);
    expect(new Set(turns.map((t) => t.halfEdgeId)).size).toBe(16);
    for (const turn of turns) {
      expect(turn.isMoved).toBe(false);
      expect(turn.point).toEqual(turn.restPoint);
      expect(turn.position.along).toBeCloseTo(0, 9);
      expect(turn.position.inward).toBeCloseTo(0.07, 9);
      expect(turn.bendStyle).toBe("round");
      const strand = topology.strands.find((s) => s.id === turn.strandId)!;
      expect(strand.steps[turn.stepIndex]!.targetHalfEdgeId).toBe(turn.halfEdgeId);
    }

    const restInward = (halfEdgeId: string, ribbon: Partial<RibbonParams>): number =>
      getTurns(mesh, topology, ribbon).find((t) => t.halfEdgeId === halfEdgeId)!.position.inward;
    expect(restInward(boundary, { cornerStyle: "sharp" })).toBeCloseTo(0, 9);
    expect(restInward(left, { cornerStyle: "sharp" })).toBeCloseTo(0.07, 9);
    expect(restInward(boundary, { cornerStyle: "arc" })).toBeCloseTo(0.07 - ARC_SAGITTA_RATIO, 9);
    expect(restInward(right, { cornerStyle: "arc" })).toBeCloseTo(0.07, 9);

    mesh.setEdgeCornerStyle(mesh.requireHalfEdge(boundary).edge, "pike");
    expect(getTurns(mesh, topology).find((t) => t.halfEdgeId === boundary)!.bendStyle).toBe("pike");
    expect(getTurns(mesh, topology, { cornerStyle: "arc" }).find((t) => t.halfEdgeId === left)!.bendStyle).toBe("round");
  });

  test("a moved turn reports where it is drawn, and a cut edge has no turn", () => {
    const mesh = walledMatrix();
    const { boundary, left } = singleTurns(mesh);
    mesh.setTurnPosition(left, { along: 0.1, inward: 0.3 });
    const moved = getTurns(mesh, solveKnot(mesh)).find((t) => t.halfEdgeId === left)!;
    expect(moved.isMoved).toBe(true);
    expect(moved.position).toEqual({ along: 0.1, inward: 0.3 });
    expect(dist(moved.point, pointOf(mesh, left, { along: 0.1, inward: 0.3 }))).toBeLessThan(1e-9);
    expect(pointToTurnPosition(mesh, left, moved.restPoint).inward).toBeCloseTo(0.07, 9);
    expect(dist(turnPositionToPoint(mesh, left, moved.position), moved.point)).toBeLessThan(1e-9);
    expect(pointToTurnPosition(mesh, left, moved.point).along).toBeCloseTo(0.1, 9);
    expect(pointToTurnPosition(mesh, left, moved.point).inward).toBeCloseTo(0.3, 9);

    mesh.setEdgeCut(mesh.requireHalfEdge(boundary).edge, true);
    const turns = getTurns(mesh, solveKnot(mesh));
    expect(turns).toHaveLength(15);
    expect(turns.some((t) => t.halfEdgeId === boundary)).toBe(false);
  });

  test("a turn may go anywhere in its own face, and a boundary turn up to one edge length outside it", () => {
    const mesh = walledMatrix();
    const { boundary, left } = singleTurns(mesh);
    const topology = solveKnot(mesh);
    const allowed = (halfEdgeId: string, along: number, inward: number) => {
      const position = getAllowedTurnPosition(mesh, topology, halfEdgeId, { along, inward });
      return [Math.round(position.along * 1e9) / 1e9 + 0, Math.round(position.inward * 1e9) / 1e9 + 0];
    };

    expect(getAllowedTurnPosition(mesh, topology, boundary, { along: 0.3, inward: 0.9 })).toEqual({ along: 0.3, inward: 0.9 });
    expect(getAllowedTurnPosition(mesh, topology, boundary, { along: -0.5, inward: -1 })).toEqual({ along: -0.5, inward: -1 });
    expect(allowed(boundary, 0.2, -5)).toEqual([0.2, -1]);
    expect(allowed(boundary, 0.9, -0.5)).toEqual([0.5, -0.5]);
    expect(allowed(boundary, 0.2, 1.7)).toEqual([0.2, 1]);
    // The handle follows the pointer along the limit.
    expect(allowed(boundary, 2, 0.3)).toEqual([0.5, 0.3]);
    expect(allowed(boundary, 2, 0.6)).toEqual([0.5, 0.6]);
    expect(allowed(boundary, -3, -4)).toEqual([-0.5, -1]);

    expect(allowed(left, 0.1, 0.4)).toEqual([0.1, 0.4]);
    expect(allowed(left, 0.1, -0.4)).toEqual([0.1, 0]);
    expect(allowed(left, -0.8, -0.4)).toEqual([-0.5, 0]);

    const crossing = sideOf(mesh, [100, 100], [200, 100], { x: 150, y: 150 });
    expect(() => getAllowedTurnPosition(mesh, topology, crossing, { along: 0, inward: 0.1 })).toThrow(/turn/);
  });

  test("a position outside the limits is drawn at the limit", () => {
    const mesh = walledMatrix();
    const { boundary, left } = singleTurns(mesh);
    mesh.setTurnPosition(boundary, { along: 0.2, inward: -5 });
    mesh.setTurnPosition(left, { along: 0.1, inward: -0.4 });
    // Narrow enough to clear the turn on the other side of the wall.
    const ribbon = { ribbonWidth: 3, crossingGap: 6 };
    const { geometry, topology } = renderChecked(mesh, ribbon);
    expect(distanceToTurn(geometry, pointOf(mesh, boundary, { along: 0.2, inward: -1 }))).toBeLessThan(1e-6);
    expect(distanceToTurn(geometry, pointOf(mesh, left, { along: 0.1, inward: 0 }))).toBeLessThan(1e-6);
    const turn = getTurns(mesh, topology, ribbon).find((t) => t.halfEdgeId === boundary)!;
    expect(turn.position.along).toBeCloseTo(0.2, 9);
    expect(turn.position.inward).toBeCloseTo(-1, 9);
    expect(mesh.getTurnPosition(boundary)).toEqual({ along: 0.2, inward: -5 });
  });
  test("a stored position of any finite size is drawn at the limit nearest to it", () => {
    const cases = [
      [{ along: 1e307, inward: -1e307 }, { along: 0.5, inward: -1 }],
      [{ along: 0.2, inward: -1e200 }, { along: 0.2, inward: -1 }],
      [{ along: -Number.MAX_VALUE, inward: 0.3 }, { along: -0.5, inward: 0.3 }],
      [{ along: 1e9, inward: 1e9 }, { along: 0.5, inward: 1 }],
    ] as const;
    for (const [stored, drawn] of cases) {
      const mesh = walledMatrix();
      const { boundary } = singleTurns(mesh);
      mesh.setTurnPosition(boundary, stored);
      const topology = solveKnot(mesh);
      const turn = getTurns(mesh, topology).find((t) => t.halfEdgeId === boundary)!;
      expect(dist(turn.point, pointOf(mesh, boundary, drawn))).toBeLessThan(1e-6);
      expect(turn.position.along).toBeCloseTo(drawn.along, 9);
      expect(turn.position.inward).toBeCloseTo(drawn.inward, 9);
      const allowed = getAllowedTurnPosition(mesh, topology, boundary, stored);
      expect(allowed.along).toBeCloseTo(drawn.along, 9);
      expect(allowed.inward).toBeCloseTo(drawn.inward, 9);
      // At these limits the turn overlaps other strands, so only the centerline is checked.
      expect(distanceToTurn(buildKnotGeometry(mesh, topology), pointOf(mesh, boundary, drawn))).toBeLessThan(1e-6);
      expect(mesh.getTurnPosition(boundary)).toEqual(stored);
    }
  });
});
