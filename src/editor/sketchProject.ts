import { encloseSketch, isCrossingChirality, meshToProjectData, reverseEdgeWidthScales, sameVertexPair } from "../core/index.ts";
import type { ProjectData, SketchStroke, Vec2, VertexPair } from "../core/index.ts";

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

function parseSketch(project: ProjectData): readonly SketchStroke[] | null {
  if (project.generator?.kind !== SKETCH_KIND) {
    return null;
  }
  const { strokes, mesh } = project.generator.options ?? {};
  if (!Array.isArray(strokes) || mesh !== meshFingerprint(project)) {
    return null;
  }
  const saved = strokes.map(parseStroke);
  if (saved.includes(null)) {
    return null;
  }
  return (saved as SavedStroke[]).map(({ points, crossing }) => {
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
}

const sketchCache = new WeakMap<ProjectData, readonly SketchStroke[] | null>();

/**
 * The strokes `project` was sketched from, with edge edits made since on their crossings, or null when
 * it was not sketched or its vertices or faces have been changed by other means.
 */
export function readProjectSketch(project: ProjectData): readonly SketchStroke[] | null {
  let strokes = sketchCache.get(project);
  if (strokes === undefined) {
    strokes = parseSketch(project);
    sketchCache.set(project, strokes);
  }
  return strokes;
}

/** `project` with its mesh rebuilt from `strokes`, keeping ribbon and appearance. Throws when they do not fit. */
export function withProjectSketch(project: ProjectData, strokes: readonly SketchStroke[]): ProjectData {
  const { mesh, crossings } = encloseSketch(strokes);
  const next = meshToProjectData(mesh, project.ribbon, undefined, project);
  const saved = strokes.map(({ points }, i) => ({
    points: points.map(({ x, y }) => [x, y]),
    crossing: crossings[i]!,
  }));
  return { ...next, generator: { kind: SKETCH_KIND, options: { strokes: saved, mesh: meshFingerprint(next) } } };
}
