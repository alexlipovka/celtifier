import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, analyzeKnotInvariants, generateMatrixMesh, generatePrimeKnotMesh, solveKnot } from "../../index.ts";
import { countFaceComponents, countMinimumStrands, solveSingleStrand } from "../solveSingleStrand.ts";

/** Add a column of `rows` 100-unit squares whose lower left corner is (`x`, 0); returns their left and right edges, bottom up. */
function addColumn(mesh: HalfEdgeMesh, x: number, rows: number): { left: string[]; right: string[] } {
  const a = Array.from({ length: rows + 1 }, (_, r) => mesh.addVertex({ x, y: r * 100 }).id);
  const b = Array.from({ length: rows + 1 }, (_, r) => mesh.addVertex({ x: x + 100, y: r * 100 }).id);
  for (let r = 0; r < rows; r++) {
    mesh.addFace([a[r]!, b[r]!, b[r + 1]!, a[r + 1]!]);
  }
  const between = (side: string[], r: number): string => mesh.findEdgeBetween(side[r]!, side[r + 1]!)!.id;
  return {
    left: Array.from({ length: rows }, (_, r) => between(a, r)),
    right: Array.from({ length: rows }, (_, r) => between(b, r)),
  };
}

function twoColumns(rows: number): { mesh: HalfEdgeMesh; left: string[]; right: string[] } {
  const mesh = new HalfEdgeMesh();
  const left = addColumn(mesh, 0, rows).right;
  const right = addColumn(mesh, 400, rows).left;
  return { mesh, left, right };
}

describe("linking boundary edges on a mesh", () => {
  test("cuts and pairs both edges, and unlinking leaves them cut", () => {
    const { mesh, left, right } = twoColumns(1);
    mesh.linkEdges(left[0]!, right[0]!);
    expect(mesh.getLinkedEdge(left[0]!)).toBe(right[0]!);
    expect(mesh.getLinkedEdge(right[0]!)).toBe(left[0]!);
    expect(mesh.isEdgeCut(left[0]!) && mesh.isEdgeCut(right[0]!)).toBe(true);

    mesh.unlinkEdge(right[0]!);
    expect(mesh.getLinkedEdge(left[0]!)).toBeNull();
    expect(mesh.isEdgeCut(left[0]!) && mesh.isEdgeCut(right[0]!)).toBe(true);
  });

  test("rejects interior edges, an edge with itself, and edges that already have a link", () => {
    const { mesh, left, right } = twoColumns(2);
    const interior = mesh.getEdges().find((e) => !mesh.isBoundaryEdge(e.id))!.id;
    expect(() => mesh.linkEdges(left[0]!, interior)).toThrow("boundary");
    expect(mesh.isEdgeCut(left[0]!)).toBe(false);
    expect(() => mesh.linkEdges(left[0]!, left[0]!)).toThrow("itself");
    mesh.linkEdges(left[0]!, right[0]!);
    expect(() => mesh.linkEdges(left[1]!, right[0]!)).toThrow("already linked");
  });

  test("drops the link when an edge is uncut, deleted or becomes interior", () => {
    const uncut = twoColumns(1);
    uncut.mesh.linkEdges(uncut.left[0]!, uncut.right[0]!);
    uncut.mesh.setEdgeCut(uncut.left[0]!, false);
    expect(uncut.mesh.getLinkedEdge(uncut.right[0]!)).toBeNull();

    const deleted = twoColumns(1);
    deleted.mesh.linkEdges(deleted.left[0]!, deleted.right[0]!);
    deleted.mesh.deleteFace(deleted.mesh.getFaces()[0]!.id);
    expect(deleted.mesh.getLinkedEdge(deleted.right[0]!)).toBeNull();

    const covered = twoColumns(1);
    covered.mesh.linkEdges(covered.left[0]!, covered.right[0]!);
    const [p, q] = covered.mesh.getEdgeEndpoints(covered.left[0]!);
    const tip = covered.mesh.addVertex({ x: 150, y: 50 });
    covered.mesh.addFace([p.id, q.id, tip.id]);
    expect(covered.mesh.getLinkedEdge(covered.right[0]!)).toBeNull();
  });
});

