import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import {
  MAX_JONES_REDUCED_CROSSINGS,
  analyzeKnotInvariants,
  extractSignedTaitGraph,
  formatJonesPolynomial,
  refreshTaitGraphPositions,
  solveKnot,
} from "../index.ts";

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
      mesh.addFace([
        grid[r]![c]!,
        grid[r]![c + 1]!,
        grid[r + 1]![c + 1]!,
        grid[r + 1]![c]!,
      ]);
    }
  }
  return mesh;
}

describe("knot invariants - Slice 1: Tait graph & basic cases", () => {
  test("MAX_JONES_REDUCED_CROSSINGS is 16", () => {
    expect(MAX_JONES_REDUCED_CROSSINGS).toBe(16);
  });

  test("empty mesh produces empty Tait graph and zero invariants", () => {
    const mesh = new HalfEdgeMesh();
    const graph = extractSignedTaitGraph(mesh);
    expect(graph).toEqual({ vertices: [], edges: [], ringCount: 0 });

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(0);
    expect(inv.crossingCount).toBe(0);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.writhe).toBe(0);
    expect(inv.strandWrithes).toEqual([]);
    expect(inv.linkingMatrix).toEqual([]);
    expect(inv.isAlternating).toBe(true);
    expect(inv.taitGraph).toEqual({ vertices: [], edges: [], ringCount: 0 });
    expect(inv.redundantCrossings).toEqual([]);
    expect(inv.redundantEdgeIds.size).toBe(0);
    expect(inv.exactWithinBudget).toBe(true);
    expect(inv.kauffmanBracket).toBeNull();
    expect(inv.jonesPolynomial).toBeNull();
    expect(inv.jonesFormatted).toBeNull();
    expect(inv.classification).toBeNull();
  });

  test("1x1 quad yields 1 Tait vertex, 0 edges, and Unknot 0_1", () => {
    const mesh = buildGridMesh(1, 1, 100);
    const graph = extractSignedTaitGraph(mesh);
    expect(graph.vertices).toHaveLength(1);
    expect(graph.edges).toHaveLength(0);
    expect(graph.vertices[0]!.faceIds).toHaveLength(1);
    expect(graph.vertices[0]!.position).toEqual({ x: 50, y: 50 });

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(1);
    expect(inv.crossingCount).toBe(0);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.writhe).toBe(0);
    expect(inv.strandWrithes).toEqual([0]);
    expect(inv.linkingMatrix).toEqual([[0]]);
    expect(inv.isAlternating).toBe(true);
    expect(inv.exactWithinBudget).toBe(true);
    expect(inv.kauffmanBracket).toEqual(new Map([[0, 1]]));
    expect(inv.jonesPolynomial).toEqual(new Map([[0, 1]]));
    expect(inv.jonesFormatted).toBe("1");
    expect(inv.classification).toEqual({
      rolfsen: "0_1",
      name: "Unknot",
      components: 1,
      isMirror: false,
      amphichiral: true,
    });
  });

  test("extractSignedTaitGraph merges faces across straight edges and omits walls; refreshTaitGraphPositions updates coordinates", () => {
    const mesh = buildGridMesh(2, 2, 50);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interior).toHaveLength(4);
    mesh.setEdgeState(interior[0]!.id, "straight");
    mesh.setEdgeState(interior[1]!.id, "wall");
    mesh.setEdgeChirality(interior[2]!.id, "right");

    const graph = extractSignedTaitGraph(mesh);
    expect(graph.vertices).toHaveLength(3);
    expect(graph.edges).toHaveLength(2);
    expect(graph.vertices.some((v) => v.faceIds.length === 2)).toBe(true);
    expect(graph.edges.some((e) => e.edgeId === interior[2]!.id && e.chirality === "right")).toBe(
      true,
    );

    const v0 = mesh.getVertices()[0]!;
    mesh.moveVertex(v0.id, { x: -20, y: -20 });
    const refreshed = refreshTaitGraphPositions(mesh, graph);
    expect(refreshed.vertices.map((v) => v.id)).toEqual(graph.vertices.map((v) => v.id));
    expect(refreshed.edges.map((e) => e.edgeId)).toEqual(graph.edges.map((e) => e.edgeId));
    expect(refreshed.vertices[0]!.position).not.toEqual(graph.vertices[0]!.position);
  });
});

