import type { Vec2 } from "../math/index.ts";
import type { EdgeState, HalfEdgeMesh } from "../mesh/index.ts";
import { solveKnot } from "./solveKnot.ts";
import { UnionFind } from "./unionFind.ts";

export interface EdgeFlip {
  readonly edgeId: string;
  readonly from: EdgeState;
  readonly to: EdgeState;
}

export interface SingleStrandOptions {
  readonly candidateEdgeIds?: ReadonlySet<string>;
}

export interface SingleStrandResult {
  readonly flips: readonly EdgeFlip[];
  readonly beforeLoopCount: number;
  readonly afterLoopCount: number;
  /** Edge-connected face components; each ends up as exactly one strand. */
  readonly componentCount: number;
}

interface Candidate {
  readonly edgeId: string;
  readonly from: EdgeState;
  readonly strandA: number;
  readonly strandB: number;
  readonly faceA: number;
  readonly faceB: number;
  readonly centroidDist: number;
  readonly endpoints: readonly [string, string];
}

interface CandidateEval {
  readonly to: EdgeState;
  readonly tier: number;
  readonly nonCrossNeighbors: number;
}

const DIST_EPS = 1e-9;

/**
 * Dynamic Tait multigraph maintained over face equivalence classes ("straight"-merged vertices)
 * with current interior "cross" edges as multigraph edges.
 */
class DynamicTaitGraph {
  private readonly uf: UnionFind;
  private readonly adj = new Map<number, Map<number, number>>();

  constructor(mesh: HalfEdgeMesh) {
    const faces = mesh.getFaces();
    const faceIndex = new Map(faces.map((f, i) => [f.id, i]));
    this.uf = new UnionFind(faces.length);

    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id) || edge.state !== "straight") {
        continue;
      }
      const he = mesh.requireHalfEdge(edge.halfEdge);
      const twin = mesh.requireHalfEdge(he.twin);
      if (he.face !== null && twin.face !== null) {
        this.uf.union(faceIndex.get(he.face)!, faceIndex.get(twin.face)!);
      }
    }

    for (const [a, b] of mesh.getLinks()) {
      this.uf.union(faceIndex.get(mesh.getInnerHalfEdge(a).face!)!, faceIndex.get(mesh.getInnerHalfEdge(b).face!)!);
    }

    for (const edge of mesh.getEdges()) {
      if (mesh.isBoundaryEdge(edge.id) || edge.state !== "cross") {
        continue;
      }
      const he = mesh.requireHalfEdge(edge.halfEdge);
      const twin = mesh.requireHalfEdge(he.twin);
      if (he.face !== null && twin.face !== null) {
        this.addEdge(faceIndex.get(he.face)!, faceIndex.get(twin.face)!);
      }
    }
  }

  find(faceIdx: number): number {
    return this.uf.find(faceIdx);
  }

  edgeCount(rootA: number, rootB: number): number {
    if (rootA === rootB) {
      return 0;
    }
    return this.adj.get(rootA)?.get(rootB) ?? 0;
  }

  addEdge(faceA: number, faceB: number): void {
    const ra = this.uf.find(faceA);
    const rb = this.uf.find(faceB);
    if (ra === rb) {
      return;
    }
    this.addDirected(ra, rb, 1);
    this.addDirected(rb, ra, 1);
  }

  deleteEdge(faceA: number, faceB: number): void {
    const ra = this.uf.find(faceA);
    const rb = this.uf.find(faceB);
    if (ra === rb) {
      return;
    }
    this.addDirected(ra, rb, -1);
    this.addDirected(rb, ra, -1);
  }

  contract(faceA: number, faceB: number): void {
    const ra = this.uf.find(faceA);
    const rb = this.uf.find(faceB);
    if (ra === rb) {
      return;
    }
    this.adj.get(ra)?.delete(rb);
    this.adj.get(rb)?.delete(ra);

    this.uf.union(ra, rb);
    const keep = this.uf.find(ra);
    const drop = keep === ra ? rb : ra;

    const dropNeighbors = this.adj.get(drop);
    if (dropNeighbors) {
      for (const [w, count] of dropNeighbors) {
        if (w === keep || w === drop || count <= 0) {
          continue;
        }
        this.adj.get(w)?.delete(drop);
        this.addDirected(keep, w, count);
        this.addDirected(w, keep, count);
      }
      this.adj.delete(drop);
    }
  }

  /** Cycle rank β1 = |E_c| - |V_c| + 1 over non-loop edges in the component of `startRoot`. */
  componentCycleRank(startRoot: number): number {
    const visited = new Set<number>([startRoot]);
    const queue = [startRoot];
    let degreeSum = 0;

    for (let head = 0; head < queue.length; head++) {
      const u = queue[head]!;
      const neighbors = this.adj.get(u);
      if (!neighbors) {
        continue;
      }
      for (const [v, count] of neighbors) {
        if (count <= 0) {
          continue;
        }
        degreeSum += count;
        if (!visited.has(v)) {
          visited.add(v);
          queue.push(v);
        }
      }
    }

    const edgeCount = degreeSum / 2;
    return edgeCount - visited.size + 1;
  }

  /**
   * Whether deleting one edge between `rootA` and `rootB` (with multiplicity >= 2)
   * leaves at least one non-trivial cycle (β1' > 0) in that Tait component.
   */
  preservesNonTrivialCycleOnDelete(
    rootA: number,
    rootB: number,
    componentHasExtraCycleCache: Map<number, boolean>,
  ): boolean {
    const mult = this.edgeCount(rootA, rootB);
    if (mult >= 3) {
      return true;
    }
    if (mult < 2) {
      return false;
    }
    const cached = componentHasExtraCycleCache.get(rootA);
    if (cached !== undefined) {
      return cached;
    }
    // Deleting 1 edge of a 2-edge bundle keeps the component connected, so β1' = β1 - 1.
    const preserves = this.componentCycleRank(rootA) - 1 > 0;
    componentHasExtraCycleCache.set(rootA, preserves);
    componentHasExtraCycleCache.set(rootB, preserves);
    return preserves;
  }

  private addDirected(u: number, v: number, delta: number): void {
    let neighbors = this.adj.get(u);
    if (!neighbors) {
      if (delta <= 0) {
        return;
      }
      neighbors = new Map();
      this.adj.set(u, neighbors);
    }
    const next = (neighbors.get(v) ?? 0) + delta;
    if (next <= 0) {
      neighbors.delete(v);
      if (neighbors.size === 0) {
        this.adj.delete(u);
      }
    } else {
      neighbors.set(v, next);
    }
  }
}