describe("solving linked knots", () => {
  test("one link joins two single loops into one", () => {
    const { mesh, left, right } = twoColumns(1);
    expect(solveKnot(mesh).loopCount).toBe(2);
    mesh.linkEdges(left[0]!, right[0]!);
    const topology = solveKnot(mesh);
    expect(topology.loopCount).toBe(1);
    expect(topology.openStrandCount).toBe(0);
  });

  test("the two threads run side by side: the lower end on one panel meets the lower end on the other", () => {
    const { mesh, left, right } = twoColumns(1);
    mesh.linkEdges(left[0]!, right[0]!);
    const { steps } = solveKnot(mesh).strands[0]!;
    const hop = steps.findIndex((s) => s.targetEdgeId === left[0]!);
    const next = steps[(hop + 1) % steps.length]!;
    expect(mesh.requireHalfEdge(next.halfEdgeId).edge).toBe(right[0]!);
    // Faces are wound the same way, so running along both edges in the same sense is running side by side.
    expect(next.dir).toBe(steps[hop]!.dir);
  });

  test("a free cut on a linked strand still leaves it open", () => {
    const { mesh, left, right } = twoColumns(1);
    mesh.linkEdges(left[0]!, right[0]!);
    const free = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id) && !mesh.isEdgeCut(e.id))!.id;
    mesh.setEdgeCut(free, true);
    const topology = solveKnot(mesh);
    expect(topology.strands).toHaveLength(1);
    expect(topology.strands[0]).toMatchObject({ closed: false, startCutEdgeId: free, endCutEdgeId: free });
  });

  test("weaving stays alternating across links between woven panels", () => {
    const { mesh, left, right } = twoColumns(5);
    mesh.linkEdges(left[1]!, right[2]!);
    mesh.linkEdges(left[3]!, right[4]!);
    expect(analyzeKnotInvariants(mesh).isAlternating).toBe(true);
  });
});

describe("invariants of linked knots", () => {
  /** Two copies of a prime knot in one mesh, not yet linked. */
  function twoTrefoils(): { mesh: HalfEdgeMesh; link: [string, string] } {
    const trefoil = generatePrimeKnotMesh({ knot: "3_1" });
    const mesh = new HalfEdgeMesh();
    const copies = [0, 5000].map((dx) => {
      const ids = new Map(trefoil.getVertices().map((v) => [v.id, mesh.addVertex({ x: v.x + dx, y: v.y }).id]));
      for (const f of trefoil.getFaces()) {
        mesh.addFace(trefoil.getFaceVertices(f.id).map((v) => ids.get(v.id)!));
      }
      for (const e of trefoil.getEdges()) {
        const [a, b] = trefoil.getEdgeEndpoints(e.id);
        const copy = mesh.findEdgeBetween(ids.get(a.id)!, ids.get(b.id)!)!;
        mesh.setEdgeState(copy.id, e.state);
      }
      const boundary = trefoil.getEdges().find((e) => trefoil.isBoundaryEdge(e.id))!;
      const [a, b] = trefoil.getEdgeEndpoints(boundary.id);
      return mesh.findEdgeBetween(ids.get(a.id)!, ids.get(b.id)!)!.id;
    });
    return { mesh, link: [copies[0]!, copies[1]!] };
  }

  test("linking two trefoils multiplies their Jones polynomials", () => {
    const single = analyzeKnotInvariants(generatePrimeKnotMesh({ knot: "3_1" })).jonesPolynomial!;
    const { mesh, link } = twoTrefoils();
    mesh.linkEdges(...link);
    const linked = analyzeKnotInvariants(mesh);
    expect(linked.strandCount).toBe(1);
    const product = new Map<number, number>();
    for (const [e1, c1] of single) {
      for (const [e2, c2] of single) {
        product.set(e1 + e2, (product.get(e1 + e2) ?? 0) + c1 * c2);
      }
    }
    const nonZero = [...product].filter(([, c]) => c !== 0).sort(([a], [b]) => a - b);
    expect([...linked.jonesPolynomial!].sort(([a], [b]) => a - b)).toEqual(nonZero);
  });

  test("a second link around a ring of uncrossed faces splits off an unlinked loop", () => {
    const { mesh, left, right } = twoColumns(2);
    for (const e of mesh.getEdges()) {
      mesh.setEdgeState(e.id, "straight");
    }
    mesh.linkEdges(left[0]!, right[0]!);
    mesh.linkEdges(left[1]!, right[1]!);
    const invariants = analyzeKnotInvariants(mesh);
    expect(invariants.strandCount).toBe(2);
    expect(invariants.jonesFormatted).toBe("-t^(-1/2) - t^(1/2)");
    expect(invariants.classification?.name).toBe("Unlink");
  });
});

describe("single-strand solving across links", () => {
  test("linked components count as one, and their cuts as no free ends", () => {
    const { mesh, left, right } = twoColumns(2);
    expect(countFaceComponents(mesh)).toBe(2);
    expect(countMinimumStrands(mesh)).toBe(2);
    mesh.linkEdges(left[0]!, right[0]!);
    expect(countFaceComponents(mesh)).toBe(1);
    expect(countMinimumStrands(mesh)).toBe(1);
  });

  test("reaches one strand over two linked panels", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200, margin: 0 });
    const other = addColumn(mesh, 900, 4).left;
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id) && !other.includes(e.id))!.id;
    mesh.linkEdges(boundary, other[1]!);
    expect(solveSingleStrand(mesh).afterLoopCount).toBe(1);
    expect(solveKnot(mesh).strands).toHaveLength(1);
  });
});
