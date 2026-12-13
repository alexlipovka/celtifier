import {
  boundingBoxCenter,
  encloseSketch,
  isCrossingChirality,
  meshToProjectData,
  projectDataToMesh,
  reverseEdgeWidthScales,
  sameVertexPair,
  weldStamp,
} from "../core/index.ts";
import type { ProjectData, SketchStroke, Vec2, VertexPair } from "../core/index.ts";
import { withMesh } from "./projectEdits.ts";

const SKETCH_KIND = "sketch";

/** A stroke as saved in the generator metadata, with the mesh edge its crossing sits on. */
interface SavedStroke {
  readonly points: readonly Vec2[];
  readonly crossing: VertexPair;
}

/** FNV-1a over the mesh's shape, ignoring edge states and styling. */
function meshFingerprint({ vertices, faces }: Pick<ProjectData, "vertices" | "faces">): string {
  const text = JSON.stringify([vertices.map((v) => [v.id, v.x, v.y]), faces.map((f) => f.vertexIds)]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

type MeshShape = Pick<ProjectData, "vertices" | "faces">;

/**
 * The faces in `faceIds` with their vertices, or null unless they stand apart from the other faces.
 * Without `faceIds` the sketch is the whole mesh.
 */
function sketchedPart(project: ProjectData, faceIds: unknown): MeshShape | null {
  if (faceIds === undefined) {
    return project;
  }
  if (!Array.isArray(faceIds)) {
    return null;
  }
  const owned = new Set<unknown>(faceIds);
  const faces = project.faces.filter((f) => owned.has(f.id));
  const used = new Set(faces.flatMap((f) => f.vertexIds));
  const isShared = project.faces.some((f) => !owned.has(f.id) && f.vertexIds.some((id) => used.has(id)));
  return isShared ? null : { faces, vertices: project.vertices.filter((v) => used.has(v.id)) };
}

function parsePoint(raw: unknown): Vec2 | null {
  if (!Array.isArray(raw) || raw.length !== 2 || !raw.every(Number.isFinite)) {
    return null;
  }
  return { x: raw[0] as number, y: raw[1] as number };
}

function parseStroke(raw: unknown): SavedStroke | null {
  const { points, crossing } = (raw ?? {}) as { readonly points?: unknown; readonly crossing?: unknown };
  if (!Array.isArray(points) || points.length < 2 || !Array.isArray(crossing) || crossing.length !== 2) {
    return null;
  }
  const parsed = points.map(parsePoint);
  const [u, v] = crossing as unknown[];
  if (parsed.includes(null) || typeof u !== "string" || typeof v !== "string") {
    return null;
  }
  return { points: parsed as Vec2[], crossing: [u, v] };
}

interface ParsedSketch {
  readonly strokes: readonly SketchStroke[];
  readonly part: MeshShape;
}

function parseSketch(project: ProjectData): ParsedSketch | null {
  if (project.generator?.kind !== SKETCH_KIND) {
    return null;
  }
  const { strokes, mesh, faces } = project.generator.options ?? {};
  const part = sketchedPart(project, faces);
  if (!Array.isArray(strokes) || part === null || mesh !== meshFingerprint(part)) {
    return null;
  }
  const saved = strokes.map(parseStroke);
  if (saved.includes(null)) {
    return null;
  }
  const withEdits = (saved as SavedStroke[]).map(({ points, crossing }) => {
    const edge = project.edgeStates.find((entry) => sameVertexPair(entry.vertices, crossing));
    const widths = project.widthOverrides?.find((entry) => sameVertexPair(entry.vertices, crossing));
    return {
      points,
      ...(edge && edge.state !== "cross" ? { state: edge.state } : {}),
      ...(isCrossingChirality(edge?.chirality) ? { chirality: edge.chirality } : {}),
      ...(widths
        ? { widthScales: widths.vertices[0] === crossing[0] ? widths.scales : reverseEdgeWidthScales(widths.scales) }
        : {}),
    };
  });
  return { strokes: withEdits, part };
}

const sketchCache = new WeakMap<ProjectData, ParsedSketch | null>();

function readSketch(project: ProjectData): ParsedSketch | null {
  let sketch = sketchCache.get(project);
  if (sketch === undefined) {
    sketch = parseSketch(project);
    sketchCache.set(project, sketch);
  }
  return sketch;
}

/**
 * The strokes part of `project` was sketched from, with edge edits made since on their crossings, or
 * null when nothing was sketched or the sketched vertices or faces have been changed by other means.
 */
export function readProjectSketch(project: ProjectData): readonly SketchStroke[] | null {
  return readSketch(project)?.strokes ?? null;
}

/** `project` without the faces it was sketched from. */
function withoutSketch(project: ProjectData): ProjectData {
  const sketch = readSketch(project);
  if (sketch === null) {
    return project;
  }
  const mesh = projectDataToMesh(project);
  sketch.part.faces.forEach((f) => mesh.deleteFace(f.id));
  return withMesh(project, mesh);
}

/**
 * `project` with its sketched faces rebuilt from `strokes`, beside the faces that were not sketched.
 * Throws when the strokes do not fit each other or the rest of the mesh.
 */
export function withProjectSketch(project: ProjectData, strokes: readonly SketchStroke[]): ProjectData {
  const { mesh, crossings } = encloseSketch(strokes);
  const sketched = meshToProjectData(mesh, project.ribbon, undefined, project);
  const savedStrokes = (ids: ReadonlyMap<string, string>) =>
    strokes.map(({ points }, i) => ({
      points: points.map(({ x, y }) => [x, y]),
      crossing: crossings[i]!.map((id) => ids.get(id) ?? id),
    }));
  const rest = withoutSketch(project);
  if (rest.faces.length === 0) {
    const options = { strokes: savedStrokes(new Map()), mesh: meshFingerprint(sketched) };
    return { ...sketched, generator: { kind: SKETCH_KIND, options } };
  }
  if (strokes.length === 0) {
    const { generator: _generator, ...unsketched } = rest;
    return unsketched;
  }
  const placement = { position: boundingBoxCenter(sketched.vertices), rotationDeg: 0, scale: 1, mirrored: false };
  const weld = weldStamp(rest, sketched, placement, 0);
  const added = weld.ok ? weld.project.vertices.slice(rest.vertices.length) : [];
  if (!weld.ok || added.length !== sketched.vertices.length) {
    throw new Error("The sketch overlaps the mesh that is already there");
  }
  const part = { vertices: added, faces: weld.project.faces.slice(rest.faces.length) };
  const options = {
    strokes: savedStrokes(new Map(sketched.vertices.map((v, i) => [v.id, added[i]!.id]))),
    mesh: meshFingerprint(part),
    faces: part.faces.map((f) => f.id),
  };
  return { ...weld.project, generator: { kind: SKETCH_KIND, options } };
}
