import { isCornerStyle, isVertexCornerStyle, resolveRibbonParams } from "../curves/index.ts";
import type { CornerStyle, RibbonParams, VertexCornerStyle } from "../curves/index.ts";
import {
  HalfEdgeMesh,
  MAX_WIDTH_SCALE,
  MIN_WIDTH_SCALE,
  isEdgeWidthScales,
  isTurnPosition,
  isTurnSide,
  validateEdgeChirality,
} from "../mesh/index.ts";
import type { CrossingChirality, EdgeState, EdgeWidthScales, HalfEdge, TurnPosition, TurnSide } from "../mesh/index.ts";
import { resolveProjectStyle, resolveRibbonStrokeStyle } from "../style/index.ts";
import type { ProjectStyle, RibbonStrokeStyle } from "../style/index.ts";

export const PROJECT_SCHEMA_VERSION = 2 as const;

export interface ProjectVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface ProjectFace {
  readonly id: string;
  readonly vertexIds: readonly string[];
}

/** Unordered pair of vertex ids naming an edge. */
export type VertexPair = readonly [string, string];

/** Order-independent key of `pair`. */
export function vertexPairKey(pair: VertexPair): string {
  const [a, b] = pair;
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

export function sameVertexPair(a: VertexPair, b: VertexPair): boolean {
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}

export interface ProjectEdgeState {
  readonly vertices: VertexPair;
  readonly state: EdgeState;
  readonly chirality?: CrossingChirality;
  /** Present on welded seams; independent of `state`. */
  readonly seam?: true;
  /** Present on cut boundary edges; only allowed while `state === "wall"`. */
  readonly cut?: true;
}

export interface ProjectCornerOverride {
  readonly vertices: VertexPair;
  readonly cornerStyle: CornerStyle;
}

export interface ProjectVertexCornerOverride {
  readonly vertexId: string;
  readonly cornerStyle: VertexCornerStyle;
}

export interface ProjectWidthOverride {
  readonly vertices: VertexPair;
  /** Ribbon width scales around the edge, listed for the direction of `vertices`. */
  readonly scales: EdgeWidthScales;
}

/**
 * A moved turn on one side of a wall: `"left"` is the face of the half-edge from `vertices[0]` to `vertices[1]`.
 * Listing the pair the other way round flips `side` and leaves the numbers as they are.
 */
export interface ProjectTurnPosition extends TurnPosition {
  readonly vertices: VertexPair;
  readonly side: TurnSide;
}

/** The half-edge on whose side the turn of `entry` is, or null when the mesh has no such edge. */
export function findTurnHalfEdge(mesh: HalfEdgeMesh, { vertices, side }: Pick<ProjectTurnPosition, "vertices" | "side">): HalfEdge | null {
  return side === "left" ? mesh.findHalfEdgeBetween(vertices[0], vertices[1]) : mesh.findHalfEdgeBetween(vertices[1], vertices[0]);
}

/** Two cut boundary edges whose free strand ends are joined. */
export interface ProjectLink {
  readonly edges: readonly [VertexPair, VertexPair];
}

export interface ProjectAppearance {
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  readonly style?: Partial<ProjectStyle>;
}

export interface ProjectGeneratorMetadata {
  readonly kind: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

/** Read by the editor, which ignores records it cannot use. */
export type ProjectZoneRecord = Readonly<Record<string, unknown>>;

export interface ProjectData {
  readonly version: typeof PROJECT_SCHEMA_VERSION;
  readonly vertices: readonly ProjectVertex[];
  readonly faces: readonly ProjectFace[];
  readonly edgeStates: readonly ProjectEdgeState[];
  readonly cornerOverrides: readonly ProjectCornerOverride[];
  readonly vertexCornerOverrides?: readonly ProjectVertexCornerOverride[];
  /** Omitted when every strand has the global width. */
  readonly widthOverrides?: readonly ProjectWidthOverride[];
  /** Omitted when every turn is at its rest position. */
  readonly turnPositions?: readonly ProjectTurnPosition[];
  /** Absent when there are none. */
  readonly links?: readonly ProjectLink[];
  readonly ribbon: RibbonParams;
  readonly ribbonStroke: RibbonStrokeStyle;
  readonly style: ProjectStyle;
  readonly generator?: ProjectGeneratorMetadata;
  /** Records of the zones that were drawn by hand, for weaving them anew. Absent when there are none. */
  readonly zones?: readonly ProjectZoneRecord[];
}

const VALID_EDGE_STATES: ReadonlySet<EdgeState> = new Set(["cross", "wall", "straight"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  return normalizeZero(value);
}

function validateRibbonObject(raw: unknown): RibbonParams {
  if (!isPlainObject(raw)) {
    throw new Error("ribbon must be an object");
  }
  const requiredKeys = [
    "ribbonWidth",
    "crossingGap",
    "weaveAngleDeg",
    "tension",
    "cornerStyle",
  ] as const;
  for (const key of requiredKeys) {
    if (raw[key] === undefined || raw[key] === null) {
      throw new Error(`ribbon.${key} must be defined and non-null`);
    }
  }
  return resolveRibbonParams({
    ribbonWidth: raw.ribbonWidth as RibbonParams["ribbonWidth"],
    crossingGap: raw.crossingGap as RibbonParams["crossingGap"],
    weaveAngleDeg: raw.weaveAngleDeg as RibbonParams["weaveAngleDeg"],
    tension: raw.tension as RibbonParams["tension"],
    cornerStyle: raw.cornerStyle as RibbonParams["cornerStyle"],
    ...(raw.vertexCornerStyle !== undefined
      ? { vertexCornerStyle: raw.vertexCornerStyle as RibbonParams["vertexCornerStyle"] }
      : {}),
    ...(raw.earReach !== undefined ? { earReach: raw.earReach as RibbonParams["earReach"] } : {}),
    ...(raw.smoothing !== undefined ? { smoothing: raw.smoothing as RibbonParams["smoothing"] } : {}),
    ...(raw.strandStyle !== undefined ? { strandStyle: raw.strandStyle as RibbonParams["strandStyle"] } : {}),
    ...(raw.crossingAngleMode !== undefined
      ? { crossingAngleMode: raw.crossingAngleMode as RibbonParams["crossingAngleMode"] }
      : {}),
  });
}

function createProjectData(
  fields: Omit<ProjectData, "version" | "generator">,
  generator?: ProjectGeneratorMetadata,
): ProjectData {
  const project: ProjectData = { version: PROJECT_SCHEMA_VERSION, ...fields };
  return generator !== undefined ? { ...project, generator } : project;
}

function validateGeneratorMetadata(raw: unknown): ProjectGeneratorMetadata {
  if (!isPlainObject(raw)) {
    throw new Error("generator metadata must be an object");
  }
  const kind = assertNonEmptyString(raw.kind, "generator.kind");
  if (raw.options === undefined) {
    return { kind };
  }
  if (!isPlainObject(raw.options)) {
    throw new Error("generator.options must be an object");
  }
  return {
    kind,
    options: structuredClone(raw.options),
  };
}

function validateZoneRecords(raw: unknown): ProjectZoneRecord[] {
  if (!Array.isArray(raw) || !raw.every(isPlainObject)) {
    throw new Error("zones must be a list of objects");
  }
  return structuredClone(raw);
}

function validateVertexPair(
  raw: unknown,
  label: string,
  collection: string,
  vertexIds: ReadonlySet<string>,
  seenPairs: Set<string>,
): [string, string] {
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new Error(`${label}.vertices must be a [string, string] pair`);
  }
  const vA = assertNonEmptyString(raw[0], `${label}.vertices[0]`);
  const vB = assertNonEmptyString(raw[1], `${label}.vertices[1]`);
  if (vA === vB) {
    throw new Error(`${label}.vertices must reference two distinct vertices`);
  }
  if (!vertexIds.has(vA) || !vertexIds.has(vB)) {
    throw new Error(`${label} references unknown vertex pair [${vA}, ${vB}]`);
  }
  const key = vertexPairKey([vA, vB]);
  if (seenPairs.has(key)) {
    throw new Error(`Duplicate ${collection} entry for vertex pair [${vA}, ${vB}]`);
  }
  seenPairs.add(key);
  return [vA, vB];
}

function validateCornerOverrides(raw: unknown, vertexIds: ReadonlySet<string>): ProjectCornerOverride[] {
  if (!Array.isArray(raw)) {
    throw new Error("cornerOverrides must be an array");
  }
  const seenPairs = new Set<string>();
  const overrides: ProjectCornerOverride[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw new Error(`cornerOverrides[${i}] must be an object`);
    }
    const label = `cornerOverrides[${i}]`;
    const vertices = validateVertexPair(item.vertices, label, "cornerOverrides", vertexIds, seenPairs);
    if (!isCornerStyle(item.cornerStyle)) {
      throw new Error(`Invalid cornerStyle "${String(item.cornerStyle)}" at ${label}`);
    }
    overrides.push({ vertices, cornerStyle: item.cornerStyle });
  }
  return overrides;
}

function validateVertexCornerOverrides(
  raw: unknown,
  vertexIds: ReadonlySet<string>,
): ProjectVertexCornerOverride[] {
  if (!Array.isArray(raw)) {
    throw new Error("vertexCornerOverrides must be an array");
  }
  const seenVertices = new Set<string>();
  const overrides: ProjectVertexCornerOverride[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw new Error(`vertexCornerOverrides[${i}] must be an object`);
    }
    const label = `vertexCornerOverrides[${i}]`;
    const vertexId = assertNonEmptyString(item.vertexId, `${label}.vertexId`);
    if (!vertexIds.has(vertexId)) {
      throw new Error(`${label} references unknown vertex "${vertexId}"`);
    }
    if (seenVertices.has(vertexId)) {
      throw new Error(`Duplicate vertexCornerOverrides entry for vertex "${vertexId}"`);
    }
    seenVertices.add(vertexId);
    if (!isVertexCornerStyle(item.cornerStyle)) {
      throw new Error(`Invalid cornerStyle "${String(item.cornerStyle)}" at ${label}`);
    }
    overrides.push({ vertexId, cornerStyle: item.cornerStyle });
  }
  return overrides;
}

