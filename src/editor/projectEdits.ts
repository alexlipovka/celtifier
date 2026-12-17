import {
  findTurnHalfEdge,
  isCrossingChirality,
  meshToProjectData,
  projectDataToMesh,
  reverseEdgeWidthScales,
  sameVertexPair,
} from "../core/index.ts";
import type {
  CornerStyle,
  CrossingChirality,
  EdgeState,
  HalfEdgeMesh,
  PassQuarter,
  ProjectData,
  ProjectTurnPosition,
  StrandPass,
  TurnPosition,
  VertexCornerStyle,
  VertexPair,
} from "../core/index.ts";

/**
 * Set the state of the interior edge `pair`. Leaving `wall` drops its corner override, its moved turns and the
 * vertex overrides of endpoints left without a `wall -> wall` corner.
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
    return { vertices: entry.vertices, state, ...(entry.seam ? { seam: true as const } : {}) };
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
    ...(state === "wall" ? project : withoutProjectTurnPositions(project, [pair])),
    edgeStates,
    cornerOverrides: cornerOverrides.length === project.cornerOverrides.length ? project.cornerOverrides : cornerOverrides,
  };
  const vertexOverrides = project.vertexCornerOverrides ?? [];
  if (state === "wall" || !vertexOverrides.some((o) => o.vertexId === pair[0] || o.vertexId === pair[1])) {
    return next;
  }
  return pruneProjectVertexCornerOverrides(next, projectDataToMesh({ ...next, vertexCornerOverrides: [] }));
}

/** Cut the boundary edges `a` and `b` and join their free strand ends. */
export function withProjectLink(project: ProjectData, a: VertexPair, b: VertexPair): ProjectData {
  const cut = withProjectEdgeCut(withProjectEdgeCut(project, a, true), b, true);
  return { ...cut, links: [...(cut.links ?? []), { edges: [a, b] }] };
}

/** Remove the link at edge `pair`, if any; both its edges stay cut. */
export function withoutProjectLink(project: ProjectData, pair: VertexPair): ProjectData {
  const links = (project.links ?? []).filter(({ edges }) => !edges.some((edge) => sameVertexPair(edge, pair)));
  if (links.length === (project.links?.length ?? 0)) {
    return project;
  }
  const { links: _removed, ...rest } = project;
  return links.length > 0 ? { ...rest, links } : rest;
}

/**
 * Set (or clear with `false`) the `cut` flag on boundary edge `pair`. Clearing it also removes a link there.
 * Cutting drops any wall corner override and moved turn on `pair` and prunes vertex corner overrides left invalid.
 */
export function withProjectEdgeCut(project: ProjectData, pair: VertexPair, cut: boolean): ProjectData {
  if (!cut) {
    const edgeStates = project.edgeStates.filter((entry) => !sameVertexPair(entry.vertices, pair));
    return edgeStates.length === project.edgeStates.length
      ? project
      : withoutProjectLink({ ...project, edgeStates }, pair);
  }
  let found = false;
  let changed = false;
  const edgeStates = project.edgeStates.map((entry) => {
    if (!sameVertexPair(entry.vertices, pair)) {
      return entry;
    }
    found = true;
    if (entry.cut === true && entry.state === "wall") {
      return entry;
    }
    changed = true;
    return { vertices: entry.vertices, state: "wall" as const, cut: true as const };
  });
  if (!found) {
    changed = true;
    edgeStates.push({ vertices: [pair[0], pair[1]], state: "wall", cut: true });
  }
  if (!changed) {
    return project;
  }
  const cornerOverrides = project.cornerOverrides.filter((o) => !sameVertexPair(o.vertices, pair));
  const next: ProjectData = {
    ...withoutProjectTurnPositions(project, [pair]),
    edgeStates,
    cornerOverrides: cornerOverrides.length === project.cornerOverrides.length ? project.cornerOverrides : cornerOverrides,
  };
  const vertexOverrides = project.vertexCornerOverrides ?? [];
  if (!vertexOverrides.some((o) => o.vertexId === pair[0] || o.vertexId === pair[1])) {
    return next;
  }
  return pruneProjectVertexCornerOverrides(next, projectDataToMesh({ ...next, vertexCornerOverrides: [] }));
}

/**
 * Set crossing chirality on the interior `"cross"` edge `pair`, omitting `"chirality"` when `"left"`.
 * Returns `project` unchanged if the edge already has `chirality`.
 */
export function withProjectEdgeChirality(
  project: ProjectData,
  pair: VertexPair,
  chirality: CrossingChirality,
): ProjectData {
  if (!isCrossingChirality(chirality)) {
    throw new Error(`Invalid crossing chirality "${String(chirality)}"; expected "left" or "right"`);
  }
  let found = false;
  let changed = false;
  const edgeStates = project.edgeStates.map((entry) => {
    if (!sameVertexPair(entry.vertices, pair)) {
      return entry;
    }
    found = true;
    if (entry.state !== "cross") {
      throw new Error(
        `Cannot set crossing chirality on non-"cross" edge [${pair[0]}, ${pair[1]}] (state is "${entry.state}")`,
      );
    }
    const current: CrossingChirality = entry.chirality ?? "left";
    if (current === chirality && (chirality === "right" || entry.chirality === undefined)) {
      return entry;
    }
    changed = true;
    const { chirality: _previous, ...rest } = entry;
    return chirality === "right" ? { ...rest, chirality } : rest;
  });
  if (!found) {
    if (chirality === "left") {
      return project;
    }
    changed = true;
    edgeStates.push({ vertices: [pair[0], pair[1]], state: "cross", chirality: "right" });
  }
  return changed ? { ...project, edgeStates } : project;
}

