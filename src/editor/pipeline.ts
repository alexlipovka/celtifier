import {
  DEFAULT_RIBBON_PARAMS,
  analyzeKnotInvariants,
  buildKnotGeometry,
  cubicBezierBounds,
  dist,
  evalCubicBezier,
  findLinkOverlaps,
  findTurnHalfEdge,
  generateMatrixMesh,
  getPassWidthScale,
  getStrandPasses,
  getTurns,
  isSameTurnPosition,
  meshToProjectData,
  pointToSegmentDistance,
  projectDataToMesh,
  refreshTaitGraphPositions,
  reverseEdgeWidthScales,
  solveKnot,
  validateEdgeChirality,
} from "../core/index.ts";
import type {
  BoundingBox,
  CornerStyle,
  CrossingChirality,
  EdgeState,
  EdgeWidthScales,
  HalfEdgeMesh,
  KnotGeometry,
  KnotInvariants,
  KnotTopology,
  LinkOverlap,
  ProjectData,
  ProjectEdgeState,
  ProjectLink,
  ProjectTurnPosition,
  ProjectVertex,
  RibbonParams,
  ProjectVertexCornerOverride,
  StrandCurve,
  StrandPass,
  Turn,
  TurnPosition,
  Vec2,
  VertexCornerStyle,
  VertexPair,
} from "../core/index.ts";
import { normalizeZero } from "./transientStore.ts";

const CURVE_SUBDIVISIONS = 12;
const VALID_EDGE_STATES: ReadonlySet<EdgeState> = new Set(["cross", "wall", "straight"]);

export interface StrandPolyline {
  readonly strandId: string;
  readonly points: readonly Vec2[];
  readonly bounds: BoundingBox;
}

export interface DerivedKnotState {
  readonly project: ProjectData;
  readonly mesh: HalfEdgeMesh;
  readonly topology: KnotTopology;
  readonly invariants: KnotInvariants;
  readonly geometry: KnotGeometry;
  readonly strandPolylines: readonly StrandPolyline[];
  readonly bounds: BoundingBox | null;
  /** Links that run over something without a crossing there, which `invariants` cannot know about. */
  readonly linkOverlaps: readonly LinkOverlap[];
  readonly meshVersion: number;
  readonly topologyVersion: number;
  readonly geometryVersion: number;
}

/** Create the initial centered 3x4 Matrix project (1 continuous strand). */
export function createInitialProject(): ProjectData {
  const mesh = generateMatrixMesh({
    rows: 3,
    cols: 4,
    width: 400,
    height: 300,
    margin: 0,
    origin: { x: -200, y: -150 },
  });
  return meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS, {
    kind: "matrix",
    options: { rows: 3, cols: 4, width: 400, height: 300 },
  });
}

