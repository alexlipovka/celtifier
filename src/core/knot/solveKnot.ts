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

function requireHalfEdge(mesh: HalfEdgeMesh, id: string): HalfEdge {
  const he = mesh.getHalfEdge(id);
  if (!he) {
    throw new Error(`Unknown half-edge "${id}"`);
  }
  return he;
}

/**
 * Trace closed Celtic knot strand loops and alternating crossing parity over `mesh`
 * using Mercat's medial-graph dart traversal.
 */
export function solveKnot(mesh: HalfEdgeMesh): KnotTopology {
  const halfEdges = mesh.getHalfEdges();
  const visited = new Set<string>();
  const strands: Strand[] = [];
  const crossRecords = new Map<string, CrossRecord>();

  for (const startHe of halfEdges) {
    if (startHe.face === null) {
      continue;
    }

    for (const startDir of [1, -1] as const) {
      if (visited.has(dartKey(startHe.id, startDir))) {
        continue;
      }

      const strandId = `strand-${strands.length}`;
      const steps: StrandStep[] = [];
      let curHe: HalfEdge = startHe;
      let curDir: DartDir = startDir;

      while (!visited.has(dartKey(curHe.id, curDir))) {
        if (curHe.face === null) {
          throw new Error(`Medial dart entered boundary half-edge "${curHe.id}"`);
        }

        const targetHe = requireHalfEdge(mesh, curDir === 1 ? curHe.next : curHe.prev);
        visited.add(dartKey(curHe.id, curDir));
        visited.add(dartKey(targetHe.id, flipDir(curDir)));

        const transition = mesh.getEffectiveEdgeState(targetHe.edge);
        let parity: CrossingParity | null = null;
        let nextHe: HalfEdge = targetHe;
        let nextDir: DartDir = curDir;

        if (transition === "cross") {
          parity = curDir === 1 ? "over" : "under";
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
          nextHe = requireHalfEdge(mesh, targetHe.twin);
          nextDir = flipDir(curDir);
        } else if (transition === "straight") {
          nextHe = requireHalfEdge(mesh, targetHe.twin);
          nextDir = curDir;
        }

        steps.push({
          halfEdgeId: curHe.id,
          faceId: curHe.face,
          dir: curDir,
          targetHalfEdgeId: targetHe.id,
          targetEdgeId: targetHe.edge,
          transition,
          parity,
        });

        curHe = nextHe;
        curDir = nextDir;
      }

      strands.push({ id: strandId, steps });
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

  return {
    strands,
    crossings,
    loopCount: strands.length,
  };
}