describe("knot invariants - Slice 2: O(|C|) writhe, linking matrix, alternating, formatting", () => {
  test("formatJonesPolynomial handles constant, integer, half-integer, negative, multi-coeff, and zero", () => {
    expect(formatJonesPolynomial(new Map())).toBe("0");
    expect(formatJonesPolynomial(new Map([[0, 1]]))).toBe("1");
    expect(formatJonesPolynomial(new Map([[-8, -1], [-6, 1], [-2, 1]]))).toBe("-t^-4 + t^-3 + t^-1");
    expect(formatJonesPolynomial(new Map([[1, -1], [5, -1]]))).toBe("-t^(1/2) - t^(5/2)");
    expect(formatJonesPolynomial(new Map([[2, 1], [4, -2], [6, 3], [0, -1]]))).toBe(
      "-1 + t - 2t^2 + 3t^3",
    );
    expect(formatJonesPolynomial(new Map([[-3, -1], [-1, 1], [1, -2]]))).toBe(
      "-t^(-3/2) + t^(-1/2) - 2t^(1/2)",
    );
  });

  test("2x2 with 1 straight edge has writhe -3 and is alternating", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(1);
    expect(inv.crossingCount).toBe(3);
    expect(inv.writhe).toBe(-3);
    expect(inv.strandWrithes).toEqual([-3]);
    expect(inv.linkingMatrix).toEqual([[0]]);
    expect(inv.isAlternating).toBe(true);
  });

  test("2x2 all-cross has 2 strands, writhe 4, strandWrithes [0, 0], linkingMatrix [[0, 2], [2, 0]]", () => {
    const mesh = buildGridMesh(2, 2);
    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(2);
    expect(inv.crossingCount).toBe(4);
    expect(inv.writhe).toBe(4);
    expect(inv.strandWrithes).toEqual([0, 0]);
    expect(inv.linkingMatrix).toEqual([
      [0, 2],
      [2, 0],
    ]);
    expect(inv.isAlternating).toBe(true);
  });

  test("2x2 with 2 straights has 2 strands, |lk| = 1, and flipping 1 crossing makes isAlternating false", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    // Pick two parallel opposite interior edges by midpoint alignment:
    // On 2x2 grid (cellSize=50), interior edges have midpoints (50,25), (50,75), (25,50), (75,50).
    const horizontal = interior.filter((e) => Math.abs(mesh.getEdgeMidpoint(e.id).y - 50) < 1e-6);
    expect(horizontal).toHaveLength(2);
    for (const e of horizontal) {
      mesh.setEdgeState(e.id, "straight");
    }

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(2);
    expect(inv.crossingCount).toBe(2);
    expect(Math.abs(inv.linkingMatrix[0]![1]!)).toBe(1);
    expect(inv.linkingMatrix[0]![1]).toBe(inv.linkingMatrix[1]![0]);
    expect(inv.isAlternating).toBe(true);

    // Flip one remaining cross edge
    const vertical = interior.filter((e) => !horizontal.includes(e));
    mesh.flipEdgeChirality(vertical[0]!.id);
    const flipped = analyzeKnotInvariants(mesh);
    expect(flipped.isAlternating).toBe(false);
    expect(flipped.writhe).toBe(0);
    expect(flipped.linkingMatrix).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });
});