function mergeBounds(a: BoundingBox | null, b: BoundingBox): BoundingBox {
  if (!a) {
    return b;
  }
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function flattenStrandCurve(strand: StrandCurve): StrandPolyline {
  const points: Vec2[] = [];
  let bounds: BoundingBox | null = null;

  for (let i = 0; i < strand.segments.length; i++) {
    const seg = strand.segments[i]!;
    bounds = mergeBounds(bounds, cubicBezierBounds(seg));
    if (i === 0) {
      points.push(evalCubicBezier(seg, 0));
    }
    for (let step = 1; step <= CURVE_SUBDIVISIONS; step++) {
      points.push(evalCubicBezier(seg, step / CURVE_SUBDIVISIONS));
    }
  }

  return {
    strandId: strand.strandId,
    points,
    bounds: bounds ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

function buildPolylinesAndBounds(geometry: KnotGeometry): {
  strandPolylines: readonly StrandPolyline[];
  bounds: BoundingBox | null;
} {
  const strandPolylines: StrandPolyline[] = [];
  let overallBounds: BoundingBox | null = null;

  for (const strand of geometry.strands) {
    const poly = flattenStrandCurve(strand);
    strandPolylines.push(poly);
    if (strand.segments.length > 0) {
      overallBounds = mergeBounds(overallBounds, poly.bounds);
    }
  }

  return { strandPolylines, bounds: overallBounds };
}

function hasSameStructure(a: ProjectData, b: ProjectData): boolean {
  if (a.vertices !== b.vertices) {
    if (a.vertices.length !== b.vertices.length) {
      return false;
    }
    for (let i = 0; i < a.vertices.length; i++) {
      if (a.vertices[i]!.id !== b.vertices[i]!.id) {
        return false;
      }
    }
  }

  if (a.faces !== b.faces) {
    if (a.faces.length !== b.faces.length) {
      return false;
    }
    for (let i = 0; i < a.faces.length; i++) {
      const fa = a.faces[i]!;
      const fb = b.faces[i]!;
      if (fa.id !== fb.id || fa.vertexIds.length !== fb.vertexIds.length) {
        return false;
      }
      for (let j = 0; j < fa.vertexIds.length; j++) {
        if (fa.vertexIds[j] !== fb.vertexIds[j]) {
          return false;
        }
      }
    }
  }

  return true;
}

function hasSameRibbon(a: RibbonParams, b: RibbonParams): boolean {
  if (a === b) {
    return true;
  }
  return (
    a.ribbonWidth === b.ribbonWidth &&
    a.crossingGap === b.crossingGap &&
    a.weaveAngleDeg === b.weaveAngleDeg &&
    a.tension === b.tension &&
    a.cornerStyle === b.cornerStyle &&
    a.vertexCornerStyle === b.vertexCornerStyle &&
    a.earReach === b.earReach &&
    a.smoothing === b.smoothing &&
    a.strandStyle === b.strandStyle &&
    a.crossingAngleMode === b.crossingAngleMode
  );
}

/** A per-edge attribute the pipeline syncs from ProjectData onto the cached mesh. */
interface EdgeAttribute<T> {
  readonly collection: "edgeStates" | "cornerOverrides" | "widthOverrides";
  readonly appliesTo: (mesh: HalfEdgeMesh, edgeId: string) => boolean;
  /** The value the mesh should hold for `edgeId` given the project's entries. */
  readonly resolve: (desired: ReadonlyMap<string, T>, edgeId: string) => T | undefined;
  readonly read: (mesh: HalfEdgeMesh, edgeId: string) => T | undefined;
  readonly write: (mesh: HalfEdgeMesh, edgeId: string, value: T | undefined) => void;
  /** `===` when omitted. */
  readonly isSame?: (a: T | undefined, b: T | undefined) => boolean;
}

const EDGE_STATE_ATTRIBUTE: EdgeAttribute<EdgeState> = {
  collection: "edgeStates",
  appliesTo: (mesh, edgeId) => !mesh.isBoundaryEdge(edgeId),
  resolve: (desired, edgeId) => desired.get(edgeId) ?? "cross",
  read: (mesh, edgeId) => mesh.getEdge(edgeId)!.state,
  write: (mesh, edgeId, state) => mesh.setEdgeState(edgeId, state ?? "cross"),
};

const CHIRALITY_ATTRIBUTE: EdgeAttribute<CrossingChirality> = {
  collection: "edgeStates",
  appliesTo: (mesh, edgeId) => !mesh.isBoundaryEdge(edgeId) && mesh.getEdge(edgeId)!.state === "cross",
  resolve: (desired, edgeId) => desired.get(edgeId) ?? "left",
  read: (mesh, edgeId) => mesh.getEdgeChirality(edgeId),
  write: (mesh, edgeId, chirality) => mesh.setEdgeChirality(edgeId, chirality ?? "left"),
};

const SEAM_ATTRIBUTE: EdgeAttribute<true> = {
  collection: "edgeStates",
  appliesTo: (mesh, edgeId) => !mesh.isBoundaryEdge(edgeId),
  resolve: (desired, edgeId) => desired.get(edgeId),
  read: (mesh, edgeId) => mesh.getEdge(edgeId)!.seam,
  write: (mesh, edgeId, seam) => mesh.setEdgeSeam(edgeId, seam === true),
};

const CUT_ATTRIBUTE: EdgeAttribute<true> = {
  collection: "edgeStates",
  appliesTo: (mesh, edgeId) => mesh.isBoundaryEdge(edgeId),
  resolve: (desired, edgeId) => desired.get(edgeId),
  read: (mesh, edgeId) => (mesh.isEdgeCut(edgeId) ? true : undefined),
  write: (mesh, edgeId, cut) => mesh.setEdgeCut(edgeId, cut === true),
};

const CORNER_ATTRIBUTE: EdgeAttribute<CornerStyle> = {
  collection: "cornerOverrides",
  appliesTo: () => true,
  resolve: (desired, edgeId) => desired.get(edgeId),
  read: (mesh, edgeId) => mesh.getEdgeCornerStyle(edgeId),
  write: (mesh, edgeId, style) => {
    if (style === undefined) {
      mesh.clearEdgeCornerStyle(edgeId);
    } else {
      mesh.setEdgeCornerStyle(edgeId, style);
    }
  },
};

const WIDTH_ATTRIBUTE: EdgeAttribute<EdgeWidthScales> = {
  collection: "widthOverrides",
  appliesTo: () => true,
  resolve: (desired, edgeId) => desired.get(edgeId),
  read: (mesh, edgeId) => mesh.getEdgeWidthScales(edgeId),
  write: (mesh, edgeId, scales) => mesh.setEdgeWidthScales(edgeId, scales),
  isSame: (a, b) => a === b || (a !== undefined && b !== undefined && a.every((scale, i) => scale === b[i])),
};

/** Map each entry's vertex pair to its mesh edge id; `check` adds collection-specific validation. */
function resolveDesired<T, E extends { readonly vertices: VertexPair }>(
  mesh: HalfEdgeMesh,
  attribute: EdgeAttribute<T>,
  entries: readonly E[],
  value: (entry: E, edgeId: string) => T,
  check: (entry: E, index: number, edgeId: string) => void = () => {},
): Map<string, T> {
  const { collection } = attribute;
  const desired = new Map<string, T>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const [vA, vB] = entry.vertices;
    if (vA === vB) {
      throw new Error(`${collection}[${i}].vertices must reference two distinct vertices`);
    }
    const edge = mesh.findEdgeBetween(vA, vB);
    if (!edge) {
      throw new Error(`${collection} entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    check(entry, i, edge.id);
    if (desired.has(edge.id)) {
      throw new Error(`Duplicate ${collection} entry for vertex pair [${vA}, ${vB}]`);
    }
    desired.set(edge.id, value(entry, edge.id));
  }
  return desired;
}

function resolveDesiredEdgeStates(
  mesh: HalfEdgeMesh,
  edgeStates: readonly ProjectEdgeState[],
): {
  readonly states: Map<string, EdgeState>;
  readonly chiralities: Map<string, CrossingChirality>;
  readonly seams: Map<string, true>;
  readonly cuts: Map<string, true>;
} {
  const chiralities = new Map<string, CrossingChirality>();
  const seams = new Map<string, true>();
  const cuts = new Map<string, true>();
  const states = resolveDesired(mesh, EDGE_STATE_ATTRIBUTE, edgeStates, (e) => e.state, (entry, i, edgeId) => {
    if (!VALID_EDGE_STATES.has(entry.state)) {
      throw new Error(`Invalid edge state "${String(entry.state)}" at edgeStates[${i}]`);
    }
    const chirality = validateEdgeChirality(entry.state, entry.chirality, `edgeStates[${i}]`);
    const isBoundary = mesh.isBoundaryEdge(edgeId);
    if (isBoundary) {
      if (!entry.cut || entry.state !== "wall" || entry.seam || chirality !== undefined) {
        const [vA, vB] = entry.vertices;
        throw new Error(`edgeStates entry cannot target boundary edge [${vA}, ${vB}]`);
      }
      cuts.set(edgeId, true);
      return;
    }
    if (entry.cut) {
      const [vA, vB] = entry.vertices;
      throw new Error(`edgeStates entry [${vA}, ${vB}] has cut=true on an interior edge`);
    }
    if (entry.state === "cross") {
      chiralities.set(edgeId, chirality ?? "left");
    }
    if (entry.seam) {
      seams.set(edgeId, true);
    }
  });
  return { states, chiralities, seams, cuts };
}

function needsUpdate<T>(mesh: HalfEdgeMesh, attribute: EdgeAttribute<T>, desired: ReadonlyMap<string, T>): boolean {
  const isSame = attribute.isSame ?? Object.is;
  return mesh
    .getEdges()
    .some((e) => attribute.appliesTo(mesh, e.id) && !isSame(attribute.read(mesh, e.id), attribute.resolve(desired, e.id)));
}

type EdgeSnapshot<T> = Array<{ readonly id: string; readonly value: T | undefined }>;

function snapshot<T>(mesh: HalfEdgeMesh, attribute: EdgeAttribute<T>): EdgeSnapshot<T> {
  return mesh
    .getEdges()
    .filter((e) => attribute.appliesTo(mesh, e.id))
    .map((e) => ({ id: e.id, value: attribute.read(mesh, e.id) }));
}

function applyDesired<T>(mesh: HalfEdgeMesh, attribute: EdgeAttribute<T>, desired: ReadonlyMap<string, T>): void {
  for (const edge of mesh.getEdges()) {
    if (attribute.appliesTo(mesh, edge.id)) {
      attribute.write(mesh, edge.id, attribute.resolve(desired, edge.id));
    }
  }
}

function restore<T>(mesh: HalfEdgeMesh, attribute: EdgeAttribute<T>, saved: EdgeSnapshot<T>): void {
  for (const { id, value } of saved) {
    attribute.write(mesh, id, value);
  }
}

function resolveDesiredVertexCorners(
  mesh: HalfEdgeMesh,
  overrides: readonly ProjectVertexCornerOverride[],
): Map<string, VertexCornerStyle> {
  const desired = new Map<string, VertexCornerStyle>();
  for (const { vertexId, cornerStyle } of overrides) {
    if (mesh.getVertex(vertexId) === undefined) {
      throw new Error(`vertexCornerOverrides entry references non-existent vertex "${vertexId}"`);
    }
    if (desired.has(vertexId)) {
      throw new Error(`Duplicate vertexCornerOverrides entry for vertex "${vertexId}"`);
    }
    desired.set(vertexId, cornerStyle);
  }
  return desired;
}

type VertexCornerSnapshot = Array<{ readonly id: string; readonly value: VertexCornerStyle | undefined }>;

function vertexCornersNeedUpdate(mesh: HalfEdgeMesh, desired: ReadonlyMap<string, VertexCornerStyle>): boolean {
  return mesh.getVertices().some((v) => v.cornerStyle !== desired.get(v.id));
}

function snapshotVertexCorners(mesh: HalfEdgeMesh): VertexCornerSnapshot {
  return mesh.getVertices().map((v) => ({ id: v.id, value: v.cornerStyle }));
}

function writeVertexCorners(mesh: HalfEdgeMesh, entries: Iterable<readonly [string, VertexCornerStyle | undefined]>): void {
  for (const [id, style] of entries) {
    if (style === undefined) {
      mesh.clearVertexCornerStyle(id);
    } else {
      mesh.setVertexCornerStyle(id, style);
    }
  }
}

function applyDesiredVertexCorners(mesh: HalfEdgeMesh, desired: ReadonlyMap<string, VertexCornerStyle>): void {
  writeVertexCorners(
    mesh,
    mesh.getVertices().map((v) => [v.id, desired.get(v.id)] as const),
  );
}

/** Moved turns by the id of the half-edge on their side. */
type TurnPositions = ReadonlyMap<string, TurnPosition>;

function resolveDesiredTurns(mesh: HalfEdgeMesh, entries: readonly ProjectTurnPosition[]): TurnPositions {
  const desired = new Map<string, TurnPosition>();
  for (const entry of entries) {
    const [vA, vB] = entry.vertices;
    const halfEdge = findTurnHalfEdge(mesh, entry);
    if (!halfEdge) {
      throw new Error(`turnPositions entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    if (desired.has(halfEdge.id)) {
      throw new Error(`Duplicate turnPositions entry for the ${entry.side} side of vertex pair [${vA}, ${vB}]`);
    }
    desired.set(halfEdge.id, entry);
  }
  return desired;
}

function turnsNeedUpdate(mesh: HalfEdgeMesh, desired: TurnPositions): boolean {
  return mesh.getHalfEdges().some((he) => {
    return !isSameTurnPosition(mesh.getTurnPosition(he.id), desired.get(he.id));
  });
}

function snapshotTurns(mesh: HalfEdgeMesh): TurnPositions {
  const turns = new Map<string, TurnPosition>();
  for (const he of mesh.getHalfEdges()) {
    const position = mesh.getTurnPosition(he.id);
    if (position) {
      turns.set(he.id, position);
    }
  }
  return turns;
}

function writeTurns(mesh: HalfEdgeMesh, turns: TurnPositions): void {
  for (const he of mesh.getHalfEdges()) {
    mesh.setTurnPosition(he.id, turns.get(he.id));
  }
}

type EdgeLinks = ReadonlyArray<readonly [string, string]>;

function resolveDesiredLinks(mesh: HalfEdgeMesh, links: readonly ProjectLink[]): EdgeLinks {
  const edgeIdOf = ([vA, vB]: VertexPair): string => {
    const edge = mesh.findEdgeBetween(vA, vB);
    if (!edge) {
      throw new Error(`links entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    return edge.id;
  };
  return links.map(({ edges: [a, b] }) => [edgeIdOf(a), edgeIdOf(b)]);
}

function linksNeedUpdate(mesh: HalfEdgeMesh, desired: EdgeLinks): boolean {
  return mesh.getLinks().length !== desired.length || desired.some(([a, b]) => mesh.getLinkedEdge(a) !== b);
}

function writeLinks(mesh: HalfEdgeMesh, links: EdgeLinks): void {
  mesh.getLinks().forEach(([a]) => mesh.unlinkEdge(a));
  for (const [a, b] of links) {
    if (!mesh.isEdgeCut(a) || !mesh.isEdgeCut(b)) {
      throw new Error(`Linked edges "${a}" and "${b}" must be cut`);
    }
    mesh.linkEdges(a, b);
  }
}

function collectCoordUpdates(
  mesh: HalfEdgeMesh,
  vertices: readonly ProjectVertex[],
): Array<{ id: string; nextX: number; nextY: number; prevX: number; prevY: number }> {
  const updates: Array<{
    id: string;
    nextX: number;
    nextY: number;
    prevX: number;
    prevY: number;
  }> = [];

  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]!;
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) {
      throw new Error(`vertices[${i}] (${v.id}) must have finite coordinates`);
    }
    const nextX = normalizeZero(v.x);
    const nextY = normalizeZero(v.y);
    const meshVertex = mesh.requireVertex(v.id);
    if (meshVertex.x !== nextX || meshVertex.y !== nextY) {
      updates.push({
        id: v.id,
        nextX,
        nextY,
        prevX: meshVertex.x,
        prevY: meshVertex.y,
      });
    }
  }

  return updates;
}

function refreshCrossingMidpoints(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
): KnotTopology {
  if (topology.crossings.length === 0) {
    return topology;
  }
  return {
    ...topology,
    crossings: topology.crossings.map((c) => ({
      ...c,
      midpoint: mesh.getEdgeMidpoint(c.edgeId),
    })),
  };
}

/** Incremental knot evaluation pipeline caching mesh, topology, geometry, and flattened polylines. */
/** Counters behind the versions. Pipelines that share one never hand out the same version twice. */
export interface VersionClock {
  mesh: number;
  topology: number;
  geometry: number;
}

export function createVersionClock(): VersionClock {
  return { mesh: 0, topology: 0, geometry: 0 };
}

export class KnotPipeline {
  private lastState: DerivedKnotState | null = null;
  private readonly versions: VersionClock;

  constructor(versions: VersionClock = createVersionClock()) {
    this.versions = versions;
  }

  evaluate(project: ProjectData): DerivedKnotState {
    const prev = this.lastState;
    if (prev !== null && project === prev.project) {
      return prev;
    }

    if (prev === null || !hasSameStructure(prev.project, project)) {
      const mesh = projectDataToMesh(project);
      this.versions.mesh += 1;

      const topology = solveKnot(mesh);
      const invariants = analyzeKnotInvariants(mesh, topology);
      this.versions.topology += 1;

      const geometry = buildKnotGeometry(mesh, topology, project.ribbon);
      const { strandPolylines, bounds } = buildPolylinesAndBounds(geometry);
      this.versions.geometry += 1;

      const nextState: DerivedKnotState = {
        project,
        mesh,
        topology,
        invariants,
        geometry,
        strandPolylines,
        bounds,
        linkOverlaps: findLinkOverlaps(mesh, project.ribbon),
        meshVersion: this.versions.mesh,
        topologyVersion: this.versions.topology,
        geometryVersion: this.versions.geometry,
      };
      this.lastState = nextState;
      return nextState;
    }

    const coordUpdates =
      project.vertices !== prev.project.vertices
        ? collectCoordUpdates(prev.mesh, project.vertices)
        : [];
    const coordsChanged = coordUpdates.length > 0;

    let desiredEdgeStates: Map<string, EdgeState> | null = null;
    let desiredChiralities: Map<string, CrossingChirality> | null = null;
    let desiredSeams: Map<string, true> | null = null;
    let desiredCuts: Map<string, true> | null = null;
    let edgeStatesChanged = false;
    let cutsChanged = false;
    let chiralityChanged = false;
    if (project.edgeStates !== prev.project.edgeStates) {
      const resolved = resolveDesiredEdgeStates(prev.mesh, project.edgeStates);
      desiredEdgeStates = resolved.states;
      desiredChiralities = resolved.chiralities;
      desiredSeams = resolved.seams;
      desiredCuts = resolved.cuts;
      edgeStatesChanged = needsUpdate(prev.mesh, EDGE_STATE_ATTRIBUTE, desiredEdgeStates);
      cutsChanged = needsUpdate(prev.mesh, CUT_ATTRIBUTE, desiredCuts);
      chiralityChanged = edgeStatesChanged || needsUpdate(prev.mesh, CHIRALITY_ATTRIBUTE, desiredChiralities);
    }

    // Clearing a cut drops its link, so links are written again after any change to the cuts.
    let desiredLinks: EdgeLinks | null = null;
    let linksChanged = false;
    if (project.links !== prev.project.links || cutsChanged) {
      desiredLinks = resolveDesiredLinks(prev.mesh, project.links ?? []);
      linksChanged = cutsChanged || linksNeedUpdate(prev.mesh, desiredLinks);
    }

    // setEdgeState / setEdgeCut drops edge overrides off affected edges and vertex overrides left without a wall->wall corner.
    const edgeStatesPruneOverrides = edgeStatesChanged || cutsChanged;

    let desiredCorners: Map<string, CornerStyle> | null = null;
    let cornersChanged = false;
    if (project.cornerOverrides !== prev.project.cornerOverrides || edgeStatesPruneOverrides) {
      desiredCorners = resolveDesired(prev.mesh, CORNER_ATTRIBUTE, project.cornerOverrides, (e) => e.cornerStyle);
      cornersChanged = edgeStatesPruneOverrides || needsUpdate(prev.mesh, CORNER_ATTRIBUTE, desiredCorners);
    }

    let desiredVertexCorners: Map<string, VertexCornerStyle> | null = null;
    let vertexCornersChanged = false;
    if (project.vertexCornerOverrides !== prev.project.vertexCornerOverrides || edgeStatesPruneOverrides) {
      desiredVertexCorners = resolveDesiredVertexCorners(prev.mesh, project.vertexCornerOverrides ?? []);
      vertexCornersChanged = edgeStatesPruneOverrides || vertexCornersNeedUpdate(prev.mesh, desiredVertexCorners);
    }

    let desiredWidths: Map<string, EdgeWidthScales> | null = null;
    let widthsChanged = false;
    if (project.widthOverrides !== prev.project.widthOverrides) {
      desiredWidths = resolveDesired(prev.mesh, WIDTH_ATTRIBUTE, project.widthOverrides ?? [], ({ vertices, scales }, edgeId) =>
        prev.mesh.getEdgeEndpoints(edgeId)[0].id === vertices[0] ? scales : reverseEdgeWidthScales(scales),
      );
      widthsChanged = needsUpdate(prev.mesh, WIDTH_ATTRIBUTE, desiredWidths);
    }

    let desiredTurns: TurnPositions | null = null;
    let turnsChanged = false;
    if (project.turnPositions !== prev.project.turnPositions || edgeStatesPruneOverrides) {
      desiredTurns = resolveDesiredTurns(prev.mesh, project.turnPositions ?? []);
      turnsChanged = edgeStatesPruneOverrides || turnsNeedUpdate(prev.mesh, desiredTurns);
    }

    const ribbonChanged = !hasSameRibbon(prev.project.ribbon, project.ribbon);

    if (
      !coordsChanged &&
      !edgeStatesChanged &&
      !cutsChanged &&
      !linksChanged &&
      !chiralityChanged &&
      !cornersChanged &&
      !vertexCornersChanged &&
      !widthsChanged &&
      !turnsChanged &&
      !ribbonChanged
    ) {
      if (desiredSeams !== null) {
        applyDesired(prev.mesh, SEAM_ATTRIBUTE, desiredSeams);
      }
      const nextState: DerivedKnotState = {
        ...prev,
        project,
      };
      this.lastState = nextState;
      return nextState;
    }

    const prevEdgeStates = edgeStatesChanged ? snapshot(prev.mesh, EDGE_STATE_ATTRIBUTE) : [];
    const prevCuts = cutsChanged ? snapshot(prev.mesh, CUT_ATTRIBUTE) : [];
    const prevLinks = linksChanged ? prev.mesh.getLinks() : null;
    const prevChiralities = chiralityChanged ? snapshot(prev.mesh, CHIRALITY_ATTRIBUTE) : [];
    const prevCorners = cornersChanged ? snapshot(prev.mesh, CORNER_ATTRIBUTE) : [];
    const prevWidths = widthsChanged ? snapshot(prev.mesh, WIDTH_ATTRIBUTE) : [];
    const prevTurns = turnsChanged ? snapshotTurns(prev.mesh) : null;
    const prevVertexCorners = vertexCornersChanged ? snapshotVertexCorners(prev.mesh) : [];
    try {
      for (const u of coordUpdates) {
        const v = prev.mesh.requireVertex(u.id);
        v.x = u.nextX;
        v.y = u.nextY;
      }

      if (edgeStatesChanged && desiredEdgeStates !== null) {
        applyDesired(prev.mesh, EDGE_STATE_ATTRIBUTE, desiredEdgeStates);
      }

      if (cutsChanged && desiredCuts !== null) {
        applyDesired(prev.mesh, CUT_ATTRIBUTE, desiredCuts);
      }

      if (linksChanged && desiredLinks !== null) {
        writeLinks(prev.mesh, desiredLinks);
      }

      if (chiralityChanged && desiredChiralities !== null) {
        applyDesired(prev.mesh, CHIRALITY_ATTRIBUTE, desiredChiralities);
      }

      if (cornersChanged && desiredCorners !== null) {
        applyDesired(prev.mesh, CORNER_ATTRIBUTE, desiredCorners);
      }

      if (widthsChanged && desiredWidths !== null) {
        applyDesired(prev.mesh, WIDTH_ATTRIBUTE, desiredWidths);
      }

      if (turnsChanged && desiredTurns !== null) {
        writeTurns(prev.mesh, desiredTurns);
      }

      if (vertexCornersChanged && desiredVertexCorners !== null) {
        applyDesiredVertexCorners(prev.mesh, desiredVertexCorners);
      }

      let topology = prev.topology;
      let invariants = prev.invariants;
      let topologyChanged = false;
      if (edgeStatesChanged || cutsChanged || linksChanged || chiralityChanged) {
        topology = solveKnot(prev.mesh);
        invariants = analyzeKnotInvariants(prev.mesh, topology);
        topologyChanged = true;
      } else if (coordsChanged) {
        topology = refreshCrossingMidpoints(prev.mesh, prev.topology);
        invariants = {
          ...prev.invariants,
          taitGraph: refreshTaitGraphPositions(prev.mesh, prev.invariants.taitGraph),
        };
      }

      const geometry = buildKnotGeometry(prev.mesh, topology, project.ribbon);
      const { strandPolylines, bounds } = buildPolylinesAndBounds(geometry);
      const linkOverlaps = findLinkOverlaps(prev.mesh, project.ribbon);
      // Seams do not affect the solve, so they are written last and need no rollback.
      if (desiredSeams !== null) {
        applyDesired(prev.mesh, SEAM_ATTRIBUTE, desiredSeams);
      }
      if (topologyChanged) {
        this.versions.topology += 1;
      }
      this.versions.geometry += 1;

      const nextState: DerivedKnotState = {
        project,
        mesh: prev.mesh,
        topology,
        invariants,
        geometry,
        strandPolylines,
        bounds,
        linkOverlaps,
        meshVersion: prev.meshVersion,
        topologyVersion: topologyChanged ? this.versions.topology : prev.topologyVersion,
        geometryVersion: this.versions.geometry,
      };
      this.lastState = nextState;
      return nextState;
    } catch (err) {
      for (const u of coordUpdates) {
        const v = prev.mesh.requireVertex(u.id);
        v.x = u.prevX;
        v.y = u.prevY;
      }
      restore(prev.mesh, EDGE_STATE_ATTRIBUTE, prevEdgeStates);
      restore(prev.mesh, CUT_ATTRIBUTE, prevCuts);
      if (prevLinks !== null) {
        writeLinks(prev.mesh, prevLinks);
      }
      restore(prev.mesh, CHIRALITY_ATTRIBUTE, prevChiralities);
      restore(prev.mesh, CORNER_ATTRIBUTE, prevCorners);
      restore(prev.mesh, WIDTH_ATTRIBUTE, prevWidths);
      if (prevTurns !== null) {
        writeTurns(prev.mesh, prevTurns);
      }
      writeVertexCorners(
        prev.mesh,
        prevVertexCorners.map(({ id, value }) => [id, value] as const),
      );
      throw err;
    }
  }
}

/** One pass of a strand, with the stretch of its centreline nearer to it than to the passes before and after. */
export interface StrandPassSpot {
  readonly id: string;
  readonly strandIndex: number;
  readonly pass: StrandPass;
  readonly centerline: readonly Vec2[];
}

function strandPassSpots(
  { mesh, topology, geometry, strandPolylines }: DerivedKnotState,
  strandIndex: number,
): StrandPassSpot[] {
  const strand = topology.strands[strandIndex]!;
  const { points } = strandPolylines[strandIndex]!;
  const { stepEndSegmentIndices } = geometry.strands[strandIndex]!;
  const anchorAt = (i: number): number => (i === 0 ? 0 : (stepEndSegmentIndices![i - 1]! + 1) * CURVE_SUBDIVISIONS);
  const stepMiddle = (i: number): number => Math.round((anchorAt(i) + anchorAt(i + 1)) / 2);
  const last = strand.steps.length - 1;
  return getStrandPasses(mesh, strand).map((pass, i) => {
    const wrapped = strand.closed ? points.slice(stepMiddle(last), -1) : [];
    const before = i > 0 ? points.slice(stepMiddle(i - 1), anchorAt(i)) : wrapped;
    const after = i <= last ? points.slice(anchorAt(i), stepMiddle(i) + 1) : points.slice(-1);
    return { id: `${strandIndex}:${i}`, strandIndex, pass, centerline: [...before, ...after] };
  });
}

const passSpotCache = new WeakMap<DerivedKnotState, readonly StrandPassSpot[]>();

export function getPassSpots(derived: DerivedKnotState): readonly StrandPassSpot[] {
  let spots = passSpotCache.get(derived);
  if (!spots) {
    spots = derived.topology.strands.flatMap((_, strandIndex) => strandPassSpots(derived, strandIndex));
    passSpotCache.set(derived, spots);
  }
  return spots;
}

const turnCache = new WeakMap<DerivedKnotState, readonly Turn[]>();

/** Every turn of the knot as it is drawn: the handles of the Shape tool's Adjust mode. */
export function getDerivedTurns(derived: DerivedKnotState): readonly Turn[] {
  let turns = turnCache.get(derived);
  if (!turns) {
    turns = getTurns(derived.mesh, derived.topology, derived.project.ribbon);
    turnCache.set(derived, turns);
  }
  return turns;
}

function distanceToPass({ centerline }: StrandPassSpot, point: Vec2): number {
  let distance = Infinity;
  for (let i = 0; i + 1 < centerline.length; i++) {
    distance = Math.min(distance, pointToSegmentDistance(point, centerline[i]!, centerline[i + 1]!));
  }
  return distance;
}

/**
 * The strand pass whose ribbon is at `point` or whose centreline is nearest within `maxDistance`; null when the other
 * strand at the same edge is less than `minLead` farther away.
 */
export function findPassAt(
  derived: DerivedKnotState,
  point: Vec2,
  maxDistance: number,
  minLead: number = 0,
): StrandPassSpot | null {
  const halfWidth = derived.geometry.params.ribbonWidth / 2;
  const spots = getPassSpots(derived);
  let best: StrandPassSpot | null = null;
  let bestDistance = Infinity;
  for (const spot of spots) {
    const reach = Math.max(maxDistance, halfWidth * getPassWidthScale(derived.mesh, spot.pass));
    const distance = distanceToPass(spot, point);
    if (distance <= reach && distance < bestDistance) {
      best = spot;
      bestDistance = distance;
    }
  }
  const isContested = spots.some(
    (spot) =>
      spot !== best &&
      spot.pass[0]!.edgeId === best?.pass[0]!.edgeId &&
      distanceToPass(spot, point) < bestDistance + minLead,
  );
  return isContested ? null : best;
}

/** Hit-test flattened strand polylines against `point` within `maxDistance` world units. */
export function hitTestStrand(
  polylines: readonly StrandPolyline[],
  point: Vec2,
  maxDistance: number,
): string | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error("Query point must have finite coordinates");
  }
  if (!Number.isFinite(maxDistance) || maxDistance < 0) {
    throw new Error("maxDistance must be a finite non-negative number");
  }

  let bestStrandId: string | null = null;
  let bestDistance = maxDistance;

  for (const polyline of polylines) {
    const pts = polyline.points;
    if (pts.length === 0) {
      continue;
    }

    const { minX, minY, maxX, maxY } = polyline.bounds;
    if (
      point.x < minX - bestDistance ||
      point.x > maxX + bestDistance ||
      point.y < minY - bestDistance ||
      point.y > maxY + bestDistance
    ) {
      continue;
    }

    if (pts.length === 1) {
      const d = dist(point, pts[0]!);
      if (d <= bestDistance) {
        bestDistance = d;
        bestStrandId = polyline.strandId;
      }
      continue;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const d = pointToSegmentDistance(point, pts[i]!, pts[i + 1]!);
      if (d <= bestDistance) {
        bestDistance = d;
        bestStrandId = polyline.strandId;
      }
    }
  }

  return bestStrandId;
}
