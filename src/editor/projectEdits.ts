import { meshToProjectData, projectDataToMesh, sameVertexPair } from "../core/index.ts";
import type {
  CornerStyle,
  EdgeState,
  HalfEdgeMesh,
  ProjectData,
  VertexCornerStyle,
  VertexPair,
} from "../core/index.ts";

/**
 * Set the state of the interior edge `pair`. Leaving `wall` drops its corner override and the vertex
 * overrides of endpoints left without a `wall -> wall` corner.
 */
export function withProjectEdgeState(project: ProjectData, pair: VertexPair, state: EdgeState): ProjectData {
  let found = false;
  let changed = false;
  const edgeStates = project.edgeStates.map((entry) => {
    if (!sameVertexPair(entry.vertices, pair)) {
      return entry;
    }
    found = true;
    if (entry.state === state) {
      return entry;
    }
    changed = true;
    return { vertices: entry.vertices, state };
  });
  if (!found) {
    changed = true;
    edgeStates.push({ vertices: [pair[0], pair[1]], state });
  }
  if (!changed) {
    return project;
  }

  const cornerOverrides =
    state === "wall" ? project.cornerOverrides : project.cornerOverrides.filter((o) => !sameVertexPair(o.vertices, pair));
  const next: ProjectData = {
    ...project,
    edgeStates,
    cornerOverrides: cornerOverrides.length === project.cornerOverrides.length ? project.cornerOverrides : cornerOverrides,
  };
  const vertexOverrides = project.vertexCornerOverrides ?? [];
  if (state === "wall" || !vertexOverrides.some((o) => o.vertexId === pair[0] || o.vertexId === pair[1])) {
    return next;
  }
  return pruneProjectVertexCornerOverrides(next, projectDataToMesh({ ...next, vertexCornerOverrides: [] }));
}

/** Set (or clear with `null`) the corner override of the vertex `vertexId`. */
export function withProjectVertexCornerOverride(
  project: ProjectData,
  vertexId: string,
  cornerStyle: VertexCornerStyle | null,
): ProjectData {
  const overrides = project.vertexCornerOverrides ?? [];
  const index = overrides.findIndex((o) => o.vertexId === vertexId);
  if (cornerStyle === null) {
    return index < 0 ? project : { ...project, vertexCornerOverrides: overrides.filter((_, i) => i !== index) };
  }
  if (index < 0) {
    return { ...project, vertexCornerOverrides: [...overrides, { vertexId, cornerStyle }] };
  }
  if (overrides[index]!.cornerStyle === cornerStyle) {
    return project;
  }
  const vertexCornerOverrides = overrides.slice();
  vertexCornerOverrides[index] = { vertexId, cornerStyle };
  return { ...project, vertexCornerOverrides };
}

/** Drop vertex overrides on vertices `mesh` lacks or that have no `wall -> wall` corner in it. */
export function pruneProjectVertexCornerOverrides(project: ProjectData, mesh: HalfEdgeMesh): ProjectData {
  const overrides = project.vertexCornerOverrides ?? [];
  const kept = overrides.filter((o) => mesh.getVertex(o.vertexId) !== undefined && mesh.hasWallCornerAtVertex(o.vertexId));
  return kept.length === overrides.length ? project : { ...project, vertexCornerOverrides: kept };
}

/** Set (or clear with `null`) the corner override of the wall edge `pair`. */
export function withProjectCornerOverride(
  project: ProjectData,
  pair: VertexPair,
  cornerStyle: CornerStyle | null,
): ProjectData {
  const index = project.cornerOverrides.findIndex((o) => sameVertexPair(o.vertices, pair));
  if (cornerStyle === null) {
    return index < 0 ? project : { ...project, cornerOverrides: project.cornerOverrides.filter((_, i) => i !== index) };
  }
  if (index < 0) {
    return { ...project, cornerOverrides: [...project.cornerOverrides, { vertices: [pair[0], pair[1]], cornerStyle }] };
  }
  const existing = project.cornerOverrides[index]!;
  if (existing.cornerStyle === cornerStyle) {
    return project;
  }
  const cornerOverrides = project.cornerOverrides.slice();
  cornerOverrides[index] = { vertices: existing.vertices, cornerStyle };
  return { ...project, cornerOverrides };
}

/** `project` rebuilt from an edited `mesh`, keeping its ribbon, generator and appearance. */
export function withMesh(project: ProjectData, mesh: HalfEdgeMesh): ProjectData {
  return meshToProjectData(mesh, project.ribbon, project.generator, project);
}