/** Mark the edges `pairs` as welded seams, keeping their states; throws on a boundary or missing edge. */
export function withProjectSeams(project: ProjectData, pairs: readonly VertexPair[]): ProjectData {
  const mesh = projectDataToMesh(project);
  let changed = false;
  for (const [a, b] of pairs) {
    const edge = mesh.findEdgeBetween(a, b);
    if (edge === null) {
      throw new Error(`Cannot mark a seam on non-existent edge [${a}, ${b}]`);
    }
    if (!edge.seam) {
      mesh.setEdgeSeam(edge.id, true);
      changed = true;
    }
  }
  return changed ? withMesh(project, mesh) : project;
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

/** Give one strand the width `scale` at `pass` of `mesh`, the mesh of `project`; 1 clears it. */
export function withProjectPassWidth(
  project: ProjectData,
  mesh: HalfEdgeMesh,
  pass: StrandPass,
  scale: number,
): ProjectData {
  return pass.reduce((current, quarter) => withQuarterWidth(current, mesh, quarter, scale), project);
}

function withQuarterWidth(
  project: ProjectData,
  mesh: HalfEdgeMesh,
  { edgeId, quarter }: PassQuarter,
  scale: number,
): ProjectData {
  const [a, b] = mesh.getEdgeEndpoints(edgeId);
  const overrides = project.widthOverrides ?? [];
  const index = overrides.findIndex((o) => sameVertexPair(o.vertices, [a.id, b.id]));
  const own = overrides[index];
  const current = own && (own.vertices[0] === a.id ? own.scales : reverseEdgeWidthScales(own.scales));
  const scales: [number, number, number, number] = current ? [...current] : [1, 1, 1, 1];
  if (scales[quarter] === scale) {
    return project;
  }
  scales[quarter] = scale;
  const entry = scales.every((s) => s === 1) ? [] : [{ vertices: [a.id, b.id] as const, scales }];
  const widthOverrides =
    index < 0 ? [...overrides, ...entry] : [...overrides.slice(0, index), ...entry, ...overrides.slice(index + 1)];
  return widthOverrides.length > 0 ? { ...project, widthOverrides } : withoutWidthOverrides(project);
}

export function withoutWidthOverrides(project: ProjectData): ProjectData {
  const { widthOverrides, ...rest } = project;
  return widthOverrides === undefined ? project : rest;
}

/** `project` without the moved turns on the edges `pairs` (all of them when omitted), on both sides. */
export function withoutProjectTurnPositions(project: ProjectData, pairs?: readonly VertexPair[]): ProjectData {
  const { turnPositions } = project;
  if (turnPositions === undefined) {
    return project;
  }
  const kept = pairs ? turnPositions.filter((t) => !pairs.some((pair) => sameVertexPair(t.vertices, pair))) : [];
  return kept.length === turnPositions.length ? project : withTurnPositionEntries(project, kept);
}

function withTurnPositionEntries(project: ProjectData, entries: readonly ProjectTurnPosition[]): ProjectData {
  const { turnPositions: _replaced, ...rest } = project;
  return entries.length > 0 ? { ...rest, turnPositions: entries } : rest;
}

/** `project` with the turn on the side of `halfEdgeId` moved to `position`, or back at rest when it is null. */
export function withProjectTurnPosition(
  project: ProjectData,
  mesh: HalfEdgeMesh,
  halfEdgeId: string,
  position: TurnPosition | null,
): ProjectData {
  const current = project.turnPositions ?? [];
  const others = current.filter((entry) => findTurnHalfEdge(mesh, entry)?.id !== halfEdgeId);
  if (position === null) {
    return others.length === current.length ? project : withTurnPositionEntries(project, others);
  }
  const from = mesh.requireHalfEdge(halfEdgeId).origin;
  const to = mesh.getHalfEdgeDest(halfEdgeId).id;
  const entry = { vertices: [from, to] as const, side: "left" as const, along: position.along, inward: position.inward };
  return { ...project, turnPositions: [...others, entry] };
}

/** `project` rebuilt from an edited `mesh`, keeping its ribbon, generator, appearance and the zones whose faces are left. */
export function withMesh(project: ProjectData, mesh: HalfEdgeMesh): ProjectData {
  const next = meshToProjectData(mesh, project.ribbon, project.generator, project);
  const zones = project.zones?.filter(
    ({ faces }) => Array.isArray(faces) && faces.every((id) => mesh.getFace(id) !== undefined),
  );
  return zones?.length ? { ...next, zones } : next;
}