describe("knot invariants - Slice 3: R-I and R-II graph reductions", () => {
  test("1x2 grid reduces 1 pendant edge via R1", () => {
    const mesh = buildGridMesh(1, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interior).toHaveLength(1);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.crossingCount).toBe(1);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.redundantCrossings).toEqual([{ edgeId: interior[0]!.id, move: "R1" }]);
    expect(inv.redundantEdgeIds).toEqual(new Set([interior[0]!.id]));
  });

  test("2x2 with 3 straights reduces 1 self-loop edge via R1", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    for (let i = 0; i < 3; i++) {
      mesh.setEdgeState(interior[i]!.id, "straight");
    }

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.crossingCount).toBe(1);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.redundantCrossings).toEqual([{ edgeId: interior[3]!.id, move: "R1" }]);
    expect(inv.redundantEdgeIds).toEqual(new Set([interior[3]!.id]));
  });

  test("opposite-chirality Hopf digon reduces 2 parallel edges via R2", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const horizontal = interior.filter((e) => Math.abs(mesh.getEdgeMidpoint(e.id).y - 50) < 1e-6);
    const vertical = interior.filter((e) => !horizontal.includes(e));
    for (const e of horizontal) {
      mesh.setEdgeState(e.id, "straight");
    }
    mesh.flipEdgeChirality(vertical[0]!.id);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(2);
    expect(inv.crossingCount).toBe(2);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.isAlternating).toBe(false);
    expect(inv.redundantCrossings).toHaveLength(2);
    expect(inv.redundantCrossings.every((rc) => rc.move === "R2")).toBe(true);
    expect(inv.redundantEdgeIds).toEqual(new Set(vertical.map((e) => e.id)));
  });

  test("trefoil with 1 flipped crossing reduces all 3 edges via R2 series + R1 self-loop", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");
    mesh.flipEdgeChirality(interior[1]!.id);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(1);
    expect(inv.crossingCount).toBe(3);
    expect(inv.reducedCrossingCount).toBe(0);
    expect(inv.isAlternating).toBe(false);
    expect(inv.redundantCrossings).toHaveLength(3);
    const r2Count = inv.redundantCrossings.filter((rc) => rc.move === "R2").length;
    const r1Count = inv.redundantCrossings.filter((rc) => rc.move === "R1").length;
    expect(r2Count).toBe(2);
    expect(r1Count).toBe(1);
    expect(inv.redundantEdgeIds).toEqual(
      new Set([interior[1]!.id, interior[2]!.id, interior[3]!.id]),
    );
  });
});

/** Kauffman bracket by its definition: smooth every crossing both ways and count the loops. Clears the crossings of `mesh`. */
function stateSumBracket(mesh: HalfEdgeMesh): Map<number, number> {
  const crossings = mesh
    .getEdges()
    .filter((e) => mesh.getEffectiveEdgeState(e.id) === "cross")
    .map((e) => ({ id: e.id, wallShift: mesh.getEdgeChirality(e.id) === "left" ? 1 : -1 }));
  const bracket = new Map<number, number>();
  for (let state = 0; state < 2 ** crossings.length; state++) {
    let shift = 0;
    crossings.forEach(({ id, wallShift }, i) => {
      const wall = ((state >> i) & 1) === 1;
      mesh.setEdgeState(id, wall ? "wall" : "straight");
      shift += wall ? wallShift : -wallShift;
    });
    // (-A^2 - A^-2)^n, expanded binomially
    const n = solveKnot(mesh).loopCount - 1;
    let coeff = (-1) ** n;
    for (let k = 0; k <= n; k++) {
      const exp = shift + 2 * n - 4 * k;
      bracket.set(exp, (bracket.get(exp) ?? 0) + coeff);
      coeff = (coeff * (n - k)) / (k + 1);
    }
  }
  return new Map([...bracket].filter(([, c]) => c !== 0));
}

