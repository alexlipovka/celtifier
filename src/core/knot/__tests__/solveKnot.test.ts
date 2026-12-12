import { describe, expect, test } from "bun:test";
import { buildStrandCurves } from "../../curves/index.ts";
import { exportToSvg } from "../../export/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { buildKnotMesh3d } from "../../mesh3d/index.ts";
import { buildCrossingBridges, buildKnotGeometry } from "../../ribbon/index.ts";
import { solveKnot } from "../index.ts";
import type { KnotTopology } from "../index.ts";

function buildTriangleStarMesh(spokes: number, radius = 100): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const center = mesh.addVertex({ x: 0, y: 0 });
  const ring: string[] = [];
  for (let i = 0; i < spokes; i++) {
    const angle = (2 * Math.PI * i) / spokes;
    ring.push(
      mesh.addVertex({
        x: radius * Math.cos(angle),
        y: radius * Math.sin(angle),
      }).id,
    );
  }
  for (let i = 0; i < spokes; i++) {
    mesh.addFace([center.id, ring[i]!, ring[(i + 1) % spokes]!]);
  }
  return mesh;
}

function buildHexRosetteMesh(radius = 50): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const tol = 1e-6;

  function addRegularHex(cx: number, cy: number): void {
    const vids: string[] = [];
    for (let k = 0; k < 6; k++) {
      const angle = (Math.PI / 3) * k; // flat-top hex vertices at 0, 60, 120...
      vids.push(
        mesh.addVertex(
          {
            x: cx + radius * Math.cos(angle),
            y: cy + radius * Math.sin(angle),
          },
          tol,
        ).id,
      );
    }
    mesh.addFace(vids);
  }

  addRegularHex(0, 0);
  const centerDist = Math.sqrt(3) * radius;
  for (let k = 0; k < 6; k++) {
    const dirAngle = (Math.PI / 3) * k + Math.PI / 6;
    addRegularHex(centerDist * Math.cos(dirAngle), centerDist * Math.sin(dirAngle));
  }
  return mesh;
}

function buildPentagonTriangleFlowerMesh(innerRadius = 50, outerRadius = 110): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const pentVerts: string[] = [];
  const tipVerts: string[] = [];

  for (let i = 0; i < 5; i++) {
    const a = (2 * Math.PI * i) / 5;
    pentVerts.push(
      mesh.addVertex({ x: innerRadius * Math.cos(a), y: innerRadius * Math.sin(a) }).id,
    );
    const tipAngle = (2 * Math.PI * (i + 0.5)) / 5;
    tipVerts.push(
      mesh.addVertex({ x: outerRadius * Math.cos(tipAngle), y: outerRadius * Math.sin(tipAngle) }).id,
    );
  }

  // Add central pentagon (with reversed CW order to verify mesh normalization + solver parity)
  mesh.addFace([...pentVerts].reverse());
  for (let i = 0; i < 5; i++) {
    mesh.addFace([pentVerts[i]!, pentVerts[(i + 1) % 5]!, tipVerts[i]!]);
  }
  return mesh;
}

function buildGridMesh(rows: number, cols: number, cellSize = 50): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const grid: string[][] = [];
  for (let r = 0; r <= rows; r++) {
    const row: string[] = [];
    for (let c = 0; c <= cols; c++) {
      row.push(mesh.addVertex({ x: c * cellSize, y: r * cellSize }).id);
    }
    grid.push(row);
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v00 = grid[r]![c]!;
      const v10 = grid[r]![c + 1]!;
      const v11 = grid[r + 1]![c + 1]!;
      const v01 = grid[r + 1]![c]!;
      mesh.addFace([v00, v10, v11, v01]);
    }
  }
  return mesh;
}

function undirectedMedialEdgeKey(mesh: HalfEdgeMesh, halfEdgeId: string, dir: 1 | -1): string {
  const he = mesh.getHalfEdge(halfEdgeId)!;
  const targetId = dir === 1 ? he.next : he.prev;
  return he.id < targetId ? `${he.id}|${targetId}` : `${targetId}|${he.id}`;
}