function validateWidthOverrides(raw: unknown, vertexIds: ReadonlySet<string>): ProjectWidthOverride[] {
  if (!Array.isArray(raw)) {
    throw new Error("widthOverrides must be an array");
  }
  const seenPairs = new Set<string>();
  return raw.map((item: unknown, i) => {
    const label = `widthOverrides[${i}]`;
    if (!isPlainObject(item)) {
      throw new Error(`${label} must be an object`);
    }
    const vertices = validateVertexPair(item.vertices, label, "widthOverrides", vertexIds, seenPairs);
    if (!isEdgeWidthScales(item.scales)) {
      throw new Error(`${label}.scales must be four numbers in [${MIN_WIDTH_SCALE}, ${MAX_WIDTH_SCALE}]`);
    }
    return { vertices, scales: item.scales };
  });
}

function validateTurnPositions(raw: unknown, vertexIds: ReadonlySet<string>): ProjectTurnPosition[] {
  if (!Array.isArray(raw)) {
    throw new Error("turnPositions must be an array");
  }
  const seenSides = new Set<string>();
  return raw.map((item: unknown, i) => {
    const label = `turnPositions[${i}]`;
    if (!isPlainObject(item)) {
      throw new Error(`${label} must be an object`);
    }
    const vertices = validateVertexPair(item.vertices, label, "turnPositions", vertexIds, new Set());
    const { side } = item;
    if (!isTurnSide(side)) {
      throw new Error(`${label}.side must be "left" or "right"`);
    }
    if (!isTurnPosition(item)) {
      throw new Error(`${label} needs finite "along" and "inward" numbers`);
    }
    const key = (side === "left" ? vertices : [vertices[1], vertices[0]]).join("\u0000");
    if (seenSides.has(key)) {
      throw new Error(`Duplicate turnPositions entry for the ${side} side of vertex pair [${vertices[0]}, ${vertices[1]}]`);
    }
    seenSides.add(key);
    return { vertices, side, along: item.along, inward: item.inward };
  });
}