describe("knot invariants - Slice 4: Kauffman bracket & Jones polynomial", () => {
  test("1x2 grid (R-I pendant) and 2x2 with 3 straights (R-I self-loop) both yield Jones = 1", () => {
    const g12 = buildGridMesh(1, 2);
    const inv12 = analyzeKnotInvariants(g12);
    expect(inv12.writhe).toBe(1);
    expect(inv12.kauffmanBracket).toEqual(new Map([[3, -1]]));
    expect(inv12.jonesPolynomial).toEqual(new Map([[0, 1]]));
    expect(inv12.jonesFormatted).toBe("1");

    const g22 = buildGridMesh(2, 2);
    const interior = g22.getEdges().filter((e) => !g22.isBoundaryEdge(e.id));
    for (let i = 0; i < 3; i++) {
      g22.setEdgeState(interior[i]!.id, "straight");
    }
    const inv22 = analyzeKnotInvariants(g22);
    expect(inv22.writhe).toBe(-1);
    expect(inv22.kauffmanBracket).toEqual(new Map([[-3, -1]]));
    expect(inv22.jonesPolynomial).toEqual(new Map([[0, 1]]));
    expect(inv22.jonesFormatted).toBe("1");
  });

  test("2x1 wall unlink and opposite-chirality Hopf digon both yield 2-component Unlink bracket & Jones", () => {
    const wallMesh = buildGridMesh(2, 1);
    const interior = wallMesh.getEdges().find((e) => !wallMesh.isBoundaryEdge(e.id))!;
    wallMesh.setEdgeState(interior.id, "wall");
    const wallInv = analyzeKnotInvariants(wallMesh);
    expect(wallInv.strandCount).toBe(2);
    expect(wallInv.kauffmanBracket).toEqual(new Map([[2, -1], [-2, -1]]));
    expect(wallInv.jonesPolynomial).toEqual(new Map([[-1, -1], [1, -1]]));

    const digonMesh = buildGridMesh(2, 2);
    const dInt = digonMesh.getEdges().filter((e) => !digonMesh.isBoundaryEdge(e.id));
    const horiz = dInt.filter((e) => Math.abs(digonMesh.getEdgeMidpoint(e.id).y - 50) < 1e-6);
    const vert = dInt.filter((e) => !horiz.includes(e));
    for (const e of horiz) {
      digonMesh.setEdgeState(e.id, "straight");
    }
    digonMesh.flipEdgeChirality(vert[0]!.id);
    const digonInv = analyzeKnotInvariants(digonMesh);
    expect(digonInv.kauffmanBracket).toEqual(new Map([[2, -1], [-2, -1]]));
    expect(digonInv.jonesPolynomial).toEqual(new Map([[-1, -1], [1, -1]]));
  });

  test("2x2 with 1 straight gives exact Trefoil bracket and Jones polynomial", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.writhe).toBe(-3);
    expect(inv.kauffmanBracket).toEqual(new Map([[7, 1], [3, -1], [-5, -1]]));
    expect(inv.jonesPolynomial).toEqual(new Map([[-8, -1], [-6, 1], [-2, 1]]));
    expect(inv.jonesFormatted).toBe("-t^-4 + t^-3 + t^-1");
  });

  test("trefoil with 1 flipped crossing yields Jones = 1", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");
    mesh.flipEdgeChirality(interior[1]!.id);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.writhe).toBe(-1);
    expect(inv.kauffmanBracket).toEqual(new Map([[-3, -1]]));
    expect(inv.jonesPolynomial).toEqual(new Map([[0, 1]]));
    expect(inv.jonesFormatted).toBe("1");
  });

  test("2x2 with 2 straights gives exact Hopf link bracket and Jones polynomial", () => {
    const mesh = buildGridMesh(2, 2);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    const horizontal = interior.filter((e) => Math.abs(mesh.getEdgeMidpoint(e.id).y - 50) < 1e-6);
    for (const e of horizontal) {
      mesh.setEdgeState(e.id, "straight");
    }

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.kauffmanBracket).toEqual(new Map([[4, -1], [-4, -1]]));
    expect(inv.jonesPolynomial).toEqual(new Map([[1, -1], [5, -1]]));
    expect(inv.jonesFormatted).toBe("-t^(1/2) - t^(5/2)");
  });

  test("2x2 all-cross gives exact Solomon link bracket and Jones polynomial", () => {
    const mesh = buildGridMesh(2, 2);
    const inv = analyzeKnotInvariants(mesh);
    expect(inv.writhe).toBe(4);
    expect(inv.kauffmanBracket).toEqual(new Map([[10, -1], [6, 1], [2, -1], [-6, -1]]));
    expect(inv.jonesPolynomial).toEqual(new Map([[1, -1], [3, 1], [5, -1], [9, -1]]));
  });

  test("2x2 all-straight closes a ring and gives the 2-component Unlink bracket and Jones", () => {
    const mesh = buildGridMesh(2, 2);
    for (const e of mesh.getEdges()) {
      mesh.setEdgeState(e.id, "straight");
    }

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(2);
    expect(inv.kauffmanBracket).toEqual(new Map([[2, -1], [-2, -1]]));
    expect(inv.jonesFormatted).toBe("-t^(-1/2) - t^(1/2)");
    expect(inv.classification?.name).toBe("Unlink");
  });

  test.each([
    ["around a vertex, crossings outside", 50, (d: number) => d < 30, 8],
    ["around a face with crossings on its sides", 75, (d: number) => d > 30, 4],
  ])("3x3 with a straight ring %s matches the state sum", (_name, center, isStraight, expectedCrossings) => {
    const mesh = buildGridMesh(3, 3);
    let crossings = 0;
    for (const e of mesh.getEdges().filter((edge) => !mesh.isBoundaryEdge(edge.id))) {
      const mid = mesh.getEdgeMidpoint(e.id);
      if (isStraight(Math.hypot(mid.x - center, mid.y - center))) {
        mesh.setEdgeState(e.id, "straight");
      } else if (crossings++ % 3 === 0) {
        mesh.flipEdgeChirality(e.id);
      }
    }

    const { kauffmanBracket } = analyzeKnotInvariants(mesh);
    expect(crossings).toBe(expectedCrossings);
    expect(kauffmanBracket).toEqual(stateSumBracket(mesh));
  });
});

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

