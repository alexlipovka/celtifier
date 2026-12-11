import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { solveKnot, solveSingleStrand } from "../index.ts";

describe("solveSingleStrand", () => {
  test("merges the two loops of an unbroken 2x2 grid with one cross -> wall flip", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });

    const result = solveSingleStrand(mesh);

    expect(result.beforeLoopCount).toBe(2);
    expect(result.afterLoopCount).toBe(1);
    expect(result.componentCount).toBe(1);
    expect(result.flips).toHaveLength(1);
    expect(result.flips[0]!.from).toBe("cross");
    expect(result.flips[0]!.to).toBe("wall");
    expect(mesh.getEffectiveEdgeState(result.flips[0]!.edgeId)).toBe("wall");
    expect(solveKnot(mesh).loopCount).toBe(1);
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

  test("orders cross -> wall flips before wall -> cross flips", () => {
    const mesh = generateMatrixMesh({ rows: 4, cols: 4 });
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    interior.forEach((edge, i) => {
      if (i % 3 === 0) {
        mesh.setEdgeState(edge.id, "wall");
      }
    });

    const result = solveSingleStrand(mesh);

    expect(result.afterLoopCount).toBe(1);
    const kinds = result.flips.map((f) => `${f.from}->${f.to}`);
    expect(kinds).toContain("cross->wall");
    expect(kinds).toContain("wall->cross");
    expect(kinds.lastIndexOf("cross->wall")).toBeLessThan(kinds.indexOf("wall->cross"));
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
});
