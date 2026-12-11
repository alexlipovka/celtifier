import { resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import type { EdgeState } from "../mesh/index.ts";

export const PROJECT_SCHEMA_VERSION = 1 as const;

export interface ProjectVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface ProjectFace {
  readonly id: string;
  readonly vertexIds: readonly string[];
}

export interface ProjectEdgeState {
  readonly vertices: readonly [string, string];
  readonly state: EdgeState;
}

export interface ProjectGeneratorMetadata {
  readonly kind: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface ProjectData {
  readonly version: typeof PROJECT_SCHEMA_VERSION;
  readonly vertices: readonly ProjectVertex[];
  readonly faces: readonly ProjectFace[];
  readonly edgeStates: readonly ProjectEdgeState[];
  readonly ribbon: RibbonParams;
  readonly generator?: ProjectGeneratorMetadata;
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
  });
}

function createProjectData(
  vertices: readonly ProjectVertex[],
  faces: readonly ProjectFace[],
  edgeStates: readonly ProjectEdgeState[],
  ribbon: RibbonParams,
  generator?: ProjectGeneratorMetadata,
): ProjectData {
  return generator !== undefined
    ? {
        version: PROJECT_SCHEMA_VERSION,
        vertices,
        faces,
        edgeStates,
        ribbon,
        generator,
      }
    : {
        version: PROJECT_SCHEMA_VERSION,
        vertices,
        faces,
        edgeStates,
        ribbon,
      };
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

function validateProjectStructure(raw: unknown): ProjectData {
  if (!isPlainObject(raw)) {
    throw new Error("Project root must be an object");
  }
  if (raw.version !== PROJECT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported project schema version: ${String(raw.version)} (expected ${PROJECT_SCHEMA_VERSION})`,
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
  const seenPairs = new Map<string, Set<string>>();
  const edgeStates: ProjectEdgeState[] = [];
  for (let i = 0; i < raw.edgeStates.length; i++) {
    const item = raw.edgeStates[i];
    if (!isPlainObject(item)) {
      throw new Error(`edgeStates[${i}] must be an object`);
    }
    if (!Array.isArray(item.vertices) || item.vertices.length !== 2) {
      throw new Error(`edgeStates[${i}].vertices must be a [string, string] pair`);
    }
    const vA = assertNonEmptyString(item.vertices[0], `edgeStates[${i}].vertices[0]`);
    const vB = assertNonEmptyString(item.vertices[1], `edgeStates[${i}].vertices[1]`);
    if (vA === vB) {
      throw new Error(`edgeStates[${i}].vertices must reference two distinct vertices`);
    }
    if (!vertexIds.has(vA) || !vertexIds.has(vB)) {
      throw new Error(`edgeStates[${i}] references unknown vertex pair [${vA}, ${vB}]`);
    }
    const [lo, hi] = vA < vB ? [vA, vB] : [vB, vA];
    let setForLo = seenPairs.get(lo);
    if (!setForLo) {
      setForLo = new Set<string>();
      seenPairs.set(lo, setForLo);
    }
    if (setForLo.has(hi)) {
      throw new Error(`Duplicate edgeStates entry for vertex pair [${vA}, ${vB}]`);
    }
    setForLo.add(hi);

    if (typeof item.state !== "string" || !VALID_EDGE_STATES.has(item.state as EdgeState)) {
      throw new Error(
        `Invalid edge state "${String(item.state)}" at edgeStates[${i}]; expected "cross", "wall", or "straight"`,
      );
    }
    edgeStates.push({
      vertices: [vA, vB],
      state: item.state as EdgeState,
    });
  }

  const ribbon = validateRibbonObject(raw.ribbon);
  const generator =
    raw.generator !== undefined ? validateGeneratorMetadata(raw.generator) : undefined;

  return createProjectData(vertices, faces, edgeStates, ribbon, generator);
}

/** Extract a versioned, serializable `ProjectData` snapshot from `mesh` and optional ribbon/generator settings. */
export function meshToProjectData(
  mesh: HalfEdgeMesh,
  ribbon?: Partial<RibbonParams>,
  generator?: ProjectGeneratorMetadata,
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
  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    const [v0, v1] = mesh.getEdgeEndpoints(edge.id);
    edgeStates.push({
      vertices: [v0.id, v1.id],
      state: edge.state,
    });
  }

  const resolvedRibbon = resolveRibbonParams(ribbon);
  const validatedGen =
    generator !== undefined ? validateGeneratorMetadata(generator) : undefined;

  return createProjectData(vertices, faces, edgeStates, resolvedRibbon, validatedGen);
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
      throw new Error(
        `edgeStates entry cannot target boundary edge [${entry.vertices[0]}, ${entry.vertices[1]}]`,
      );
    }
    mesh.setEdgeState(edge.id, entry.state);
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
