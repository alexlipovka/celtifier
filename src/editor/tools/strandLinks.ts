import { findLinkOverlaps, projectDataToMesh, sameVertexPair } from "../../core/index.ts";
import type { HalfEdgeMesh, LinkOverlap, VertexPair } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { withProjectLink, withoutProjectLink } from "../projectEdits.ts";
import { findSymmetricEdgePairs, findSymmetricEdges } from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";

const OVERLAP_MESSAGES: Record<LinkOverlap["kind"], string> = {
  mesh: "This link would run over a face",
  link: "This link's ribbons would run over each other or another link",
};

function edgePair(mesh: HalfEdgeMesh, edgeId: string): VertexPair {
  const [a, b] = mesh.getEdgeEndpoints(edgeId);
  return [a.id, b.id];
}

/**
 * A click on boundary edge `edgeId` in Link mode: unlink it if linked, else make it the first pick,
 * or link it with the first pick. Symmetric copies follow; a link that would overlap something is refused.
 */
export function pickLinkEdge(ctx: EditorContext, edgeId: string, symmetry: SymmetryConfig, tolerance: number): void {
  const doc = ctx.doc.getState();
  const transient = ctx.transient.getState();
  const ui = ctx.ui.getState();
  const { mesh } = doc.getDerived();
  ui.clearWarning();

  if (mesh.getLinkedEdge(edgeId) !== null) {
    const edgeIds = findSymmetricEdges(mesh, edgeId, symmetry, tolerance);
    doc.setProject(edgeIds.reduce((project, id) => withoutProjectLink(project, edgePair(mesh, id)), doc.project));
    transient.setLinkStart(null);
    return;
  }

  const pair = edgePair(mesh, edgeId);
  const start = transient.linkStart;
  const startEdge = start && mesh.findEdgeBetween(...start);
  if (!startEdge || !mesh.isBoundaryEdge(startEdge.id) || mesh.getLinkedEdge(startEdge.id) !== null) {
    transient.setLinkStart(pair);
    return;
  }
  if (sameVertexPair(start, pair)) {
    transient.setLinkStart(null);
    return;
  }

  const taken = new Set<string>();
  let next = doc.project;
  for (const [a, b] of findSymmetricEdgePairs(mesh, [startEdge.id, edgeId], symmetry, tolerance)) {
    const isFree = (id: string): boolean =>
      mesh.isBoundaryEdge(id) && mesh.getLinkedEdge(id) === null && !taken.has(id);
    if (a !== b && isFree(a) && isFree(b)) {
      taken.add(a).add(b);
      next = withProjectLink(next, edgePair(mesh, a), edgePair(mesh, b));
    }
  }

  const nextMesh = projectDataToMesh(next);
  const newEdges = new Set([...taken].map((id) => nextMesh.findEdgeBetween(...edgePair(mesh, id))!.id));
  const overlap = findLinkOverlaps(nextMesh, next.ribbon).find(({ edgeIds }) => newEdges.has(edgeIds[0]));
  if (overlap) {
    ui.setWarningMessage(OVERLAP_MESSAGES[overlap.kind]);
    return;
  }
  doc.setProject(next);
  transient.setLinkStart(null);
}