function assertValidKnotInvariants(mesh: HalfEdgeMesh, topo: KnotTopology): void {
  expect(topo.loopCount).toBe(topo.strands.length);

  const strandById = new Map(topo.strands.map((s) => [s.id, s]));
  const interiorHalfEdges = mesh.getHalfEdges().filter((he) => he.face !== null);
  const visitedMedialEdges = new Set<string>();
  const crossStepsByEdge = new Map<
    string,
    { over: { strandId: string; stepIndex: number }[]; under: { strandId: string; stepIndex: number }[] }
  >();

  let totalSteps = 0;
  for (const strand of topo.strands) {
    expect(strand.steps.length).toBeGreaterThan(0);
    totalSteps += strand.steps.length;

    const parities: ("over" | "under")[] = [];
    for (let i = 0; i < strand.steps.length; i++) {
      const step = strand.steps[i]!;
      const key = undirectedMedialEdgeKey(mesh, step.halfEdgeId, step.dir);
      expect(visitedMedialEdges.has(key)).toBe(false);
      visitedMedialEdges.add(key);

      if (step.transition === "cross") {
        expect(step.parity === "over" || step.parity === "under").toBe(true);
        parities.push(step.parity!);
        let entry = crossStepsByEdge.get(step.targetEdgeId);
        if (!entry) {
          entry = { over: [], under: [] };
          crossStepsByEdge.set(step.targetEdgeId, entry);
        }
        if (step.parity === "over") {
          entry.over.push({ strandId: strand.id, stepIndex: i });
        } else {
          entry.under.push({ strandId: strand.id, stepIndex: i });
        }
      } else {
        expect(step.parity).toBeNull();
      }
    }

    // Closed loop alternating parity check (including wrap-around)
    if (parities.length >= 2) {
      for (let i = 0; i < parities.length; i++) {
        expect(parities[i]).not.toBe(parities[(i + 1) % parities.length]);
      }
    }
  }

  // Every medial edge traversed exactly once
  expect(totalSteps).toBe(interiorHalfEdges.length);
  expect(visitedMedialEdges.size).toBe(interiorHalfEdges.length);

  // Every cross edge has exactly one Crossing entry with 1 over and 1 under step
  const crossEdges = mesh.getEdges().filter((e) => mesh.getEffectiveEdgeState(e.id) === "cross");
  expect(topo.crossings).toHaveLength(crossEdges.length);

  const crossingEdgeIds = new Set<string>();
  for (const crossing of topo.crossings) {
    expect(crossingEdgeIds.has(crossing.edgeId)).toBe(false);
    crossingEdgeIds.add(crossing.edgeId);

    const mid = mesh.getEdgeMidpoint(crossing.edgeId);
    expect(crossing.midpoint.x).toBeCloseTo(mid.x, 9);
    expect(crossing.midpoint.y).toBeCloseTo(mid.y, 9);

    const overStep = strandById.get(crossing.overStrandId)?.steps[crossing.overStepIndex];
    const underStep = strandById.get(crossing.underStrandId)?.steps[crossing.underStepIndex];
    expect(overStep).toBeDefined();
    expect(underStep).toBeDefined();
    expect(overStep!.targetEdgeId).toBe(crossing.edgeId);
    expect(overStep!.parity).toBe("over");
    expect(underStep!.targetEdgeId).toBe(crossing.edgeId);
    expect(underStep!.parity).toBe("under");

    const record = crossStepsByEdge.get(crossing.edgeId);
    expect(record).toBeDefined();
    expect(record!.over).toHaveLength(1);
    expect(record!.under).toHaveLength(1);
  }
}