function validateLinks(
  raw: unknown,
  vertexIds: ReadonlySet<string>,
  edgeStates: readonly ProjectEdgeState[],
): ProjectLink[] {
  if (!Array.isArray(raw)) {
    throw new Error("links must be an array");
  }
  const cutPairs = new Set(edgeStates.filter((e) => e.cut).map((e) => vertexPairKey(e.vertices)));
  const seenPairs = new Set<string>();
  return raw.map((item: unknown, i) => {
    if (!isPlainObject(item) || !Array.isArray(item.edges) || item.edges.length !== 2) {
      throw new Error(`links[${i}].edges must be a list of two vertex pairs`);
    }
    const [a, b] = item.edges.map((pair: unknown, side) => {
      const label = `links[${i}].edges[${side}]`;
      const vertices = validateVertexPair(pair, label, "links", vertexIds, seenPairs);
      if (!cutPairs.has(vertexPairKey(vertices))) {
        throw new Error(`${label} [${vertices[0]}, ${vertices[1]}] must be cut`);
      }
      return vertices;
    });
    return { edges: [a!, b!] };
  });
}

function validateStyleObject<T>(raw: unknown, label: string, resolve: (partial: Partial<T>) => T): T {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be an object`);
  }
  return resolve(raw as Partial<T>);
}

function validateProjectStructure(raw: unknown): ProjectData {
  if (!isPlainObject(raw)) {
    throw new Error("Project root must be an object");
  }
  // Version 1 predates styling and corner overrides; it upgrades with defaults.
  const isV1 = raw.version === 1;
  if (!isV1 && raw.version !== PROJECT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported project schema version: ${String(raw.version)} (expected 1 or ${PROJECT_SCHEMA_VERSION})`,
    );
  }

  if (!Array.isArray(raw.vertices)) {
    throw new Error("vertices must be an array");
  }
  const vertexIds = new Set<string>();
  const vertices: ProjectVertex[] = [];
  for (let i = 0; i < raw.vertices.length; i++) {
    const item = raw.vertices[i];
    if (!isPlainObject(item)) {
      throw new Error(`vertices[${i}] must be an object`);
    }
    const id = assertNonEmptyString(item.id, `vertices[${i}].id`);
    if (vertexIds.has(id)) {
      throw new Error(`Duplicate vertex id "${id}"`);
    }
    const x = assertFiniteNumber(item.x, `vertices[${i}].x`);
    const y = assertFiniteNumber(item.y, `vertices[${i}].y`);
    vertexIds.add(id);
    vertices.push({ id, x, y });
  }

  if (!Array.isArray(raw.faces)) {
    throw new Error("faces must be an array");
  }
  const faceIds = new Set<string>();
  const faces: ProjectFace[] = [];
  for (let i = 0; i < raw.faces.length; i++) {
    const item = raw.faces[i];
    if (!isPlainObject(item)) {
      throw new Error(`faces[${i}] must be an object`);
    }
    const id = assertNonEmptyString(item.id, `faces[${i}].id`);
    if (faceIds.has(id)) {
      throw new Error(`Duplicate face id "${id}"`);
    }
    if (!Array.isArray(item.vertexIds) || item.vertexIds.length < 3) {
      throw new Error(`faces[${i}].vertexIds must be an array of at least 3 vertex IDs`);
    }
    const faceVertexIds: string[] = [];
    for (let j = 0; j < item.vertexIds.length; j++) {
      const vid = assertNonEmptyString(item.vertexIds[j], `faces[${i}].vertexIds[${j}]`);
      if (!vertexIds.has(vid)) {
        throw new Error(`faces[${i}] references unknown vertex "${vid}"`);
      }
      faceVertexIds.push(vid);
    }
    faceIds.add(id);
    faces.push({ id, vertexIds: faceVertexIds });
  }

  if (!Array.isArray(raw.edgeStates)) {
    throw new Error("edgeStates must be an array");
  }
  const seenPairs = new Set<string>();
  const edgeStates: ProjectEdgeState[] = [];
  for (let i = 0; i < raw.edgeStates.length; i++) {
    const item = raw.edgeStates[i];
    if (!isPlainObject(item)) {
      throw new Error(`edgeStates[${i}] must be an object`);
    }
    const [vA, vB] = validateVertexPair(item.vertices, `edgeStates[${i}]`, "edgeStates", vertexIds, seenPairs);

    if (typeof item.state !== "string" || !VALID_EDGE_STATES.has(item.state as EdgeState)) {
      throw new Error(
        `Invalid edge state "${String(item.state)}" at edgeStates[${i}]; expected "cross", "wall", or "straight"`,
      );
    }
    const state = item.state as EdgeState;
    const chirality = validateEdgeChirality(state, item.chirality, `edgeStates[${i}]`);
    if (item.seam !== undefined && typeof item.seam !== "boolean") {
      throw new Error(`edgeStates[${i}].seam must be a boolean`);
    }
    if (item.cut !== undefined && typeof item.cut !== "boolean") {
      throw new Error(`edgeStates[${i}].cut must be a boolean`);
    }
    if (item.cut === true) {
      if (state !== "wall") {
        throw new Error(`edgeStates[${i}].cut is only allowed when state is "wall" (got "${state}")`);
      }
      if (chirality !== undefined) {
        throw new Error(`edgeStates[${i}].cut cannot be combined with chirality`);
      }
      if (item.seam === true) {
        throw new Error(`edgeStates[${i}].cut cannot be combined with seam`);
      }
    }
    edgeStates.push({
      vertices: [vA, vB],
      state,
      ...(chirality === "right" ? { chirality: "right" as const } : {}),
      ...(item.seam ? { seam: true as const } : {}),
      ...(item.cut ? { cut: true as const } : {}),
    });
  }

  const ribbon = validateRibbonObject(raw.ribbon);
  const cornerOverrides = isV1 ? [] : validateCornerOverrides(raw.cornerOverrides, vertexIds);
  const vertexCornerOverrides =
    isV1 || raw.vertexCornerOverrides === undefined
      ? []
      : validateVertexCornerOverrides(raw.vertexCornerOverrides, vertexIds);
  const widthOverrides =
    isV1 || raw.widthOverrides === undefined ? [] : validateWidthOverrides(raw.widthOverrides, vertexIds);
  const turnPositions =
    isV1 || raw.turnPositions === undefined ? [] : validateTurnPositions(raw.turnPositions, vertexIds);
  const links = isV1 || raw.links === undefined ? [] : validateLinks(raw.links, vertexIds, edgeStates);
  const zones = isV1 || raw.zones === undefined ? [] : validateZoneRecords(raw.zones);
  const ribbonStroke = isV1
    ? resolveRibbonStrokeStyle()
    : validateStyleObject(raw.ribbonStroke, "ribbonStroke", resolveRibbonStrokeStyle);
  const style = isV1 ? resolveProjectStyle() : validateStyleObject(raw.style, "style", resolveProjectStyle);
  const generator =
    raw.generator !== undefined ? validateGeneratorMetadata(raw.generator) : undefined;

  return createProjectData(
    {
      vertices,
      faces,
      edgeStates,
      cornerOverrides,
      vertexCornerOverrides,
      ...(widthOverrides.length > 0 ? { widthOverrides } : {}),
      ...(turnPositions.length > 0 ? { turnPositions } : {}),
      ...(links.length > 0 ? { links } : {}),
      ribbon,
      ribbonStroke,
      style,
      ...(zones.length > 0 ? { zones } : {}),
    },
    generator,
  );
}

