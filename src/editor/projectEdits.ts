import { meshToProjectData } from "../core/index.ts";
import type { CornerStyle, EdgeState, HalfEdgeMesh, ProjectData } from "../core/index.ts";

type VertexPair = readonly [string, string];

function samePair(a: VertexPair, b: VertexPair): boolean {
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}

/** Set the state of the interior edge `pair`, dropping its corner override when it leaves `wall`. */
export function withProjectEdgeState(project: ProjectData, pair: VertexPair, state: EdgeState): ProjectData {
  let found = false;
  let changed = false;
  const edgeStates = project.edgeStates.map((entry) => {
    if (!samePair(entry.vertices, pair)) {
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
    state === "wall" ? project.cornerOverrides : project.cornerOverrides.filter((o) => !samePair(o.vertices, pair));
  return {
    ...project,
    edgeStates,
    cornerOverrides: cornerOverrides.length === project.cornerOverrides.length ? project.cornerOverrides : cornerOverrides,
  };
}

/** Set (or clear with `null`) the corner override of the wall edge `pair`. */
export function withProjectCornerOverride(
  project: ProjectData,
  pair: VertexPair,
  cornerStyle: CornerStyle | null,
): ProjectData {
  const index = project.cornerOverrides.findIndex((o) => samePair(o.vertices, pair));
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