describe("solveKnot", () => {
  test("empty mesh produces zero strands and zero crossings", () => {
    const mesh = new HalfEdgeMesh();
    const topo = solveKnot(mesh);
    expect(topo).toEqual({
      strands: [],
      crossings: [],
      loopCount: 0,
      openStrandCount: 0,
    });
  });

  test("single 1x1 square face produces 1 closed strand with 4 boundary wall reflections", () => {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex({ x: 0, y: 0 });
    const v1 = mesh.addVertex({ x: 100, y: 0 });
    const v2 = mesh.addVertex({ x: 100, y: 100 });
    const v3 = mesh.addVertex({ x: 0, y: 100 });
    const face = mesh.addFace([v0.id, v1.id, v2.id, v3.id]);

    const topo = solveKnot(mesh);

    expect(topo.loopCount).toBe(1);
    expect(topo.strands).toHaveLength(1);
    expect(topo.crossings).toHaveLength(0);

    const strand = topo.strands[0]!;
    expect(strand.steps).toHaveLength(4);
    for (const step of strand.steps) {
      expect(step.faceId).toBe(face.id);
      expect(step.transition).toBe("wall");
      expect(step.parity).toBeNull();
    }
    assertValidKnotInvariants(mesh, topo);
  });

  test("unbroken m x n grids satisfy gcd(m, n) strand-count invariants and alternating parity", () => {
    const cases: [number, number, number][] = [
      [1, 1, 1],
      [2, 1, 1],
      [2, 2, 2],
      [3, 4, 1],
      [4, 4, 4],
      [2, 4, 2],
    ];

    for (const [rows, cols, expectedStrands] of cases) {
      const mesh = buildGridMesh(rows, cols);
      const topo = solveKnot(mesh);
      expect(topo.loopCount).toBe(expectedStrands);
      expect(topo.strands).toHaveLength(expectedStrands);
      assertValidKnotInvariants(mesh, topo);
    }
  });

  test("interior wall breaklines merge/split loops and outer boundary always reflects as wall", () => {
    // 2x2 grid: 2 loops initially; toggling 1 interior edge to "wall" merges into 1 loop
    const grid2x2 = buildGridMesh(2, 2);
    const interiorEdges2x2 = grid2x2.getEdges().filter((e) => !grid2x2.isBoundaryEdge(e.id));
    expect(interiorEdges2x2).toHaveLength(4);
    expect(solveKnot(grid2x2).loopCount).toBe(2);

    const wallEdge = interiorEdges2x2[0]!;
    grid2x2.setEdgeState(wallEdge.id, "wall");
    const merged = solveKnot(grid2x2);
    expect(merged.loopCount).toBe(1);
    expect(merged.crossings).toHaveLength(3);
    expect(merged.crossings.some((c) => c.edgeId === wallEdge.id)).toBe(false);
    assertValidKnotInvariants(grid2x2, merged);

    // 2x1 grid: 1 loop initially; setting interior edge to "wall" splits into 2 loops
    const grid2x1 = buildGridMesh(2, 1);
    const interior2x1 = grid2x1.getEdges().filter((e) => !grid2x1.isBoundaryEdge(e.id));
    expect(interior2x1).toHaveLength(1);
    expect(solveKnot(grid2x1).loopCount).toBe(1);

    grid2x1.setEdgeState(interior2x1[0]!.id, "wall");
    const split = solveKnot(grid2x1);
    expect(split.loopCount).toBe(2);
    expect(split.crossings).toHaveLength(0);
    assertValidKnotInvariants(grid2x1, split);

    // Attempting to set a boundary edge to "cross" is a no-op; boundary remains "wall"
    const boundaryEdge = grid2x1.getEdges().find((e) => grid2x1.isBoundaryEdge(e.id))!;
    grid2x1.setEdgeState(boundaryEdge.id, "cross");
    const afterBoundaryAttempt = solveKnot(grid2x1);
    expect(afterBoundaryAttempt.loopCount).toBe(2);
    expect(afterBoundaryAttempt.crossings).toHaveLength(0);
    assertValidKnotInvariants(grid2x1, afterBoundaryAttempt);
  });

  test("straight interior edges pass across adjacent faces preserving dir without creating crossings", () => {
    // 1) 2x1 grid with shared edge set to "straight"
    const grid2x1 = buildGridMesh(1, 2);
    const shared2x1 = grid2x1.getEdges().find((e) => !grid2x1.isBoundaryEdge(e.id))!;
    grid2x1.setEdgeState(shared2x1.id, "straight");

    const straight2x1 = solveKnot(grid2x1);
    expect(straight2x1.loopCount).toBe(1);
    expect(straight2x1.crossings).toHaveLength(0);
    assertValidKnotInvariants(grid2x1, straight2x1);

    const steps2x1 = straight2x1.strands[0]!.steps;
    const straightIndices = steps2x1
      .map((s, idx) => (s.transition === "straight" ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(straightIndices).toHaveLength(2);
    for (const idx of straightIndices) {
      const cur = steps2x1[idx]!;
      const next = steps2x1[(idx + 1) % steps2x1.length]!;
      expect(cur.targetEdgeId).toBe(shared2x1.id);
      expect(cur.parity).toBeNull();
      expect(next.faceId).not.toBe(cur.faceId);
      expect(next.dir).toBe(cur.dir);
    }

    // 2) 1x3 grid: first interior edge "straight", second "cross"
    const grid1x3 = buildGridMesh(1, 3);
    const interior1x3 = grid1x3.getEdges().filter((e) => !grid1x3.isBoundaryEdge(e.id));
    expect(interior1x3).toHaveLength(2);
    grid1x3.setEdgeState(interior1x3[0]!.id, "straight");

    const topo1x3 = solveKnot(grid1x3);
    expect(topo1x3.crossings).toHaveLength(1);
    expect(topo1x3.crossings[0]!.edgeId).toBe(interior1x3[1]!.id);
    assertValidKnotInvariants(grid1x3, topo1x3);

    // 3) 2x2 grid: 1 interior edge "straight", 3 "cross" -> merges 2 loops into 1 and preserves parity
    const grid2x2 = buildGridMesh(2, 2);
    const interior2x2 = grid2x2.getEdges().filter((e) => !grid2x2.isBoundaryEdge(e.id));
    grid2x2.setEdgeState(interior2x2[0]!.id, "straight");

    const topo2x2 = solveKnot(grid2x2);
    expect(topo2x2.loopCount).toBe(1);
    expect(topo2x2.crossings).toHaveLength(3);
    assertValidKnotInvariants(grid2x2, topo2x2);
  });

  test("odd-valence triangle stars (3- and 5-spoke) maintain global alternating parity", () => {
    for (const spokes of [3, 5, 7]) {
      const mesh = buildTriangleStarMesh(spokes);
      const topo = solveKnot(mesh);
      expect(topo.crossings).toHaveLength(spokes);
      assertValidKnotInvariants(mesh, topo);
    }
  });

  test("hexagonal rosette mesh (7 hexagons, 3-valent interior vertices) solves with alternating parity", () => {
    const mesh = buildHexRosetteMesh();
    const topo = solveKnot(mesh);
    // 1 center hex + 6 outer hexes => 12 shared interior edges (6 radial + 6 outer-inner)
    expect(topo.crossings).toHaveLength(12);
    assertValidKnotInvariants(mesh, topo);

    // Toggle one shared radial edge to "wall" and one to "straight" and verify invariants still hold
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "wall");
    mesh.setEdgeState(interior[1]!.id, "straight");
    const modified = solveKnot(mesh);
    expect(modified.crossings).toHaveLength(10);
    assertValidKnotInvariants(mesh, modified);
  });

  test("mixed pentagon + triangle flower mesh solves with exact-once O(E) traversal and alternating parity", () => {
    const mesh = buildPentagonTriangleFlowerMesh();
    const topo = solveKnot(mesh);
    expect(topo.crossings).toHaveLength(5);
    assertValidKnotInvariants(mesh, topo);
  });

  test("disconnected mesh components produce independent closed loops and combined crossings", () => {
    const mesh = new HalfEdgeMesh();
    // Component A: 2x1 quad pair at x in [0, 100]
    const a0 = mesh.addVertex({ x: 0, y: 0 }).id;
    const a1 = mesh.addVertex({ x: 50, y: 0 }).id;
    const a2 = mesh.addVertex({ x: 100, y: 0 }).id;
    const a3 = mesh.addVertex({ x: 100, y: 50 }).id;
    const a4 = mesh.addVertex({ x: 50, y: 50 }).id;
    const a5 = mesh.addVertex({ x: 0, y: 50 }).id;
    mesh.addFace([a0, a1, a4, a5]);
    mesh.addFace([a1, a2, a3, a4]);

    // Component B: isolated single triangle at x in [200, 250]
    const b0 = mesh.addVertex({ x: 200, y: 0 }).id;
    const b1 = mesh.addVertex({ x: 250, y: 0 }).id;
    const b2 = mesh.addVertex({ x: 225, y: 50 }).id;
    mesh.addFace([b0, b1, b2]);

    const topo = solveKnot(mesh);
    expect(topo.loopCount).toBe(2);
    expect(topo.crossings).toHaveLength(1);
    assertValidKnotInvariants(mesh, topo);
  });

  test("annular mesh with deleted interior face (hole) reflects on hole boundary and alternates parity", () => {
    const mesh = buildGridMesh(3, 3);
    const faces = mesh.getFaces();
    // Delete center face (row 1, col 1 -> index 4)
    mesh.deleteFace(faces[4]!.id);

    const topo = solveKnot(mesh);
    // 3x3 had 12 interior edges; deleting center face removes 0 edges (all 4 become boundary walls), leaving 8 interior radial/corner crossings
    expect(topo.crossings).toHaveLength(8);
    assertValidKnotInvariants(mesh, topo);
  });

  test("flipping a cross edge to 'right' swaps over/under at that crossing without affecting others", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interior).toHaveLength(4);

    const before = solveKnot(mesh);
    const flippedId = interior[0]!.id;
    mesh.flipEdgeChirality(flippedId);
    const after = solveKnot(mesh);

    expect(after.loopCount).toBe(before.loopCount);
    expect(after.crossings).toHaveLength(before.crossings.length);

    const beforeByEdge = new Map(before.crossings.map((c) => [c.edgeId, c]));
    const afterByEdge = new Map(after.crossings.map((c) => [c.edgeId, c]));

    const bc = beforeByEdge.get(flippedId)!;
    const ac = afterByEdge.get(flippedId)!;
    expect(ac.overStrandId).toBe(bc.underStrandId);
    expect(ac.overStepIndex).toBe(bc.underStepIndex);
    expect(ac.underStrandId).toBe(bc.overStrandId);
    expect(ac.underStepIndex).toBe(bc.overStepIndex);

    const afterStrandById = new Map(after.strands.map((s) => [s.id, s]));
    const beforeStrandById = new Map(before.strands.map((s) => [s.id, s]));
    expect(afterStrandById.get(ac.overStrandId)!.steps[ac.overStepIndex]!.parity).toBe("over");
    expect(afterStrandById.get(ac.underStrandId)!.steps[ac.underStepIndex]!.parity).toBe("under");
    expect(beforeStrandById.get(bc.overStrandId)!.steps[bc.overStepIndex]!.parity).toBe("over");
    expect(beforeStrandById.get(bc.underStrandId)!.steps[bc.underStepIndex]!.parity).toBe("under");

    for (const edge of interior.slice(1)) {
      expect(afterByEdge.get(edge.id)).toEqual(beforeByEdge.get(edge.id));
    }
  });

  test("flipped chirality flows through buildKnotGeometry, buildCrossingBridges, SVG, and 3D mesh without error", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const flippedId = interior[0]!.id;
    const params = { ribbonWidth: 8, crossingGap: 3, weaveAngleDeg: 45, tension: 0.55 };

    const beforeTopo = solveKnot(mesh);
    const beforeCurves = buildStrandCurves(mesh, beforeTopo, params);
    const beforeBridges = buildCrossingBridges(beforeTopo, beforeCurves, params);
    const beforeGeom = buildKnotGeometry(mesh, beforeTopo, params);
    const beforeSvg = exportToSvg(beforeGeom);
    const before3d = buildKnotMesh3d(beforeGeom, { topology: beforeTopo });

    mesh.setEdgeChirality(flippedId, "right");
    const afterTopo = solveKnot(mesh);
    const afterCurves = buildStrandCurves(mesh, afterTopo, params);
    const afterBridges = buildCrossingBridges(afterTopo, afterCurves, params);
    const afterGeom = buildKnotGeometry(mesh, afterTopo, params);
    const afterSvg = exportToSvg(afterGeom);
    const after3d = buildKnotMesh3d(afterGeom, { topology: afterTopo });

    const beforeBridge = beforeBridges.find((b) => b.edgeId === flippedId)!;
    const afterBridge = afterBridges.find((b) => b.edgeId === flippedId)!;
    expect(afterBridge.overStrandId).toBe(
      beforeTopo.crossings.find((c) => c.edgeId === flippedId)!.underStrandId,
    );
    expect(afterBridge.overStrandId).not.toBe(beforeBridge.overStrandId);

    expect(afterSvg).toContain("<svg");
    expect(afterSvg).not.toBe(beforeSvg);
    expect(after3d.strands.length).toBe(before3d.strands.length);
    for (const strand of after3d.strands) {
      expect(strand.shells.length).toBeGreaterThan(0);
      for (const shell of strand.shells) {
        expect(shell.positions.length).toBeGreaterThan(0);
        expect(shell.indices.length).toBeGreaterThan(0);
      }
    }
    expect(after3d.strands[0]!.shells[0]!.positions).not.toEqual(
      before3d.strands[0]!.shells[0]!.positions,
    );
  });

  test("boundary cuts sever strands into open strands (1 cut, 2 cuts, all-4-cut 1x1 quad, and mixed)", () => {
    // 1. 1 cut on a single-strand 1x2 mesh -> 1 open strand, 0 closed loops
    const mesh1 = buildGridMesh(1, 2);
    const b1 = mesh1.getEdges().filter((e) => mesh1.isBoundaryEdge(e.id));
    mesh1.setEdgeCut(b1[0]!.id, true);
    const topo1 = solveKnot(mesh1);
    expect(topo1.loopCount).toBe(0);
    expect(topo1.openStrandCount).toBe(1);
    expect(topo1.strands).toHaveLength(1);
    expect(topo1.strands[0]!.closed).toBe(false);
    expect(topo1.strands[0]!.startCutEdgeId).toBe(b1[0]!.id);
    expect(topo1.strands[0]!.endCutEdgeId).toBe(b1[0]!.id);
    expect(topo1.crossings).toHaveLength(1);

    // 2. 2 cuts on a single-strand 1x2 mesh -> 2 open strands, 0 closed loops
    mesh1.setEdgeCut(b1[1]!.id, true);
    const topo2 = solveKnot(mesh1);
    expect(topo2.loopCount).toBe(0);
    expect(topo2.openStrandCount).toBe(2);
    expect(topo2.strands.every((s) => !s.closed)).toBe(true);
    expect(topo2.crossings).toHaveLength(1);

    // 3. All 4 boundary edges cut on a 1x1 quad -> 4 1-step open strands
    const quad = buildGridMesh(1, 1);
    for (const e of quad.getEdges()) {
      quad.setEdgeCut(e.id, true);
    }
    const quadTopo = solveKnot(quad);
    expect(quadTopo.loopCount).toBe(0);
    expect(quadTopo.openStrandCount).toBe(4);
    expect(quadTopo.strands.every((s) => !s.closed && s.steps.length === 1)).toBe(true);

    // 4. 2x2 grid (2 loops): cutting one boundary edge creates 1 open strand + 1 closed loop
    const grid22 = buildGridMesh(2, 2);
    const gridBoundary = grid22.getEdges().find((e) => grid22.isBoundaryEdge(e.id))!;
    grid22.setEdgeCut(gridBoundary.id, true);
    const mixedTopo = solveKnot(grid22);
    expect(mixedTopo.openStrandCount).toBe(1);
    expect(mixedTopo.loopCount).toBe(1);
    expect(mixedTopo.strands).toHaveLength(2);
    expect(mixedTopo.crossings).toHaveLength(4);
  });
});