/** Extract a versioned, serializable `ProjectData` snapshot from `mesh` and optional ribbon/generator settings. */
export function meshToProjectData(
  mesh: HalfEdgeMesh,
  ribbon?: Partial<RibbonParams>,
  generator?: ProjectGeneratorMetadata,
  appearance?: ProjectAppearance,
): ProjectData {
  const vertices: ProjectVertex[] = mesh.getVertices().map((v) => ({
    id: v.id,
    x: normalizeZero(v.x),
    y: normalizeZero(v.y),
  }));

  const faces: ProjectFace[] = mesh.getFaces().map((f) => ({
    id: f.id,
    vertexIds: mesh.getFaceVertices(f.id).map((v) => v.id),
  }));

  const edgeStates: ProjectEdgeState[] = [];
  const cornerOverrides: ProjectCornerOverride[] = [];
  const widthOverrides: ProjectWidthOverride[] = [];
  const turnPositions: ProjectTurnPosition[] = [];
  for (const edge of mesh.getEdges()) {
    const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
    if (edge.cornerStyle !== undefined) {
      cornerOverrides.push({ vertices: [v0.id, v1.id], cornerStyle: edge.cornerStyle });
    }
    if (edge.widthScales) {
      widthOverrides.push({ vertices: [v0.id, v1.id], scales: edge.widthScales });
    }
    for (const side of ["left", "right"] as const) {
      const position = edge.turnPositions?.[side];
      if (position) {
        turnPositions.push({ vertices: [v0.id, v1.id], side, ...position });
      }
    }
    if (mesh.isBoundaryEdge(edge.id)) {
      if (edge.cut) {
        edgeStates.push({
          vertices: [v0.id, v1.id],
          state: "wall",
          cut: true,
        });
      }
      continue;
    }
    edgeStates.push({
      vertices: [v0.id, v1.id],
      state: edge.state,
      ...(edge.state === "cross" && edge.chirality === "right" ? { chirality: "right" as const } : {}),
      ...(edge.seam ? { seam: true as const } : {}),
    });
  }

  const vertexCornerOverrides: ProjectVertexCornerOverride[] = [];
  for (const v of mesh.getVertices()) {
    if (v.cornerStyle !== undefined) {
      vertexCornerOverrides.push({ vertexId: v.id, cornerStyle: v.cornerStyle });
    }
  }

  const pairOf = (edgeId: string): VertexPair => {
    const [v0, v1] = mesh.getEdgeEndpoints(edgeId);
    return [v0.id, v1.id];
  };
  const links = mesh.getLinks().map(([a, b]): ProjectLink => ({ edges: [pairOf(a), pairOf(b)] }));

  const validatedGen =
    generator !== undefined ? validateGeneratorMetadata(generator) : undefined;

  return createProjectData(
    {
      vertices,
      faces,
      edgeStates,
      cornerOverrides,
      vertexCornerOverrides,
      ...(widthOverrides.length > 0 ? { widthOverrides } : {}),
      ...(turnPositions.length > 0 ? { turnPositions } : {}),
      ...(links.length > 0 ? { links } : {}),
      ribbon: resolveRibbonParams(ribbon),
      ribbonStroke: resolveRibbonStrokeStyle(appearance?.ribbonStroke),
      style: resolveProjectStyle(appearance?.style),
    },
    validatedGen,
  );
}

