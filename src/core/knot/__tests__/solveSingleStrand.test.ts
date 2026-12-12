import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { analyzeKnotInvariants, extractSignedTaitGraph, solveKnot, solveSingleStrand } from "../index.ts";
import type { SingleStrandOptions } from "../index.ts";

describe("solveSingleStrand", () => {
  test("merges the two loops of an unbroken 2x2 grid via cross -> straight into a Trefoil (3_1)", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });

    const result = solveSingleStrand(mesh);

    expect(result.beforeLoopCount).toBe(2);
    expect(result.afterLoopCount).toBe(1);
    expect(result.componentCount).toBe(1);
    expect(result.flips).toHaveLength(1);
    expect(result.flips[0]!.from).toBe("cross");
    expect(result.flips[0]!.to).toBe("straight");
    expect(mesh.getEffectiveEdgeState(result.flips[0]!.edgeId)).toBe("straight");
    expect(solveKnot(mesh).loopCount).toBe(1);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.reducedCrossingCount).toBe(3);
    expect(inv.classification?.rolfsen).toBe("3_1");
  });

  test("prefers the flip closest to the mesh centroid", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });

    const result = solveSingleStrand(mesh);

    expect(result.beforeLoopCount).toBe(3);
    expect(result.afterLoopCount).toBe(1);
    // Interior edges of the centre cell are the closest possible (50 from (150, 150)).
    const mid = mesh.getEdgeMidpoint(result.flips[0]!.edgeId);
    expect(Math.hypot(mid.x - 150, mid.y - 150)).toBeCloseTo(50, 9);
  });

  test("avoids placing new walls next to existing walls", () => {
    const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 400, height: 400 });

    const result = solveSingleStrand(mesh);

    expect(result.beforeLoopCount).toBe(4);
    expect(result.afterLoopCount).toBe(1);
    expect(result.flips).toHaveLength(3);
    const vertices = result.flips.flatMap((f) => mesh.getEdgeEndpoints(f.edgeId).map((v) => v.id));
    expect(new Set(vertices).size).toBe(vertices.length);
  });

  test("is deterministic across identical meshes", () => {
    const a = solveSingleStrand(generateMatrixMesh({ rows: 4, cols: 6 }));
    const b = solveSingleStrand(generateMatrixMesh({ rows: 4, cols: 6 }));
    expect(a).toEqual(b);
  });

  test("leaves a single-strand mesh untouched", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4 });

    const result = solveSingleStrand(mesh);

    expect(result).toEqual({ flips: [], beforeLoopCount: 1, afterLoopCount: 1, componentCount: 1 });
  });

  test("bridges isolated wall-enclosed islands with wall -> cross flips", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    for (const edge of mesh.getEdges()) {
      mesh.setEdgeState(edge.id, "wall");
    }
    expect(solveKnot(mesh).loopCount).toBe(4);

    const result = solveSingleStrand(mesh);

    expect(result.afterLoopCount).toBe(1);
    expect(result.flips).toHaveLength(3);
    expect(result.flips.every((f) => f.from === "wall" && f.to === "cross")).toBe(true);
  });

  test("orders cross-merges before wall -> cross flips in default mode", () => {
    const mesh = generateMatrixMesh({ rows: 4, cols: 4 });
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    interior.forEach((edge, i) => {
      if (i % 3 === 0) {
        mesh.setEdgeState(edge.id, "wall");
      }
    });

    const result = solveSingleStrand(mesh);

    expect(result.afterLoopCount).toBe(1);
    const firstWallIdx = result.flips.findIndex((f) => f.from === "wall");
    const lastCrossIdx = result.flips.map((f) => f.from).lastIndexOf("cross");
    expect(firstWallIdx).toBeGreaterThan(-1);
    expect(lastCrossIdx).toBeGreaterThan(-1);
    expect(lastCrossIdx).toBeLessThan(firstWallIdx);
    expect(result.flips[firstWallIdx]!.to).toBe("cross");
  });

  test("falls back to cross -> wall on a 4-parallel-edge Tait graph (B4 -> B3 Trefoil)", () => {
    // 3x3 grid: merge the 8 outer faces with 7 "straight" edges and 1 "wall" (no outer annulus loop),
    // leaving 4 parallel "cross" edges to the center face (Solomon link B4 -> B3 Trefoil).
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    let cutOuterRing = false;
    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id)) {
        continue;
      }
      const mid = mesh.getEdgeMidpoint(edge.id);
      const touchesOuterRing = mid.x < 100 || mid.x > 200 || mid.y < 100 || mid.y > 200;
      if (touchesOuterRing) {
        if (!cutOuterRing) {
          mesh.setEdgeState(edge.id, "wall");
          cutOuterRing = true;
        } else {
          mesh.setEdgeState(edge.id, "straight");
        }
      }
    }

    const beforeTait = extractSignedTaitGraph(mesh);
    expect(beforeTait.vertices).toHaveLength(2);
    expect(beforeTait.edges).toHaveLength(4);

    const result = solveSingleStrand(mesh);

    expect(result.beforeLoopCount).toBe(2);
    expect(result.afterLoopCount).toBe(1);
    expect(result.flips).toHaveLength(1);
    expect(result.flips[0]!.from).toBe("cross");
    expect(result.flips[0]!.to).toBe("wall");

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.reducedCrossingCount).toBe(3);
    expect(inv.classification?.rolfsen).toBe("3_1");
  });

  test("prefers cycle-preserving merge over breaking the last Tait cycle into a tree", () => {
    const mesh = new HalfEdgeMesh();
    const addGrid = (x0: number, y0: number, rows: number, cols: number, cellSize = 100): string[] => {
      const grid: string[][] = [];
      for (let r = 0; r <= rows; r++) {
        const row: string[] = [];
        for (let c = 0; c <= cols; c++) {
          row.push(mesh.addVertex({ x: x0 + c * cellSize, y: y0 + r * cellSize }).id);
        }
        grid.push(row);
      }
      const faceIds: string[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          faceIds.push(
            mesh.addFace([grid[r]![c]!, grid[r]![c + 1]!, grid[r + 1]![c + 1]!, grid[r + 1]![c]!])
              .id,
          );
        }
      }
      return faceIds;
    };

    // Component 1 (x in [0, 200]): B2 (2 vertices, 2 cross edges) — breaking one leaves a tree (tier 1).
    addGrid(0, 0, 2, 2);
    const b2CrossIds = new Set<string>();
    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id)) {
        continue;
      }
      const mid = mesh.getEdgeMidpoint(edge.id);
      if (mid.y === 50 || mid.y === 150) {
        mesh.setEdgeState(edge.id, "straight");
      } else {
        b2CrossIds.add(edge.id);
      }
    }

    // Component 2 (x in [-1000, -700]): B4 (2 vertices, 4 cross edges) — deleting one preserves B3 cycle (tier 0).
    addGrid(-1000, 0, 3, 3);
    const b4CrossIds = new Set<string>();
    let cutOuterRing = false;
    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id)) {
        continue;
      }
      const mid = mesh.getEdgeMidpoint(edge.id);
      if (mid.x >= -1000 && mid.x <= -700) {
        const touchesOuterRing = mid.x < -900 || mid.x > -800 || mid.y < 100 || mid.y > 200;
        if (touchesOuterRing) {
          if (!cutOuterRing) {
            mesh.setEdgeState(edge.id, "wall");
            cutOuterRing = true;
          } else {
            mesh.setEdgeState(edge.id, "straight");
          }
        } else {
          b4CrossIds.add(edge.id);
        }
      }
    }

    // Component 3 (x in [2000, 2100]): 1x1 counterweight so mesh centroid is near B2 (not B4).
    addGrid(2000, 0, 1, 1);

    // B2 has fewer adjacent non-cross edges (2 vs 4) and is much closer to centroid (~-155),
    // so only cycle preservation (tier 0 vs tier 1) makes B4 win the first flip.
    const result = solveSingleStrand(mesh);

    expect(result.componentCount).toBe(3);
    expect(result.afterLoopCount).toBe(3);
    expect(result.flips).toHaveLength(2);
    expect(b4CrossIds.has(result.flips[0]!.edgeId)).toBe(true);
    expect(b2CrossIds.has(result.flips[1]!.edgeId)).toBe(true);
  });

  test("touches straight edges only when nothing else can merge", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    for (const edge of mesh.getEdges()) {
      mesh.setEdgeState(edge.id, "straight");
    }
    const before = solveKnot(mesh).loopCount;
    expect(before).toBeGreaterThan(1);

    const result = solveSingleStrand(mesh);

    expect(result.afterLoopCount).toBe(1);
    expect(result.flips.every((f) => f.from === "straight" && f.to === "cross")).toBe(true);
  });

  test("reduces each disconnected component to one strand", () => {
    const mesh = new HalfEdgeMesh();
    const square = (x0: number): void => {
      const ids = [
        mesh.addVertex({ x: x0, y: 0 }).id,
        mesh.addVertex({ x: x0 + 100, y: 0 }).id,
        mesh.addVertex({ x: x0 + 200, y: 0 }).id,
        mesh.addVertex({ x: x0, y: 100 }).id,
        mesh.addVertex({ x: x0 + 100, y: 100 }).id,
        mesh.addVertex({ x: x0 + 200, y: 100 }).id,
        mesh.addVertex({ x: x0, y: 200 }).id,
        mesh.addVertex({ x: x0 + 100, y: 200 }).id,
        mesh.addVertex({ x: x0 + 200, y: 200 }).id,
      ];
      for (const [a, b, c, d] of [
        [0, 1, 4, 3],
        [1, 2, 5, 4],
        [3, 4, 7, 6],
        [4, 5, 8, 7],
      ] as const) {
        mesh.addFace([ids[a]!, ids[b]!, ids[c]!, ids[d]!]);
      }
    };
    square(0);
    square(500);

    const result = solveSingleStrand(mesh);

    expect(result.componentCount).toBe(2);
    expect(result.beforeLoopCount).toBe(4);
    expect(result.afterLoopCount).toBe(2);
  });

  test("clears corner overrides on edges flipped away from wall", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    for (const edge of mesh.getEdges()) {
      mesh.setEdgeState(edge.id, "wall");
      mesh.setEdgeCornerStyle(edge.id, "pinched");
    }

    const result = solveSingleStrand(mesh);

    for (const flip of result.flips) {
      expect(mesh.getEdgeCornerStyle(flip.edgeId)).toBeUndefined();
    }
    const kept = mesh.getEdges().filter((e) => !result.flips.some((f) => f.edgeId === e.id));
    expect(kept.every((e) => mesh.getEdgeCornerStyle(e.id) === "pinched")).toBe(true);
  });

  test("returns zero counts for an empty mesh", () => {
    expect(solveSingleStrand(new HalfEdgeMesh())).toEqual({
      flips: [],
      beforeLoopCount: 0,
      afterLoopCount: 0,
      componentCount: 0,
    });
  });

  test("candidateEdgeIds prefers wall -> cross on a motif seam before modifying interior crossings", () => {
    // 2x4 grid: left 2x2 (2 loops) and right 2x2 (1 loop via 1 straight edge) separated by a wall seam at x=200.
    const mesh = generateMatrixMesh({ rows: 2, cols: 4, width: 400, height: 200 });
    const seamWallIds: string[] = [];
    const motifCrossIds: string[] = [];
    let madeRightSingleStrand = false;

    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id)) {
        continue;
      }
      const mid = mesh.getEdgeMidpoint(edge.id);
      if (Math.abs(mid.x - 200) < 1e-6) {
        mesh.setEdgeState(edge.id, "wall");
        seamWallIds.push(edge.id);
      } else if (mid.x > 200 && !madeRightSingleStrand) {
        mesh.setEdgeState(edge.id, "straight");
        madeRightSingleStrand = true;
      } else {
        motifCrossIds.push(edge.id);
      }
    }

    expect(seamWallIds).toHaveLength(2);
    expect(solveKnot(mesh).loopCount).toBe(3);

    const options: SingleStrandOptions = {
      candidateEdgeIds: new Set([...seamWallIds, ...motifCrossIds]),
    };
    const result = solveSingleStrand(mesh, options);

    expect(result.beforeLoopCount).toBe(3);
    expect(result.afterLoopCount).toBe(1);
    expect(result.flips).toHaveLength(2);
    expect(result.flips.every((f) => f.from === "wall" && f.to === "cross")).toBe(true);
    expect(new Set(result.flips.map((f) => f.edgeId))).toEqual(new Set(seamWallIds));
    for (const crossId of motifCrossIds) {
      expect(mesh.getEffectiveEdgeState(crossId)).toBe("cross");
    }
  });

  test("partial candidateEdgeIds merges only across allowed edges and leaves others untouched", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 });
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const chosen = interior[0]!;

    const result = solveSingleStrand(mesh, { candidateEdgeIds: new Set([chosen.id]) });

    expect(result.beforeLoopCount).toBe(3);
    expect(result.afterLoopCount).toBe(2);
    expect(result.flips).toEqual([{ edgeId: chosen.id, from: "cross", to: "straight" }]);
    expect(solveKnot(mesh).loopCount).toBe(2);
    for (const edge of interior) {
      if (edge.id !== chosen.id) {
        expect(mesh.getEffectiveEdgeState(edge.id)).toBe("cross");
      }
    }
  });

  test("merges closed loops into open strands down to max(1, cutsInComponent) without merging open+open", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const boundary = mesh.getEdges().filter((e) => mesh.isBoundaryEdge(e.id));
    mesh.setEdgeCut(boundary[0]!.id, true);
    expect(solveKnot(mesh)).toMatchObject({ loopCount: 1, openStrandCount: 1 });

    const res1 = solveSingleStrand(mesh);
    expect(res1.beforeLoopCount).toBe(2);
    expect(res1.afterLoopCount).toBe(1);
    expect(solveKnot(mesh)).toMatchObject({ loopCount: 0, openStrandCount: 1 });

    // Second cut splits the open strand into 2 open strands; solver leaves 2 open strands untouched
    mesh.setEdgeCut(boundary[1]!.id, true);
    expect(solveKnot(mesh)).toMatchObject({ loopCount: 0, openStrandCount: 2 });
    const res2 = solveSingleStrand(mesh);
    expect(res2.flips).toEqual([]);
    expect(res2.afterLoopCount).toBe(2);
  });
});
