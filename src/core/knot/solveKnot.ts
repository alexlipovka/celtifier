import type { HalfEdge, HalfEdgeMesh } from "../mesh/index.ts";
import type {
  Crossing,
  CrossingParity,
  KnotTopology,
  Strand,
  StrandStep,
} from "./types.ts";

type DartDir = 1 | -1;

interface CrossHit {
  readonly strandId: string;
  readonly stepIndex: number;
}

interface CrossRecord {
  over?: CrossHit;
  under?: CrossHit;
}

function dartKey(halfEdgeId: string, dir: DartDir): string {
  return `${halfEdgeId}:${dir}`;
}

function flipDir(dir: DartDir): DartDir {
  return dir === 1 ? -1 : 1;
}

/**
 * Trace Celtic knot strands (open strands severed at unlinked boundary cuts, plus closed loops)
 * and alternating crossing parity over `mesh` using Mercat's medial-graph dart traversal.
 */
export function solveKnot(mesh: HalfEdgeMesh): KnotTopology {
  const halfEdges = mesh.getHalfEdges();
  const visited = new Set<string>();
  const strands: Strand[] = [];
  const crossRecords = new Map<string, CrossRecord>();

  const traceFrom = (startHe: HalfEdge, startDir: DartDir, closed: boolean, startCutEdgeId?: string): Strand => {
    const strandId = `strand-${strands.length}`;
    const steps: StrandStep[] = [];
    let curHe: HalfEdge = startHe;
    let curDir: DartDir = startDir;
    let endCutEdgeId: string | undefined;

    while (!visited.has(dartKey(curHe.id, curDir))) {
      if (curHe.face === null) {
        throw new Error(`Medial dart entered boundary half-edge "${curHe.id}"`);
      }

      const targetHe = mesh.requireHalfEdge(curDir === 1 ? curHe.next : curHe.prev);
      visited.add(dartKey(curHe.id, curDir));
      visited.add(dartKey(targetHe.id, flipDir(curDir)));

      const linkedEdgeId = mesh.getLinkedEdge(targetHe.edge);
      const linkedHe = linkedEdgeId === null ? null : mesh.getInnerHalfEdge(linkedEdgeId);
      const transition = linkedHe ? "straight" : mesh.getEffectiveEdgeState(targetHe.edge);
      let parity: CrossingParity | null = null;
      let nextHe: HalfEdge = targetHe;
      let nextDir: DartDir = curDir;

      if (transition === "cross") {
        const chirality = mesh.getEdgeChirality(targetHe.edge);
        const isOver = chirality === "right" ? curDir !== 1 : curDir === 1;
        parity = isOver ? "over" : "under";
        let rec = crossRecords.get(targetHe.edge);
        if (!rec) {
          rec = {};
          crossRecords.set(targetHe.edge, rec);
        }
        const hit: CrossHit = { strandId, stepIndex: steps.length };
        if (parity === "over") {
          rec.over = hit;
        } else {
          rec.under = hit;
        }
        nextHe = mesh.requireHalfEdge(targetHe.twin);
        nextDir = flipDir(curDir);
      } else if (transition === "straight") {
        nextHe = linkedHe ?? mesh.requireHalfEdge(targetHe.twin);
        nextDir = curDir;
      }

      steps.push({
        halfEdgeId: curHe.id,
        faceId: curHe.face,
        dir: curDir,
        targetHalfEdgeId: targetHe.id,
        targetEdgeId: targetHe.edge,
        ...(linkedHe ? { linkedHalfEdgeId: linkedHe.id } : {}),
        transition,
        parity,
      });

      if (!closed && transition === "wall" && mesh.isEdgeCut(targetHe.edge)) {
        endCutEdgeId = targetHe.edge;
        break;
      }

      curHe = nextHe;
      curDir = nextDir;
    }

    if (!closed && endCutEdgeId === undefined) {
      throw new Error(`Open strand starting at cut edge "${startCutEdgeId}" failed to reach a cut end`);
    }

    return closed
      ? { id: strandId, steps, closed: true }
      : { id: strandId, steps, closed: false, startCutEdgeId, endCutEdgeId };
  };

  // Pass 1: trace every open strand starting at a boundary cut edge.
  for (const edge of mesh.getEdges()) {
    if (!mesh.isEdgeCut(edge.id) || mesh.getLinkedEdge(edge.id) !== null) {
      continue;
    }
    const he = mesh.requireHalfEdge(edge.halfEdge);
    const twin = mesh.requireHalfEdge(he.twin);
    const interiorHe = he.face !== null ? he : twin;
    if (interiorHe.face === null) {
      continue;
    }
    for (const startDir of [1, -1] as const) {
      if (visited.has(dartKey(interiorHe.id, startDir))) {
        continue;
      }
      strands.push(traceFrom(interiorHe, startDir, false, edge.id));
    }
  }

  // Pass 2: trace remaining unvisited darts as closed loops.
  for (const startHe of halfEdges) {
    if (startHe.face === null) {
      continue;
    }

    for (const startDir of [1, -1] as const) {
      if (visited.has(dartKey(startHe.id, startDir))) {
        continue;
      }
      strands.push(traceFrom(startHe, startDir, true));
    }
  }

  const crossings: Crossing[] = [];
  for (const edge of mesh.getEdges()) {
    if (mesh.getEffectiveEdgeState(edge.id) !== "cross") {
      continue;
    }
    const rec = crossRecords.get(edge.id);
    if (!rec?.over || !rec?.under) {
      throw new Error(`Incomplete crossing parity record for edge "${edge.id}"`);
    }
    crossings.push({
      edgeId: edge.id,
      midpoint: mesh.getEdgeMidpoint(edge.id),
      overStrandId: rec.over.strandId,
      overStepIndex: rec.over.stepIndex,
      underStrandId: rec.under.strandId,
      underStepIndex: rec.under.stepIndex,
    });
  }

  const openStrandCount = strands.reduce((acc, s) => acc + (s.closed ? 0 : 1), 0);
  return {
    strands,
    crossings,
    loopCount: strands.length - openStrandCount,
    openStrandCount,
  };
}