/**
 * Build a 2 x cols quad grid and configure interior horizontal edges (`horiz[c]` between
 * row 0 and row 1 at col c) and vertical edges (`vert0[c]` in row 0, `vert1[c]` in row 1
 * between col c and col c+1). Defaults to `"cross"`.
 */
function build2RowMaskedGrid(
  cols: number,
  opts: {
    vert0?: ("cross" | "straight" | "wall")[];
    vert1?: ("cross" | "straight" | "wall")[];
    horiz?: ("cross" | "straight" | "wall")[];
    flipAll?: boolean;
  },
): HalfEdgeMesh {
  const mesh = buildGridMesh(2, cols, 50);
  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    const mid = mesh.getEdgeMidpoint(edge.id);
    if (Math.abs(mid.y - 50) < 1e-6) {
      // Horizontal interior edge at col c -> mid.x = (c + 0.5) * 50
      const c = Math.round(mid.x / 50 - 0.5);
      const state = opts.horiz?.[c] ?? "cross";
      mesh.setEdgeState(edge.id, state);
    } else {
      // Vertical interior edge between col c and c+1 -> mid.x = (c + 1) * 50
      const c = Math.round(mid.x / 50 - 1);
      const isRow1 = mid.y > 50;
      const state = (isRow1 ? opts.vert1?.[c] : opts.vert0?.[c]) ?? "cross";
      mesh.setEdgeState(edge.id, state);
    }
  }
  if (opts.flipAll) {
    for (const edge of mesh.getEdges()) {
      if (mesh.getEffectiveEdgeState(edge.id) === "cross") {
        mesh.setEdgeChirality(edge.id, "right");
      }
    }
  }
  return mesh;
}

