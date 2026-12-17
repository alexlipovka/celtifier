import { ZONE_FILLS, addDrawnZone, pointInPolygon, projectDataToMesh } from "../core/index.ts";
import type { DrawnZoneOptions, ProjectData, Vec2, ZoneCells } from "../core/index.ts";
import { meshFingerprint, separatePart } from "./meshPart.ts";
import { withMesh } from "./projectEdits.ts";
import { resolveSymmetryConfig } from "./tools/symmetry.ts";
import type { SymmetryConfig } from "./tools/symmetry.ts";

/** What a zone was drawn and woven with. */
export interface ZoneRecipe {
  readonly rings: readonly (readonly Vec2[])[];
  readonly options: DrawnZoneOptions;
  readonly symmetry: SymmetryConfig;
  readonly ribbonWidth: number;
}

/** A zone that is part of the knot and can be woven anew. */
export interface AppliedZone extends ZoneRecipe {
  readonly id: string;
  readonly faceIds: ReadonlySet<string>;
  readonly vertexIds: ReadonlySet<string>;
}

type SavedZone = NonNullable<ProjectData["zones"]>[number];

function parsePoint(raw: unknown): Vec2 {
  if (!Array.isArray(raw) || raw.length !== 2 || !raw.every(Number.isFinite)) {
    throw new Error("Not a point");
  }
  return { x: raw[0] as number, y: raw[1] as number };
}

function parseOptions(raw: unknown): DrawnZoneOptions {
  const { cellSize, gap, drift, tidy, fill } = raw as DrawnZoneOptions;
  if (![cellSize, gap, drift, tidy].every((n) => Number.isFinite(n) && n >= 0) || !ZONE_FILLS.includes(fill)) {
    throw new Error("Not zone options");
  }
  return { cellSize, gap, drift, tidy, fill };
}

/** Null when the zone's faces were changed by other means, which makes them an ordinary mesh. */
function parseZone(project: ProjectData, saved: SavedZone): AppliedZone | null {
  try {
    const { id, rings, options, symmetry, ribbonWidth, faces, mesh } = saved;
    if (typeof id !== "string" || !Array.isArray(rings) || !Array.isArray(faces) || !Number.isFinite(ribbonWidth)) {
      return null;
    }
    const part = separatePart(project, faces);
    if (part === null || part.faces.length === 0 || mesh !== meshFingerprint(part)) {
      return null;
    }
    return {
      id,
      rings: rings.map((ring: unknown[]) => ring.map(parsePoint)),
      options: parseOptions(options),
      symmetry: resolveSymmetryConfig(symmetry as Partial<SymmetryConfig>),
      ribbonWidth: ribbonWidth as number,
      faceIds: new Set(faces as string[]),
      vertexIds: new Set(part.vertices.map((v) => v.id)),
    };
  } catch {
    return null;
  }
}

interface CachedZones extends Pick<ProjectData, "faces" | "zones"> {
  readonly value: readonly AppliedZone[];
}

const zoneCache = new WeakMap<ProjectData["vertices"], CachedZones>();

/** Zones of `project` that can be woven anew; the same objects until its vertices, faces or zones change. */
export function readProjectZones(project: ProjectData): readonly AppliedZone[] {
  if (!project.zones) {
    return [];
  }
  const cached = zoneCache.get(project.vertices);
  if (cached && cached.faces === project.faces && cached.zones === project.zones) {
    return cached.value;
  }
  const value = project.zones.flatMap((saved) => parseZone(project, saved) ?? []);
  zoneCache.set(project.vertices, { faces: project.faces, zones: project.zones, value });
  return value;
}

export function findProjectZoneAt(project: ProjectData, p: Vec2): AppliedZone | null {
  const zones = readProjectZones(project);
  if (zones.length === 0) {
    return null;
  }
  const at = new Map(project.vertices.map((v) => [v.id, v]));
  const face = project.faces.find(({ vertexIds }) => pointInPolygon(p, vertexIds.map((id) => at.get(id)!)));
  return zones.find(({ faceIds }) => face !== undefined && faceIds.has(face.id)) ?? null;
}

const restCache = new WeakMap<ProjectData, { readonly zone: AppliedZone; readonly rest: ProjectData }>();

export function withoutProjectZone(project: ProjectData, zone: AppliedZone): ProjectData {
  const cached = restCache.get(project);
  if (cached?.zone === zone) {
    return cached.rest;
  }
  const mesh = projectDataToMesh(project);
  for (const id of zone.faceIds) {
    mesh.deleteFace(id);
  }
  const rest = withMesh(project, mesh);
  restCache.set(project, { zone, rest });
  return rest;
}

function freeZoneId(project: ProjectData): string {
  const taken = new Set(project.zones?.map(({ id }) => id));
  let n = 1;
  while (taken.has(`z${n}`)) {
    n++;
  }
  return `z${n}`;
}

/** Add a zone woven into `cells` to `project`, in place of the zone `replaced`. Throws when it has no room for a strand. */
export function withProjectZone(
  project: ProjectData,
  recipe: ZoneRecipe,
  cells: readonly ZoneCells[],
  replaced: AppliedZone | null = null,
): ProjectData {
  const base = replaced === null ? project : withoutProjectZone(project, replaced);
  const mesh = projectDataToMesh(base);
  const { faceIds } = addDrawnZone(mesh, cells, recipe.ribbonWidth, recipe.options.fill);
  const next = withMesh(base, mesh);
  const saved: SavedZone = {
    id: replaced?.id ?? freeZoneId(base),
    rings: recipe.rings.map((ring) => ring.map(({ x, y }) => [x, y])),
    options: recipe.options,
    symmetry: recipe.symmetry,
    ribbonWidth: recipe.ribbonWidth,
    faces: faceIds,
    mesh: meshFingerprint(separatePart(next, faceIds)!),
  };
  return { ...next, zones: [...(next.zones ?? []), saved] };
}
