import type { Vec2 } from "../math/index.ts";
import type { CrossingChirality, HalfEdgeMesh } from "../mesh/index.ts";
import { solveKnot } from "./solveKnot.ts";
import type { KnotTopology, Strand } from "./types.ts";
import { UnionFind } from "./unionFind.ts";

export const MAX_JONES_REDUCED_CROSSINGS = 16;

export interface TaitVertex {
  readonly id: string;
  readonly faceIds: readonly string[];
  readonly position: Vec2;
}

export interface TaitEdge {
  readonly edgeId: string;
  readonly u: string;
  readonly v: string;
  readonly chirality: CrossingChirality;
  readonly midpoint: Vec2;
}

export interface SignedTaitGraph {
  readonly vertices: readonly TaitVertex[];
  readonly edges: readonly TaitEdge[];
  /** Straight edges and links between faces that were already one vertex; each closes a ring that splits off a loop. */
  readonly ringCount: number;
}

export type ReidemeisterMove = "R1" | "R2";

export interface RedundantCrossing {
  readonly edgeId: string;
  readonly move: ReidemeisterMove;
}

export type LaurentPoly = ReadonlyMap<number, number>;

export interface KnotClassification {
  readonly rolfsen: string;
  readonly name: string;
  readonly components: number;
  readonly isMirror: boolean;
  readonly amphichiral: boolean;
}

export interface KnotInvariants {
  readonly strandCount: number;
  readonly loopCount: number;
  readonly openStrandCount: number;
  readonly crossingCount: number;
  readonly reducedCrossingCount: number;
  readonly writhe: number;
  readonly strandWrithes: readonly number[];
  readonly linkingMatrix: readonly (readonly number[])[];
  readonly isAlternating: boolean;
  readonly taitGraph: SignedTaitGraph;
  readonly redundantCrossings: readonly RedundantCrossing[];
  readonly redundantEdgeIds: ReadonlySet<string>;
  readonly exactWithinBudget: boolean;
  readonly kauffmanBracket: LaurentPoly | null;
  readonly jonesPolynomial: LaurentPoly | null;
  readonly jonesFormatted: string | null;
  readonly classification: KnotClassification | null;
}

function averageFaceCentroids(mesh: HalfEdgeMesh, faceIds: readonly string[]): Vec2 {
  if (faceIds.length === 0) {
    return { x: 0, y: 0 };
  }
  let sx = 0;
  let sy = 0;
  for (const faceId of faceIds) {
    const c = mesh.getFaceCentroid(faceId);
    sx += c.x;
    sy += c.y;
  }
  return { x: sx / faceIds.length, y: sy / faceIds.length };
}

/**
 * Extract the signed Tait multigraph from `mesh`.
 * Adjacent faces separated by `"straight"` edges, and faces joined by a strand link, merge into one Tait vertex;
 * interior `"cross"` edges become signed Tait edges; `"wall"` / boundary edges are omitted.
 */