function meshCentroid(mesh: HalfEdgeMesh): Vec2 {
  const vertices = mesh.getVertices();
  let x = 0;
  let y = 0;
  for (const v of vertices) {
    x += v.x;
    y += v.y;
  }
  return vertices.length === 0 ? { x: 0, y: 0 } : { x: x / vertices.length, y: y / vertices.length };
}

/** Number of face groups connected through shared edges. */
export function countFaceComponents(mesh: HalfEdgeMesh): number {
  const faces = mesh.getFaces();
  const index = new Map(faces.map((f, i) => [f.id, i]));
  const uf = new UnionFind(faces.length);
  for (const edge of mesh.getEdges()) {
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    if (he.face !== null && twin.face !== null) {
      uf.union(index.get(he.face)!, index.get(twin.face)!);
    }
  }
  for (const [a, b] of mesh.getLinks()) {
    uf.union(index.get(mesh.getInnerHalfEdge(a).face!)!, index.get(mesh.getInnerHalfEdge(b).face!)!);
  }
  let count = 0;
  for (let i = 0; i < faces.length; i++) {
    if (uf.find(i) === i) {
      count++;
    }
  }
  return count;
}

/** Topological minimum strand count across all face components (`sum(max(1, unlinkedCutsInComponent))`). */
export function countMinimumStrands(mesh: HalfEdgeMesh): number {
  const faces = mesh.getFaces();
  if (faces.length === 0) {
    return 0;
  }
  const index = new Map(faces.map((f, i) => [f.id, i]));
  const uf = new UnionFind(faces.length);
  for (const edge of mesh.getEdges()) {
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    if (he.face !== null && twin.face !== null) {
      uf.union(index.get(he.face)!, index.get(twin.face)!);
    }
  }
  for (const [a, b] of mesh.getLinks()) {
    uf.union(index.get(mesh.getInnerHalfEdge(a).face!)!, index.get(mesh.getInnerHalfEdge(b).face!)!);
  }
  const cutsByRoot = new Map<number, number>();
  for (let i = 0; i < faces.length; i++) {
    const root = uf.find(i);
    if (!cutsByRoot.has(root)) {
      cutsByRoot.set(root, 0);
    }
  }
  for (const edge of mesh.getEdges()) {
    if (!mesh.isEdgeCut(edge.id) || mesh.getLinkedEdge(edge.id) !== null) {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    const faceId = he.face ?? twin.face;
    if (faceId !== null) {
      const root = uf.find(index.get(faceId)!);
      cutsByRoot.set(root, (cutsByRoot.get(root) ?? 0) + 1);
    }
  }
  let minStrands = 0;
  for (const cuts of cutsByRoot.values()) {
    minStrands += Math.max(1, cuts);
  }
  return minStrands;
}

/**
 * Flip edges (mutating `mesh`) until each face component is one strand (or until no
 * candidate edges remain when `options.candidateEdgeIds` is provided).
 */
export function solveSingleStrand(
  mesh: HalfEdgeMesh,
  options?: SingleStrandOptions,
): SingleStrandResult {
  const topo = solveKnot(mesh);
  const faces = mesh.getFaces();
  const faceIndex = new Map(faces.map((f, i) => [f.id, i]));
  const strandsAtEdge = new Map<string, Set<number>>();
  const touch = (edgeId: string, strand: number): void => {
    let set = strandsAtEdge.get(edgeId);
    if (!set) {
      set = new Set();
      strandsAtEdge.set(edgeId, set);
    }
    set.add(strand);
  };
  topo.strands.forEach((strand, index) => {
    for (const step of strand.steps) {
      touch(mesh.requireHalfEdge(step.halfEdgeId).edge, index);
      touch(step.targetEdgeId, index);
    }
  });

  const candidateFilter = options?.candidateEdgeIds;
  const hasCandidateFilter = candidateFilter !== undefined;
  const centroid = meshCentroid(mesh);
  const candidates: Candidate[] = [];
  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    if (candidateFilter !== undefined && !candidateFilter.has(edge.id)) {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    const strands = [...(strandsAtEdge.get(edge.id) ?? [])];
    if (strands.length !== 2 || he.face === null || twin.face === null) {
      continue;
    }
    const [strandA, strandB] = strands as [number, number];
    const mid = mesh.getEdgeMidpoint(edge.id);
    candidates.push({
      edgeId: edge.id,
      from: edge.state,
      strandA,
      strandB,
      faceA: faceIndex.get(he.face)!,
      faceB: faceIndex.get(twin.face)!,
      centroidDist: Math.hypot(mid.x - centroid.x, mid.y - centroid.y),
      endpoints: [he.origin, twin.origin],
    });
  }

  const adjacentInteriorNonCross = (c: Candidate): number => {
    const seen = new Set<string>();
    for (const vid of c.endpoints) {
      for (const e of mesh.getVertexEdges(vid)) {
        if (e.id !== c.edgeId && !mesh.isBoundaryEdge(e.id) && e.state !== "cross") {
          seen.add(e.id);
        }
      }
    }
    return seen.size;
  };

  const evaluateCandidate = (
    c: Candidate,
    tait: DynamicTaitGraph,
    cycleCache: Map<number, boolean>,
  ): CandidateEval => {
    const nonCrossNeighbors = adjacentInteriorNonCross(c);
    if (c.from === "cross") {
      const ru = tait.find(c.faceA);
      const rv = tait.find(c.faceB);
      if (ru !== rv) {
        const mult = tait.edgeCount(ru, rv);
        if (mult === 1) {
          return { to: "straight", tier: 0, nonCrossNeighbors };
        }
        const preserves = tait.preservesNonTrivialCycleOnDelete(ru, rv, cycleCache);
        return { to: "wall", tier: preserves ? 0 : 1, nonCrossNeighbors };
      }
      return { to: "wall", tier: 1, nonCrossNeighbors };
    }
    if (c.from === "wall") {
      return { to: "cross", tier: hasCandidateFilter ? -1 : 2, nonCrossNeighbors };
    }
    return { to: "cross", tier: 3, nonCrossNeighbors };
  };

  const tait = new DynamicTaitGraph(mesh);
  const uf = new UnionFind(topo.strands.length);
  const openRoots = topo.strands.map((s) => !s.closed);
  const flips: EdgeFlip[] = [];
  const pending = new Set(candidates);
  for (;;) {
    let best: Candidate | null = null;
    let bestEval: CandidateEval | null = null;
    const cycleCache = new Map<number, boolean>();
    for (const c of pending) {
      const ra = uf.find(c.strandA);
      const rb = uf.find(c.strandB);
      // Merging two open strands only re-pairs their ends without reducing strand count.
      if (ra === rb || (openRoots[ra] && openRoots[rb])) {
        pending.delete(c);
        continue;
      }
      const ev = evaluateCandidate(c, tait, cycleCache);
      if (best === null || bestEval === null || isBetter(c, ev, best, bestEval)) {
        best = c;
        bestEval = ev;
      }
    }
    if (best === null || bestEval === null) {
      break;
    }
    pending.delete(best);
    const mergedOpen = openRoots[uf.find(best.strandA)]! || openRoots[uf.find(best.strandB)]!;
    uf.union(best.strandA, best.strandB);
    openRoots[uf.find(best.strandA)] = mergedOpen;
    mesh.setEdgeState(best.edgeId, bestEval.to);
    if (bestEval.to === "straight") {
      tait.contract(best.faceA, best.faceB);
    } else if (bestEval.to === "wall") {
      tait.deleteEdge(best.faceA, best.faceB);
    } else {
      tait.addEdge(best.faceA, best.faceB);
    }
    flips.push({ edgeId: best.edgeId, from: best.from, to: bestEval.to });
  }

  return {
    flips,
    beforeLoopCount: topo.strands.length,
    afterLoopCount: flips.length === 0 ? topo.strands.length : solveKnot(mesh).strands.length,
    componentCount: countFaceComponents(mesh),
  };
}

function isBetter(
  a: Candidate,
  aEval: CandidateEval,
  b: Candidate,
  bEval: CandidateEval,
): boolean {
  if (aEval.tier !== bEval.tier) {
    return aEval.tier < bEval.tier;
  }
  if (aEval.nonCrossNeighbors !== bEval.nonCrossNeighbors) {
    return aEval.nonCrossNeighbors < bEval.nonCrossNeighbors;
  }
  if (Math.abs(a.centroidDist - b.centroidDist) > DIST_EPS) {
    return a.centroidDist < b.centroidDist;
  }
  return a.edgeId < b.edgeId;
}