describe("knot invariants - Slice 5: Classification lookup table (links & all 14 prime knots 3_1..7_7)", () => {
  test("classifies 2-component and 3-component Unlinks as 0^m_1", () => {
    const g21 = buildGridMesh(2, 1);
    const e21 = g21.getEdges().find((e) => !g21.isBoundaryEdge(e.id))!;
    g21.setEdgeState(e21.id, "wall");
    expect(analyzeKnotInvariants(g21).classification).toEqual({
      rolfsen: "0^2_1",
      name: "Unlink",
      components: 2,
      isMirror: false,
      amphichiral: true,
    });

    const g31 = buildGridMesh(3, 1);
    for (const e of g31.getEdges()) {
      if (!g31.isBoundaryEdge(e.id)) {
        g31.setEdgeState(e.id, "wall");
      }
    }
    expect(analyzeKnotInvariants(g31).classification).toEqual({
      rolfsen: "0^3_1",
      name: "Unlink",
      components: 3,
      isMirror: false,
      amphichiral: true,
    });
  });

  test("classifies Hopf link 2^2_1 (standard and mirror), Solomon link 4^2_1, and Whitehead link 5^2_1", () => {
    const hopf = build2RowMaskedGrid(2, { horiz: ["straight", "straight"] });
    expect(analyzeKnotInvariants(hopf).classification).toEqual({
      rolfsen: "2^2_1",
      name: "Hopf link",
      components: 2,
      isMirror: false,
      amphichiral: false,
    });

    const hopfMirror = build2RowMaskedGrid(2, { horiz: ["straight", "straight"], flipAll: true });
    expect(analyzeKnotInvariants(hopfMirror).classification).toEqual({
      rolfsen: "2^2_1",
      name: "Hopf link",
      components: 2,
      isMirror: true,
      amphichiral: false,
    });

    const solomon = buildGridMesh(2, 2);
    expect(analyzeKnotInvariants(solomon).classification).toEqual({
      rolfsen: "4^2_1",
      name: "Solomon link",
      components: 2,
      isMirror: true,
      amphichiral: false,
    });

    const solomonRight = build2RowMaskedGrid(2, { flipAll: true });
    expect(analyzeKnotInvariants(solomonRight).classification).toEqual({
      rolfsen: "4^2_1",
      name: "Solomon link",
      components: 2,
      isMirror: false,
      amphichiral: false,
    });

    // Whitehead link 5^2_1: K4 - e on 2x3 grid
    const whitehead = build2RowMaskedGrid(3, {
      vert0: ["straight", "cross"],
      vert1: ["cross", "straight"],
    });
    const whInv = analyzeKnotInvariants(whitehead);
    expect(whInv.strandCount).toBe(2);
    expect(whInv.crossingCount).toBe(5);
    expect(whInv.classification?.rolfsen).toBe("5^2_1");
    expect(whInv.classification?.name).toBe("Whitehead link");
    expect(whInv.classification?.components).toBe(2);
  });

  test("classifies all 14 prime knots 3_1 through 7_7 with exact Jones polynomial match", () => {
    const cases: { rolfsen: string; name: string; amphichiral: boolean; mesh: HalfEdgeMesh }[] = [
      {
        rolfsen: "3_1",
        name: "Trefoil",
        amphichiral: false,
        mesh: build2RowMaskedGrid(2, { vert0: ["straight"] }),
      },
      {
        rolfsen: "4_1",
        name: "Figure-eight",
        amphichiral: true,
        mesh: build2RowMaskedGrid(3, { vert0: ["straight", "straight"], vert1: ["cross", "straight"] }),
      },
      {
        rolfsen: "5_1",
        name: "Cinquefoil",
        amphichiral: false,
        mesh: buildTriangleStarMesh(5),
      },
      {
        rolfsen: "5_2",
        name: "Three-twist",
        amphichiral: false,
        mesh: build2RowMaskedGrid(4, {
          vert0: ["straight", "straight", "straight"],
          vert1: ["cross", "straight", "straight"],
        }),
      },
      {
        rolfsen: "6_1",
        name: "Stevedore",
        amphichiral: false,
        mesh: build2RowMaskedGrid(5, {
          vert0: ["straight", "straight", "straight", "straight"],
          vert1: ["cross", "straight", "straight", "straight"],
        }),
      },
      {
        rolfsen: "6_2",
        name: "6_2",
        amphichiral: false,
        mesh: build2RowMaskedGrid(5, {
          vert0: ["straight", "straight", "straight", "straight"],
          vert1: ["straight", "straight", "cross", "straight"],
        }),
      },
      {
        rolfsen: "6_3",
        name: "6_3",
        amphichiral: true,
        mesh: build2RowMaskedGrid(4, {
          vert0: ["straight", "straight", "cross"],
          vert1: ["straight", "cross", "straight"],
        }),
      },
      {
        rolfsen: "7_1",
        name: "Septafoil",
        amphichiral: false,
        mesh: buildTriangleStarMesh(7),
      },
      {
        rolfsen: "7_2",
        name: "7_2",
        amphichiral: false,
        mesh: build2RowMaskedGrid(6, {
          vert0: ["straight", "straight", "straight", "straight", "straight"],
          vert1: ["cross", "straight", "straight", "straight", "straight"],
        }),
      },
      {
        rolfsen: "7_3",
        name: "7_3",
        amphichiral: false,
        mesh: build2RowMaskedGrid(5, {
          vert0: ["straight", "straight", "cross", "cross"],
          vert1: ["straight", "straight", "cross", "cross"],
          horiz: ["cross", "cross", "cross", "wall", "straight"],
        }),
      },
      {
        rolfsen: "7_4",
        name: "7_4",
        amphichiral: false,
        mesh: build2RowMaskedGrid(6, {
          vert0: ["straight", "straight", "straight", "straight", "straight"],
          vert1: ["straight", "straight", "cross", "straight", "straight"],
        }),
      },
      {
        rolfsen: "7_5",
        name: "7_5",
        amphichiral: false,
        mesh: build2RowMaskedGrid(4, {
          vert0: ["cross", "straight", "straight"],
          vert1: ["cross", "straight", "cross"],
        }),
      },
      {
        rolfsen: "7_6",
        name: "7_6",
        amphichiral: false,
        mesh: build2RowMaskedGrid(4, {
          vert0: ["straight", "cross", "straight"],
          vert1: ["straight", "cross", "cross"],
        }),
      },
      {
        rolfsen: "7_7",
        name: "7_7",
        amphichiral: false,
        mesh: build2RowMaskedGrid(4, {
          vert0: ["straight", "straight", "straight"],
        }),
      },
    ];

    for (const c of cases) {
      const inv = analyzeKnotInvariants(c.mesh);
      expect(inv.strandCount, `${c.rolfsen} strandCount`).toBe(1);
      expect(inv.isAlternating, `${c.rolfsen} isAlternating`).toBe(true);
      expect(inv.classification?.rolfsen, `${c.rolfsen} rolfsen`).toBe(c.rolfsen);
      expect(inv.classification?.name, `${c.rolfsen} name`).toBe(c.name);
      expect(inv.classification?.amphichiral, `${c.rolfsen} amphichiral`).toBe(c.amphichiral);
      if (c.amphichiral) {
        expect(inv.classification?.isMirror, `${c.rolfsen} isMirror`).toBe(false);
      }
    }
  });

  test("chiral knot mirror check distinguishes standard vs mirror trefoil and passes through optional topology", () => {
    const leftTrefoil = build2RowMaskedGrid(2, { vert0: ["straight"] });
    const rightTrefoil = build2RowMaskedGrid(2, { vert0: ["straight"], flipAll: true });

    const leftInv = analyzeKnotInvariants(leftTrefoil);
    const rightTopo = solveKnot(rightTrefoil);
    const rightInv = analyzeKnotInvariants(rightTrefoil, rightTopo);

    expect(leftInv.classification?.rolfsen).toBe("3_1");
    expect(leftInv.classification?.isMirror).toBe(true);
    expect(leftInv.jonesPolynomial).toEqual(new Map([[-8, -1], [-6, 1], [-2, 1]]));

    expect(rightInv.classification?.rolfsen).toBe("3_1");
    expect(rightInv.classification?.isMirror).toBe(false);
    expect(rightInv.jonesPolynomial).toEqual(new Map([[2, 1], [6, 1], [8, -1]]));
    expect(rightInv.jonesFormatted).toBe("t + t^3 - t^4");
  });

  test("unrecognized knot (3x3 all-cross) computes exact Jones polynomial with classification: null", () => {
    const mesh = buildGridMesh(3, 3);
    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(3);
    expect(inv.crossingCount).toBe(12);
    expect(inv.reducedCrossingCount).toBe(12);
    expect(inv.exactWithinBudget).toBe(true);
    expect(inv.kauffmanBracket).not.toBeNull();
    expect(inv.jonesPolynomial).not.toBeNull();
    expect(inv.jonesFormatted).not.toBeNull();
    expect(inv.classification).toBeNull();
  });
});