export function extractSignedTaitGraph(mesh: HalfEdgeMesh): SignedTaitGraph {
  const faces = mesh.getFaces();
  const faceIndex = new Map<string, number>();
  for (let i = 0; i < faces.length; i++) {
    faceIndex.set(faces[i]!.id, i);
  }

  const uf = new UnionFind(faces.length);
  let ringCount = 0;
  const mergeFaces = (faceA: string, faceB: string): void => {
    const a = faceIndex.get(faceA)!;
    const b = faceIndex.get(faceB)!;
    if (uf.find(a) === uf.find(b)) {
      ringCount += 1;
    } else {
      uf.union(a, b);
    }
  };

  for (const edge of mesh.getEdges()) {
    if (mesh.getEffectiveEdgeState(edge.id) !== "straight") {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    if (he.face !== null && twin.face !== null) {
      mergeFaces(he.face, twin.face);
    }
  }

  for (const [a, b] of mesh.getLinks()) {
    mergeFaces(mesh.getInnerHalfEdge(a).face!, mesh.getInnerHalfEdge(b).face!);
  }

  const groupFaces = new Map<number, string[]>();
  for (let i = 0; i < faces.length; i++) {
    const root = uf.find(i);
    let list = groupFaces.get(root);
    if (!list) {
      list = [];
      groupFaces.set(root, list);
    }
    list.push(faces[i]!.id);
  }

  const vertices: TaitVertex[] = [];
  const vertexByFace = new Map<string, string>();
  for (const memberFaceIds of groupFaces.values()) {
    const id = `tv-${vertices.length}`;
    vertices.push({
      id,
      faceIds: memberFaceIds,
      position: averageFaceCentroids(mesh, memberFaceIds),
    });
    for (const faceId of memberFaceIds) {
      vertexByFace.set(faceId, id);
    }
  }

  const edges: TaitEdge[] = [];
  for (const edge of mesh.getEdges()) {
    if (mesh.getEffectiveEdgeState(edge.id) !== "cross") {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    if (he.face === null || twin.face === null) {
      continue;
    }
    edges.push({
      edgeId: edge.id,
      u: vertexByFace.get(he.face)!,
      v: vertexByFace.get(twin.face)!,
      chirality: mesh.getEdgeChirality(edge.id),
      midpoint: mesh.getEdgeMidpoint(edge.id),
    });
  }

  return { vertices, edges, ringCount };
}

/**
 * Recompute vertex positions (averaged over member face centroids) and edge midpoints
 * on an existing `SignedTaitGraph` after vertex coordinates move.
 */
export function refreshTaitGraphPositions(
  mesh: HalfEdgeMesh,
  graph: SignedTaitGraph,
): SignedTaitGraph {
  return {
    vertices: graph.vertices.map((vertex) => ({
      ...vertex,
      position:
        vertex.faceIds.length === 0 ? vertex.position : averageFaceCentroids(mesh, vertex.faceIds),
    })),
    edges: graph.edges.map((edge) => ({
      ...edge,
      midpoint: mesh.getEdgeMidpoint(edge.edgeId),
    })),
    ringCount: graph.ringCount,
  };
}

/** Format a Jones polynomial (`halfExp -> coeff`, representing `t^(halfExp/2)`) as a readable string. */
export function formatJonesPolynomial(poly: LaurentPoly): string {
  const terms = [...poly.entries()]
    .filter(([, coeff]) => coeff !== 0)
    .sort(([a], [b]) => a - b);
  if (terms.length === 0) {
    return "0";
  }
  const parts: string[] = [];
  for (let i = 0; i < terms.length; i++) {
    const [halfExp, coeff] = terms[i]!;
    const abs = Math.abs(coeff);
    let varPart = "";
    if (halfExp !== 0) {
      if (halfExp % 2 === 0) {
        const exp = halfExp / 2;
        varPart = exp === 1 ? "t" : `t^${exp}`;
      } else {
        varPart = `t^(${halfExp}/2)`;
      }
    }
    const termBody = varPart === "" ? String(abs) : abs === 1 ? varPart : `${abs}${varPart}`;
    if (i === 0) {
      parts.push(coeff < 0 ? `-${termBody}` : termBody);
    } else {
      parts.push(coeff < 0 ? ` - ${termBody}` : ` + ${termBody}`);
    }
  }
  return parts.join("");
}

function computeIsAlternating(strands: readonly Strand[]): boolean {
  for (const strand of strands) {
    const parities: ("over" | "under")[] = [];
    for (const step of strand.steps) {
      if (step.parity !== null) {
        parities.push(step.parity);
      }
    }
    if (parities.length >= 2) {
      const limit = strand.closed ? parities.length : parities.length - 1;
      for (let i = 0; i < limit; i++) {
        if (parities[i] === parities[(i + 1) % parities.length]) {
          return false;
        }
      }
    }
  }
  return true;
}

function computeCrossingSigns(
  mesh: HalfEdgeMesh,
  topo: KnotTopology,
): {
  writhe: number;
  strandWrithes: number[];
  linkingMatrix: number[][];
} {
  const n = topo.strands.length;
  const strandIndex = new Map<string, number>();
  const strandById = new Map<string, Strand>();
  for (let i = 0; i < n; i++) {
    const strand = topo.strands[i]!;
    strandIndex.set(strand.id, i);
    strandById.set(strand.id, strand);
  }

  let writhe = 0;
  const strandWrithes = new Array<number>(n).fill(0);
  const linkingSums = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (const crossing of topo.crossings) {
    const overStrand = strandById.get(crossing.overStrandId);
    const underStrand = strandById.get(crossing.underStrandId);
    if (!overStrand || !underStrand) {
      throw new Error(`Crossing "${crossing.edgeId}" references unknown strand`);
    }
    const overStep = overStrand.steps[crossing.overStepIndex]!;
    const underStep = underStrand.steps[crossing.underStepIndex]!;
    const sameSide = overStep.targetHalfEdgeId === underStep.targetHalfEdgeId;
    const chirality = mesh.getEdgeChirality(crossing.edgeId);
    const sign: 1 | -1 = chirality === "left" ? (sameSide ? -1 : 1) : sameSide ? 1 : -1;

    writhe += sign;
    const i = strandIndex.get(crossing.overStrandId)!;
    const j = strandIndex.get(crossing.underStrandId)!;
    if (i === j) {
      strandWrithes[i] = strandWrithes[i]! + sign;
    } else {
      linkingSums[i]![j] = linkingSums[i]![j]! + sign;
      linkingSums[j]![i] = linkingSums[j]![i]! + sign;
    }
  }

  const linkingMatrix = linkingSums.map((row) =>
    row.map((sum) => {
      const lk = sum / 2;
      return lk === 0 ? 0 : lk;
    }),
  );

  return { writhe, strandWrithes, linkingMatrix };
}

interface SimpleEdge {
  readonly u: number;
  readonly v: number;
  readonly chirality: CrossingChirality;
  readonly edgeId?: string;
}

interface ReducedTaitGraph {
  readonly vertexCount: number;
  readonly edges: SimpleEdge[];
  readonly curlDelta: number;
  readonly curlCount: number;
  readonly redundantCrossings: readonly RedundantCrossing[];
}

function simplifyEdges(
  vertexCount: number,
  inputEdges: readonly SimpleEdge[],
): ReducedTaitGraph {
  const activeVertices = new Set<number>();
  const adj: Set<number>[] = Array.from({ length: vertexCount }, (_, i) => {
    activeVertices.add(i);
    return new Set<number>();
  });

  const edges = inputEdges.map((e, idx) => {
    adj[e.u]!.add(idx);
    adj[e.v]!.add(idx);
    return { edgeId: e.edgeId, u: e.u, v: e.v, chirality: e.chirality, active: true };
  });

  let curlDelta = 0;
  let curlCount = 0;
  const redundantCrossings: RedundantCrossing[] = [];

  const deactivate = (idx: number): void => {
    const e = edges[idx]!;
    e.active = false;
    adj[e.u]!.delete(idx);
    adj[e.v]!.delete(idx);
  };

  const recordRedundant = (edgeId: string | undefined, move: ReidemeisterMove): void => {
    if (edgeId !== undefined) {
      redundantCrossings.push({ edgeId, move });
    }
  };

  let changed = true;
  while (changed) {
    changed = false;

    // 1. R-I self-loops
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (!e.active || e.u !== e.v) {
        continue;
      }
      deactivate(i);
      curlCount += 1;
      curlDelta += e.chirality === "left" ? -1 : 1;
      recordRedundant(e.edgeId, "R1");
      changed = true;
    }
    if (changed) {
      continue;
    }

    // 2. R-I pendants (degree-1 vertex)
    for (const u of activeVertices) {
      if (adj[u]!.size !== 1) {
        continue;
      }
      const [eIdx] = adj[u]!;
      const e = edges[eIdx!]!;
      if (!e.active || e.u === e.v) {
        continue;
      }
      deactivate(eIdx!);
      activeVertices.delete(u);
      curlCount += 1;
      curlDelta += e.chirality === "left" ? 1 : -1;
      recordRedundant(e.edgeId, "R1");
      changed = true;
      break;
    }
    if (changed) {
      continue;
    }

    // 3. R-II parallel digons (opposite-chirality pair between same {u, v})
    const buckets = new Map<string, { left?: number; right?: number }>();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (!e.active || e.u === e.v) {
        continue;
      }
      const a = Math.min(e.u, e.v);
      const b = Math.max(e.u, e.v);
      const key = `${a}:${b}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {};
        buckets.set(key, bucket);
      }
      if (e.chirality === "left" && bucket.left === undefined) {
        bucket.left = i;
      } else if (e.chirality === "right" && bucket.right === undefined) {
        bucket.right = i;
      }
      if (bucket.left !== undefined && bucket.right !== undefined) {
        const lIdx = bucket.left;
        const rIdx = bucket.right;
        deactivate(lIdx);
        deactivate(rIdx);
        recordRedundant(edges[lIdx]!.edgeId, "R2");
        recordRedundant(edges[rIdx]!.edgeId, "R2");
        changed = true;
        break;
      }
    }
    if (changed) {
      continue;
    }

    // 4. R-II series pairs (degree-2 vertex with opposite-chirality edges to distinct u, v)
    for (const x of activeVertices) {
      if (adj[x]!.size !== 2) {
        continue;
      }
      const [idx1, idx2] = [...adj[x]!];
      const e1 = edges[idx1!]!;
      const e2 = edges[idx2!]!;
      if (!e1.active || !e2.active || e1.u === e1.v || e2.u === e2.v) {
        continue;
      }
      if (e1.chirality === e2.chirality) {
        continue;
      }
      const u = e1.u === x ? e1.v : e1.u;
      const v = e2.u === x ? e2.v : e2.u;
      if (u === v) {
        continue;
      }

      deactivate(idx1!);
      deactivate(idx2!);
      activeVertices.delete(x);

      for (const fIdx of adj[v]!) {
        const f = edges[fIdx]!;
        if (f.u === v) {
          f.u = u;
        }
        if (f.v === v) {
          f.v = u;
        }
        adj[u]!.add(fIdx);
      }
      adj[v]!.clear();
      activeVertices.delete(v);

      recordRedundant(e1.edgeId, "R2");
      recordRedundant(e2.edgeId, "R2");
      changed = true;
      break;
    }
  }

  const remap = new Map<number, number>();
  let nextIdx = 0;
  for (const v of activeVertices) {
    remap.set(v, nextIdx++);
  }
  const outEdges: SimpleEdge[] = [];
  for (const e of edges) {
    if (e.active) {
      outEdges.push({
        u: remap.get(e.u)!,
        v: remap.get(e.v)!,
        chirality: e.chirality,
      });
    }
  }
  return { vertexCount: nextIdx, edges: outEdges, curlDelta, curlCount, redundantCrossings };
}

function reduceTaitGraph(graph: SignedTaitGraph): ReducedTaitGraph {
  const vertexIndex = new Map<string, number>();
  for (let i = 0; i < graph.vertices.length; i++) {
    vertexIndex.set(graph.vertices[i]!.id, i);
  }
  const indexedEdges: SimpleEdge[] = graph.edges.map((e) => ({
    edgeId: e.edgeId,
    u: vertexIndex.get(e.u)!,
    v: vertexIndex.get(e.v)!,
    chirality: e.chirality,
  }));
  return simplifyEdges(graph.vertices.length, indexedEdges);
}

type MutablePoly = Map<number, number>;

function normExp(exp: number): number {
  return exp === 0 ? 0 : exp;
}

function polyAdd(a: LaurentPoly, b: LaurentPoly): MutablePoly {
  const out = new Map<number, number>(a);
  for (const [exp, coeff] of b) {
    const next = (out.get(exp) ?? 0) + coeff;
    if (next === 0) {
      out.delete(exp);
    } else {
      out.set(normExp(exp), next);
    }
  }
  return out;
}

function polyScaleShift(p: LaurentPoly, factor: number, expShift: number): MutablePoly {
  if (factor === 0) {
    return new Map();
  }
  const out = new Map<number, number>();
  for (const [exp, coeff] of p) {
    const next = coeff * factor;
    if (next !== 0) {
      out.set(normExp(exp + expShift), next);
    }
  }
  return out;
}

function polyMul(a: LaurentPoly, b: LaurentPoly): MutablePoly {
  if (a.size === 0 || b.size === 0) {
    return new Map();
  }
  const out = new Map<number, number>();
  for (const [ea, ca] of a) {
    for (const [eb, cb] of b) {
      const exp = normExp(ea + eb);
      const next = (out.get(exp) ?? 0) + ca * cb;
      if (next === 0) {
        out.delete(exp);
      } else {
        out.set(exp, next);
      }
    }
  }
  return out;
}

const LOOP_FACTOR: LaurentPoly = new Map([
  [2, -1],
  [-2, -1],
]);

function loopFactorPower(k: number): MutablePoly {
  if (k <= 0) {
    return new Map([[0, 1]]);
  }
  let res: MutablePoly = new Map([[0, 1]]);
  let base: LaurentPoly = LOOP_FACTOR;
  let exp = k;
  while (exp > 0) {
    if (exp & 1) {
      res = polyMul(res, base);
    }
    exp >>= 1;
    if (exp > 0) {
      base = polyMul(base, base);
    }
  }
  return res;
}

function splitConnectedComponents(
  vertexCount: number,
  edges: readonly SimpleEdge[],
): { vertexCount: number; edges: SimpleEdge[] }[] {
  const uf = new UnionFind(vertexCount);
  for (const e of edges) {
    uf.union(e.u, e.v);
  }
  const compVerts = new Map<number, number[]>();
  for (let v = 0; v < vertexCount; v++) {
    const r = uf.find(v);
    let list = compVerts.get(r);
    if (!list) {
      list = [];
      compVerts.set(r, list);
    }
    list.push(v);
  }
  if (compVerts.size <= 1) {
    return [{ vertexCount, edges: [...edges] }];
  }

  const compEdges = new Map<number, SimpleEdge[]>();
  for (const r of compVerts.keys()) {
    compEdges.set(r, []);
  }
  const vertLocal = new Map<number, number>();
  for (const [r, vs] of compVerts) {
    vs.forEach((v, idx) => vertLocal.set(v, idx));
    compEdges.set(r, []);
  }
  for (const e of edges) {
    const r = uf.find(e.u);
    compEdges.get(r)!.push({
      u: vertLocal.get(e.u)!,
      v: vertLocal.get(e.v)!,
      chirality: e.chirality,
    });
  }

  const result: { vertexCount: number; edges: SimpleEdge[] }[] = [];
  for (const [r, vs] of compVerts) {
    result.push({ vertexCount: vs.length, edges: compEdges.get(r)! });
  }
  return result;
}

function canonicalEdgeKey(vertexCount: number, edges: readonly SimpleEdge[]): string {
  const tokens = edges
    .map((e) => {
      const a = Math.min(e.u, e.v);
      const b = Math.max(e.u, e.v);
      return `${a}-${b}:${e.chirality === "left" ? "L" : "R"}`;
    })
    .sort();
  return `${vertexCount}|${tokens.join(",")}`;
}

function solveBracketMemo(
  vertexCount: number,
  edges: readonly SimpleEdge[],
  memo: Map<string, LaurentPoly>,
): LaurentPoly {
  const simp = simplifyEdges(vertexCount, edges);
  let poly: LaurentPoly;

  if (simp.edges.length === 0) {
    poly = loopFactorPower(Math.max(0, simp.vertexCount - 1));
  } else {
    const comps = splitConnectedComponents(simp.vertexCount, simp.edges);
    if (comps.length > 1) {
      let acc: MutablePoly = loopFactorPower(comps.length - 1);
      for (const comp of comps) {
        const subPoly =
          comp.edges.length === 0
            ? new Map([[0, 1]])
            : solveBracketMemo(comp.vertexCount, comp.edges, memo);
        acc = polyMul(acc, subPoly);
      }
      poly = acc;
    } else {
      const key = canonicalEdgeKey(simp.vertexCount, simp.edges);
      const cached = memo.get(key);
      if (cached) {
        poly = cached;
      } else {
        // Branch on the first edge (deterministic)
        const branch = simp.edges[0]!;
        const rest = simp.edges.slice(1);
        const deleted = solveBracketMemo(simp.vertexCount, rest, memo);

        const keep = Math.min(branch.u, branch.v);
        const drop = Math.max(branch.u, branch.v);
        const contractedEdges: SimpleEdge[] = rest.map((e) => {
          let u = e.u === drop ? keep : e.u;
          let v = e.v === drop ? keep : e.v;
          if (u > drop) u -= 1;
          if (v > drop) v -= 1;
          return { u, v, chirality: e.chirality };
        });
        const contracted = solveBracketMemo(simp.vertexCount - 1, contractedEdges, memo);

        const delShift = branch.chirality === "left" ? 1 : -1;
        const conShift = branch.chirality === "left" ? -1 : 1;
        const combined = polyAdd(
          polyScaleShift(deleted, 1, delShift),
          polyScaleShift(contracted, 1, conShift),
        );
        memo.set(key, combined);
        poly = combined;
      }
    }
  }

  if (simp.curlCount === 0 && simp.curlDelta === 0) {
    return poly;
  }
  const factor = simp.curlCount % 2 === 1 ? -1 : 1;
  return polyScaleShift(poly, factor, 3 * simp.curlDelta);
}

function polyEqual(a: LaurentPoly, b: LaurentPoly): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [exp, coeff] of a) {
    if (b.get(exp) !== coeff) {
      return false;
    }
  }
  return true;
}

function mirrorPoly(p: LaurentPoly): MutablePoly {
  const out = new Map<number, number>();
  for (const [exp, coeff] of p) {
    out.set(normExp(-exp), coeff);
  }
  return out;
}

function shiftPoly(p: LaurentPoly, delta: number): MutablePoly {
  if (delta === 0) {
    return new Map(p);
  }
  const out = new Map<number, number>();
  for (const [exp, coeff] of p) {
    out.set(normExp(exp + delta), coeff);
  }
  return out;
}

function polyFromPairs(pairs: readonly (readonly [number, number])[]): LaurentPoly {
  return new Map(pairs);
}

interface KnotTableEntry {
  readonly rolfsen: string;
  readonly name: string;
  readonly components: number;
  readonly amphichiral: boolean;
  readonly poly: LaurentPoly;
}

const KNOT_TABLE: readonly KnotTableEntry[] = [
  { rolfsen: "0_1", name: "Unknot", components: 1, amphichiral: true, poly: polyFromPairs([[0, 1]]) },
  { rolfsen: "3_1", name: "Trefoil", components: 1, amphichiral: false, poly: polyFromPairs([[2, 1], [6, 1], [8, -1]]) },
  { rolfsen: "4_1", name: "Figure-eight", components: 1, amphichiral: true, poly: polyFromPairs([[-4, 1], [-2, -1], [0, 1], [2, -1], [4, 1]]) },
  { rolfsen: "5_1", name: "Cinquefoil", components: 1, amphichiral: false, poly: polyFromPairs([[4, 1], [8, 1], [10, -1], [12, 1], [14, -1]]) },
  { rolfsen: "5_2", name: "Three-twist", components: 1, amphichiral: false, poly: polyFromPairs([[2, 1], [4, -1], [6, 2], [8, -1], [10, 1], [12, -1]]) },
  { rolfsen: "6_1", name: "Stevedore", components: 1, amphichiral: false, poly: polyFromPairs([[-4, 1], [-2, -1], [0, 2], [2, -2], [4, 1], [6, -1], [8, 1]]) },
  { rolfsen: "6_2", name: "6_2", components: 1, amphichiral: false, poly: polyFromPairs([[-2, 1], [0, -1], [2, 2], [4, -2], [6, 2], [8, -2], [10, 1]]) },
  { rolfsen: "6_3", name: "6_3", components: 1, amphichiral: true, poly: polyFromPairs([[-6, -1], [-4, 2], [-2, -2], [0, 3], [2, -2], [4, 2], [6, -1]]) },
  { rolfsen: "7_1", name: "Septafoil", components: 1, amphichiral: false, poly: polyFromPairs([[6, 1], [10, 1], [12, -1], [14, 1], [16, -1], [18, 1], [20, -1]]) },
  { rolfsen: "7_2", name: "7_2", components: 1, amphichiral: false, poly: polyFromPairs([[2, 1], [4, -1], [6, 2], [8, -2], [10, 2], [12, -1], [14, 1], [16, -1]]) },
  { rolfsen: "7_3", name: "7_3", components: 1, amphichiral: false, poly: polyFromPairs([[4, 1], [6, -1], [8, 2], [10, -2], [12, 3], [14, -2], [16, 1], [18, -1]]) },
  { rolfsen: "7_4", name: "7_4", components: 1, amphichiral: false, poly: polyFromPairs([[2, 1], [4, -2], [6, 3], [8, -2], [10, 3], [12, -2], [14, 1], [16, -1]]) },
  { rolfsen: "7_5", name: "7_5", components: 1, amphichiral: false, poly: polyFromPairs([[4, 1], [6, -1], [8, 3], [10, -3], [12, 3], [14, -3], [16, 2], [18, -1]]) },
  { rolfsen: "7_6", name: "7_6", components: 1, amphichiral: false, poly: polyFromPairs([[-2, 1], [0, -2], [2, 3], [4, -3], [6, 4], [8, -3], [10, 2], [12, -1]]) },
  { rolfsen: "7_7", name: "7_7", components: 1, amphichiral: false, poly: polyFromPairs([[-6, -1], [-4, 3], [-2, -3], [0, 4], [2, -4], [4, 3], [6, -2], [8, 1]]) },
  { rolfsen: "2^2_1", name: "Hopf link", components: 2, amphichiral: false, poly: polyFromPairs([[1, -1], [5, -1]]) },
  { rolfsen: "4^2_1", name: "Solomon link", components: 2, amphichiral: false, poly: polyFromPairs([[3, -1], [7, -1], [9, 1], [11, -1]]) },
  { rolfsen: "5^2_1", name: "Whitehead link", components: 2, amphichiral: false, poly: polyFromPairs([[-3, -1], [-1, 1], [1, -2], [3, 1], [5, -2], [7, 1]]) },
];

const UNLINK_JONES_FACTOR: LaurentPoly = new Map([
  [-1, -1],
  [1, -1],
]);

function unlinkJonesPoly(components: number): MutablePoly {
  let res: MutablePoly = new Map([[0, 1]]);
  for (let i = 1; i < components; i++) {
    res = polyMul(res, UNLINK_JONES_FACTOR);
  }
  return res;
}

function matchInTable(
  poly: LaurentPoly,
  candidates: readonly KnotTableEntry[],
): KnotClassification | null {
  const mirrored = mirrorPoly(poly);
  for (const entry of candidates) {
    if (polyEqual(poly, entry.poly)) {
      return {
        rolfsen: entry.rolfsen,
        name: entry.name,
        components: entry.components,
        isMirror: false,
        amphichiral: entry.amphichiral,
      };
    }
    if (polyEqual(mirrored, entry.poly)) {
      return {
        rolfsen: entry.rolfsen,
        name: entry.name,
        components: entry.components,
        isMirror: !entry.amphichiral,
        amphichiral: entry.amphichiral,
      };
    }
  }
  return null;
}

function classifyKnot(
  jones: LaurentPoly,
  components: number,
  reducedCrossingCount: number,
  linkingMatrix: readonly (readonly number[])[],
): KnotClassification | null {
  if (components >= 2 && (reducedCrossingCount === 0 || polyEqual(jones, unlinkJonesPoly(components)))) {
    return {
      rolfsen: `0^${components}_1`,
      name: "Unlink",
      components,
      isMirror: false,
      amphichiral: true,
    };
  }

  const candidates = KNOT_TABLE.filter((entry) => entry.components === components);
  const direct = matchInTable(jones, candidates);
  if (direct) {
    return direct;
  }

  if (components === 2) {
    const lk = linkingMatrix[0]?.[1] ?? 0;
    if (lk !== 0) {
      return matchInTable(shiftPoly(jones, -6 * lk), candidates);
    }
  }

  return null;
}

function bracketToJones(bracket: LaurentPoly, writhe: number): LaurentPoly {
  const shiftA = -3 * writhe;
  const sign = Math.abs(shiftA) % 2 === 1 ? -1 : 1;
  const out = new Map<number, number>();
  for (const [expA, coeff] of bracket) {
    const fExpA = expA + shiftA;
    const fCoeff = coeff * sign;
    const halfExp = normExp(-fExpA / 2);
    if (!Number.isInteger(halfExp)) {
      throw new Error(`Unexpected odd exponent ${fExpA} in normalized Kauffman bracket`);
    }
    const prev = out.get(halfExp) ?? 0;
    const next = prev + fCoeff;
    if (next === 0) {
      out.delete(halfExp);
    } else {
      out.set(halfExp, next);
    }
  }
  return out;
}

/**
 * Compute O(|C|) topological invariants, graph-level R-I/R-II reductions, and
 * budgeted exact Kauffman bracket, Jones polynomial, and Rolfsen classification.
 */
export function analyzeKnotInvariants(
  mesh: HalfEdgeMesh,
  topology?: KnotTopology,
): KnotInvariants {
  const topo = topology ?? solveKnot(mesh);
  const taitGraph = extractSignedTaitGraph(mesh);
  const strandCount = topo.strands.length;
  const loopCount = topo.loopCount;
  const openStrandCount = topo.openStrandCount;
  const crossingCount = topo.crossings.length;

  if (strandCount === 0) {
    return {
      strandCount: 0,
      loopCount: 0,
      openStrandCount: 0,
      crossingCount: 0,
      reducedCrossingCount: 0,
      writhe: 0,
      strandWrithes: [],
      linkingMatrix: [],
      isAlternating: true,
      taitGraph,
      redundantCrossings: [],
      redundantEdgeIds: new Set(),
      exactWithinBudget: true,
      kauffmanBracket: null,
      jonesPolynomial: null,
      jonesFormatted: null,
      classification: null,
    };
  }

  const isAlternating = computeIsAlternating(topo.strands);
  if (openStrandCount > 0) {
    return {
      strandCount,
      loopCount,
      openStrandCount,
      crossingCount,
      reducedCrossingCount: crossingCount,
      writhe: 0,
      strandWrithes: [],
      linkingMatrix: [],
      isAlternating,
      taitGraph,
      redundantCrossings: [],
      redundantEdgeIds: new Set(),
      exactWithinBudget: true,
      kauffmanBracket: null,
      jonesPolynomial: null,
      jonesFormatted: null,
      classification: null,
    };
  }

  const { writhe, strandWrithes, linkingMatrix } = computeCrossingSigns(mesh, topo);
  const reduced = reduceTaitGraph(taitGraph);
  const reducedCrossingCount = reduced.edges.length;
  const redundantEdgeIds = new Set(reduced.redundantCrossings.map((rc) => rc.edgeId));
  const exactWithinBudget = reducedCrossingCount <= MAX_JONES_REDUCED_CROSSINGS;

  if (!exactWithinBudget) {
    return {
      strandCount,
      loopCount,
      openStrandCount,
      crossingCount,
      reducedCrossingCount,
      writhe,
      strandWrithes,
      linkingMatrix,
      isAlternating,
      taitGraph,
      redundantCrossings: reduced.redundantCrossings,
      redundantEdgeIds,
      exactWithinBudget: false,
      kauffmanBracket: null,
      jonesPolynomial: null,
      jonesFormatted: null,
      classification: null,
    };
  }

  const memo = new Map<string, LaurentPoly>();
  const reducedBracket = polyMul(
    solveBracketMemo(reduced.vertexCount, reduced.edges, memo),
    loopFactorPower(taitGraph.ringCount),
  );
  const kauffmanBracket = polyScaleShift(
    reducedBracket,
    reduced.curlCount % 2 === 1 ? -1 : 1,
    3 * reduced.curlDelta,
  );
  const jonesPolynomial = bracketToJones(kauffmanBracket, writhe);
  const jonesFormatted = formatJonesPolynomial(jonesPolynomial);
  const classification = classifyKnot(
    jonesPolynomial,
    strandCount,
    reducedCrossingCount,
    linkingMatrix,
  );

  return {
    strandCount,
    loopCount,
    openStrandCount,
    crossingCount,
    reducedCrossingCount,
    writhe,
    strandWrithes,
    linkingMatrix,
    isAlternating,
    taitGraph,
    redundantCrossings: reduced.redundantCrossings,
    redundantEdgeIds,
    exactWithinBudget: true,
    kauffmanBracket,
    jonesPolynomial,
    jonesFormatted,
    classification,
  };
}