function buildMeshFromValidatedProject(validated: ProjectData): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();

  for (const v of validated.vertices) {
    mesh.addVertex({ x: v.x, y: v.y }, 0, v.id);
  }
  for (const f of validated.faces) {
    mesh.addFace(f.vertexIds, f.id);
  }
  for (const entry of validated.edgeStates) {
    const edge = mesh.findEdgeBetween(entry.vertices[0], entry.vertices[1]);
    if (!edge) {
      throw new Error(
        `edgeStates entry references non-existent mesh edge [${entry.vertices[0]}, ${entry.vertices[1]}]`,
      );
    }
    if (mesh.isBoundaryEdge(edge.id)) {
      if (!entry.cut || entry.state !== "wall" || entry.seam || entry.chirality !== undefined) {
        throw new Error(
          `edgeStates entry cannot target boundary edge [${entry.vertices[0]}, ${entry.vertices[1]}]`,
        );
      }
      mesh.setEdgeCut(edge.id, true);
      continue;
    }
    if (entry.cut) {
      throw new Error(
        `edgeStates entry [${entry.vertices[0]}, ${entry.vertices[1]}] has cut=true on an interior edge`,
      );
    }
    mesh.setEdgeState(edge.id, entry.state);
    if (entry.state === "cross" && entry.chirality === "right") {
      mesh.setEdgeChirality(edge.id, "right");
    }
    if (entry.seam) {
      mesh.setEdgeSeam(edge.id, true);
    }
  }
  for (const entry of validated.cornerOverrides) {
    const [vA, vB] = entry.vertices;
    const edge = mesh.findEdgeBetween(vA, vB);
    if (!edge) {
      throw new Error(`cornerOverrides entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    if (mesh.getEffectiveEdgeState(edge.id) !== "wall") {
      throw new Error(`cornerOverrides entry [${vA}, ${vB}] must target a wall edge`);
    }
    mesh.setEdgeCornerStyle(edge.id, entry.cornerStyle);
  }
  for (const entry of validated.vertexCornerOverrides ?? []) {
    mesh.setVertexCornerStyle(entry.vertexId, entry.cornerStyle);
  }
  for (const { vertices, scales } of validated.widthOverrides ?? []) {
    const edge = mesh.findEdgeBetween(vertices[0], vertices[1]);
    if (!edge) {
      throw new Error(`widthOverrides entry references non-existent mesh edge [${vertices[0]}, ${vertices[1]}]`);
    }
    mesh.setEdgeWidthScales(edge.id, scales, vertices[0]);
  }
  for (const entry of validated.turnPositions ?? []) {
    const halfEdge = findTurnHalfEdge(mesh, entry);
    if (!halfEdge) {
      throw new Error(`turnPositions entry references non-existent mesh edge [${entry.vertices[0]}, ${entry.vertices[1]}]`);
    }
    mesh.setTurnPosition(halfEdge.id, entry);
  }
  for (const { edges } of validated.links ?? []) {
    const [a, b] = edges.map(([v0, v1]) => mesh.findEdgeBetween(v0, v1)!.id);
    mesh.linkEdges(a!, b!);
  }

  return mesh;
}

/** Reconstruct and validate a `HalfEdgeMesh` from a `ProjectData` payload. */
export function projectDataToMesh(project: ProjectData): HalfEdgeMesh {
  return buildMeshFromValidatedProject(validateProjectStructure(project));
}

/** Validate and serialize `project` to a versioned JSON string. */
export function serializeProject(project: ProjectData): string {
  const validated = validateProjectStructure(project);
  buildMeshFromValidatedProject(validated);
  return JSON.stringify(validated, null, 2);
}

/** Parse and strictly validate a raw JSON string or object into `ProjectData`. */
export function deserializeProject(raw: string | unknown): ProjectData {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid project JSON: ${msg}`);
    }
  }
  const validated = validateProjectStructure(parsed);
  buildMeshFromValidatedProject(validated);
  return validated;
}
