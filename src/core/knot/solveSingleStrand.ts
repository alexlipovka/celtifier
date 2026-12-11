import type { Vec2 } from "../math/index.ts";
import type { EdgeState, HalfEdgeMesh } from "../mesh/index.ts";
import { solveKnot } from "./solveKnot.ts";

export interface EdgeFlip {
  readonly edgeId: string;
  readonly from: EdgeState;
  readonly to: EdgeState;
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
  readonly to: EdgeState;
  readonly tier: number;
  readonly strandA: number;
  readonly strandB: number;
  readonly centroidDist: number;
  readonly endpoints: readonly [string, string];
}

const FLIP_PLAN: Record<EdgeState, { readonly tier: number; readonly to: EdgeState }> = {
  cross: { tier: 0, to: "wall" },
  wall: { tier: 1, to: "cross" },
  straight: { tier: 2, to: "cross" },
};

const DIST_EPS = 1e-9;

class UnionFind {
  private readonly parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]!]!;
      i = this.parent[i]!;
    }
    return i;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) {
      return false;
    }
    this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
    return true;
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
  let count = 0;
  for (let i = 0; i < faces.length; i++) {
    if (uf.find(i) === i) {
      count++;
    }
  }
  return count;
}

/**
 * Flip edges (mutating `mesh`) until each face component is one strand. Any re-pairing at an edge
 * where two distinct strands meet merges them, so this is Kruskal over the loop-adjacency graph.
 */
export function solveSingleStrand(mesh: HalfEdgeMesh): SingleStrandResult {
  const topo = solveKnot(mesh);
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

  const centroid = meshCentroid(mesh);
  const candidates: Candidate[] = [];
  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const strands = [...(strandsAtEdge.get(edge.id) ?? [])];
    if (strands.length !== 2) {
      continue;
    }
    const [strandA, strandB] = strands as [number, number];
    const plan = FLIP_PLAN[edge.state];
    const mid = mesh.getEdgeMidpoint(edge.id);
    candidates.push({
      edgeId: edge.id,
      from: edge.state,
      to: plan.to,
      tier: plan.tier,
      strandA,
      strandB,
      centroidDist: Math.hypot(mid.x - centroid.x, mid.y - centroid.y),
      endpoints: [he.origin, mesh.requireHalfEdge(he.twin).origin],
    });
  }

  const adjacentInteriorWalls = (c: Candidate): number => {
    const seen = new Set<string>();
    for (const vid of c.endpoints) {
      for (const e of mesh.getVertexEdges(vid)) {
        if (e.id !== c.edgeId && !mesh.isBoundaryEdge(e.id) && e.state === "wall") {
          seen.add(e.id);
        }
      }
    }
    return seen.size;
  };

  const uf = new UnionFind(topo.strands.length);
  const flips: EdgeFlip[] = [];
  const pending = new Set(candidates);
  for (;;) {
    let best: Candidate | null = null;
    let bestWalls = 0;
    for (const c of pending) {
      if (uf.find(c.strandA) === uf.find(c.strandB)) {
        pending.delete(c);
        continue;
      }
      const walls = adjacentInteriorWalls(c);
      if (best === null || isBetter(c, walls, best, bestWalls)) {
        best = c;
        bestWalls = walls;
      }
    }
    if (best === null) {
      break;
    }
    pending.delete(best);
    uf.union(best.strandA, best.strandB);
    mesh.setEdgeState(best.edgeId, best.to);
    flips.push({ edgeId: best.edgeId, from: best.from, to: best.to });
  }

  return {
    flips,
    beforeLoopCount: topo.loopCount,
    afterLoopCount: flips.length === 0 ? topo.loopCount : solveKnot(mesh).loopCount,
    componentCount: countFaceComponents(mesh),
  };
}

function isBetter(a: Candidate, aWalls: number, b: Candidate, bWalls: number): boolean {
  if (a.tier !== b.tier) {
    return a.tier < b.tier;
  }
  if (aWalls !== bWalls) {
    return aWalls < bWalls;
  }
  if (Math.abs(a.centroidDist - b.centroidDist) > DIST_EPS) {
    return a.centroidDist < b.centroidDist;
  }
  return a.edgeId < b.edgeId;
}