describe("knot invariants - Slice 6: Budget guard MAX_JONES_REDUCED_CROSSINGS", () => {
  test("3x4 matrix (17 reduced crossings > 16) skips exact Jones & classification while preserving O(|C|) invariants", () => {
    const mesh = buildGridMesh(3, 4);
    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(1);
    expect(inv.crossingCount).toBe(17);
    expect(inv.reducedCrossingCount).toBe(17);
    expect(inv.isAlternating).toBe(true);
    expect(inv.strandWrithes).toEqual([inv.writhe]);
    expect(inv.linkingMatrix).toEqual([[0]]);
    expect(inv.exactWithinBudget).toBe(false);
    expect(inv.kauffmanBracket).toBeNull();
    expect(inv.jonesPolynomial).toBeNull();
    expect(inv.jonesFormatted).toBeNull();
    expect(inv.classification).toBeNull();
  });

  test("3x4 matrix with 17 crossings reduced to 15 via R-II series DOES compute exact Jones within budget", () => {
    const mesh = buildGridMesh(3, 4);
    // Corner face (0,0) has degree 2 in Tait graph; flipping one of its 2 interior edges triggers R-II series
    const cornerFace = mesh.getFaces()[0]!;
    const cornerCrossEdge = mesh
      .getFaceHalfEdges(cornerFace.id)
      .map((he) => he.edge)
      .find((edgeId) => !mesh.isBoundaryEdge(edgeId))!;
    mesh.flipEdgeChirality(cornerCrossEdge);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.crossingCount).toBe(17);
    expect(inv.reducedCrossingCount).toBe(15);
    expect(inv.redundantCrossings).toHaveLength(2);
    expect(inv.redundantCrossings.every((rc) => rc.move === "R2")).toBe(true);
    expect(inv.isAlternating).toBe(false);
    expect(inv.exactWithinBudget).toBe(true);
    expect(inv.kauffmanBracket).not.toBeNull();
    expect(inv.jonesPolynomial).not.toBeNull();
    expect(inv.jonesFormatted).not.toBeNull();
  });

  test("exact boundary reducedCrossingCount === 16 stays within budget and completes quickly", () => {
    const mesh = buildGridMesh(3, 4);
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interior[0]!.id, "straight");

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.reducedCrossingCount).toBe(16);
    expect(inv.exactWithinBudget).toBe(true);
    expect(inv.kauffmanBracket).not.toBeNull();
    expect(inv.jonesPolynomial).not.toBeNull();
  });

  test("open tangle invariants report open/closed counts, non-wrapping alternating check, and null closed-link fields", () => {
    const mesh = buildGridMesh(2, 2);
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(boundary.id, true);

    const inv = analyzeKnotInvariants(mesh);
    expect(inv.strandCount).toBe(2);
    expect(inv.openStrandCount).toBe(1);
    expect(inv.loopCount).toBe(1);
    expect(inv.crossingCount).toBe(4);
    expect(inv.isAlternating).toBe(true);
    expect(inv.kauffmanBracket).toBeNull();
    expect(inv.jonesPolynomial).toBeNull();
    expect(inv.jonesFormatted).toBeNull();
    expect(inv.classification).toBeNull();

    // Flipping a crossing breaks alternating parity linearly along the open strand too
    const interior = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.flipEdgeChirality(interior[0]!.id);
    expect(analyzeKnotInvariants(mesh).isAlternating).toBe(false);
  });
});
