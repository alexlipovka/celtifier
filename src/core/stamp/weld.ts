import { projectDataToMesh, vertexPairKey } from "../export/index.ts";
import type { ProjectData, VertexPair } from "../export/index.ts";
import { convexPolygonsOverlap, pointToSegmentDistance } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { boundaryOutline, coincidenceTolerance } from "./outline.ts";
import type { BoundaryOutline, OutlineEdge } from "./outline.ts";
import { placeStamp } from "./placement.ts";
import type { StampPlacement } from "./placement.ts";
import { PointGrid } from "./pointGrid.ts";

export type StampWeld =
  | {
      readonly ok: true;
      readonly project: ProjectData;
      /** Edges shared by the stamp and the target; they are interior walls. */
      readonly seams: readonly VertexPair[];
    }
  | { readonly ok: false; readonly error: string };

/** Overlaps and gaps below this share of the shortest boundary edge are rounding noise. */
const CONTACT_FRACTION = 1e-6;

interface Polygon {
  readonly points: readonly Vec2[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function toPolygon(points: readonly Vec2[]): Polygon {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { points, minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function facePolygons(project: ProjectData): Polygon[] {
  const positions = new Map(project.vertices.map((v) => [v.id, v]));
  return project.faces.map((f) => toPolygon(f.vertexIds.map((id) => positions.get(id)!)));
}

function overlap(a: Polygon, b: Polygon, eps: number): boolean {
  return (
    a.minX < b.maxX &&
    b.minX < a.maxX &&
    a.minY < b.maxY &&
    b.minY < a.maxY &&
    convexPolygonsOverlap(a.points, b.points, eps)
  );
}

/** Closest boundary vertices within `tolerance`, stamp id to target id, each used at most once. */
function matchVertices(target: BoundaryOutline, stamp: BoundaryOutline, tolerance: number): Map<string, string> {
  const targetVertices = new PointGrid(new Map(target.edges.map((e) => [e.a.id, e.a])).values(), (v) => v, tolerance);
  const pairs = [...new Map(stamp.edges.map((e) => [e.a.id, e.a])).values()]
    .flatMap((s) => targetVertices.near(s, tolerance).map(({ item, distance }) => ({ from: s.id, to: item.id, distance })))
    .sort((p, q) => p.distance - q.distance);
  const matches = new Map<string, string>();
  const taken = new Set<string>();
  for (const { from, to } of pairs) {
    if (!matches.has(from) && !taken.has(to)) {
      matches.set(from, to);
      taken.add(to);
    }
  }
  return matches;
}

function freshIds(prefix: string, taken: ReadonlySet<string>): () => string {
  let n = taken.size;
  return () => {
    while (taken.has(`${prefix}${n}`)) {
      n += 1;
    }
    return `${prefix}${n++}`;
  };
}

/** True when a vertex of `outline` outside `merged` lies on one of `edges`. */
function restsOnEdge(
  outline: BoundaryOutline,
  merged: ReadonlySet<string>,
  edges: readonly OutlineEdge[],
  eps: number,
): boolean {
  return outline.edges.some(
    ({ a: v }) =>
      !merged.has(v.id) &&
      edges.some(
        ({ a, b }) =>
          v.x >= Math.min(a.x, b.x) - eps &&
          v.x <= Math.max(a.x, b.x) + eps &&
          v.y >= Math.min(a.y, b.y) - eps &&
          v.y <= Math.max(a.y, b.y) + eps &&
          pointToSegmentDistance(v, a, b) <= eps,
      ),
  );
}

/** Entries of `first`, then those of `second` whose key is new. */
function mergeByKey<T>(first: readonly T[], second: readonly T[], keyOf: (entry: T) => string): T[] {
  const seen = new Set(first.map(keyOf));
  return [...first, ...second.filter((entry) => !seen.has(keyOf(entry)))];
}

function weld(target: ProjectData, stamp: ProjectData, placement: StampPlacement, tolerance?: number): StampWeld {
  if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance < 0)) {
    throw new Error(`Weld tolerance must be a finite non-negative number, received ${String(tolerance)}`);
  }
  const placed = placeStamp(stamp, placement);
  const targetOutline = boundaryOutline(projectDataToMesh(target));
  const stampOutline = boundaryOutline(projectDataToMesh(placed));
  const matches = matchVertices(
    targetOutline,
    stampOutline,
    tolerance ?? coincidenceTolerance(targetOutline.shortestEdge, stampOutline.shortestEdge),
  );

  const vertexIds = new Map(matches);
  const nextVertexId = freshIds("v", new Set(target.vertices.map((v) => v.id)));
  const newVertices = placed.vertices
    .filter((v) => !matches.has(v.id))
    .map((v) => {
      const id = nextVertexId();
      vertexIds.set(v.id, id);
      return { ...v, id };
    });
  const remap = ([a, b]: VertexPair): VertexPair => [vertexIds.get(a)!, vertexIds.get(b)!];

  const nextFaceId = freshIds("f", new Set(target.faces.map((f) => f.id)));
  const vertices = [...target.vertices, ...newVertices];
  const stampFaces = placed.faces.map((f) => ({
    ...f,
    id: nextFaceId(),
    vertexIds: f.vertexIds.map((id) => vertexIds.get(id)!),
  }));

  const eps = CONTACT_FRACTION * Math.min(targetOutline.shortestEdge, stampOutline.shortestEdge);
  const targetPolygons = facePolygons(target);
  const placedPolygons = facePolygons(placed);
  const weldedPolygons = facePolygons({ ...target, vertices, faces: stampFaces });
  if (weldedPolygons.some((s) => targetPolygons.some((t) => overlap(s, t, eps)))) {
    return { ok: false, error: "The stamp overlaps existing faces" };
  }
  const bent = stampFaces.flatMap((_, i) => (placed.faces[i]!.vertexIds.some((id) => matches.has(id)) ? [i] : []));
  const foldsOver = (i: number, j: number): boolean =>
    i !== j &&
    overlap(weldedPolygons[i]!, weldedPolygons[j]!, eps) &&
    !overlap(placedPolygons[i]!, placedPolygons[j]!, eps);
  if (bent.some((i) => stampFaces.some((_, j) => foldsOver(i, j)))) {
    return { ok: false, error: "Welding makes the stamp's own faces overlap" };
  }

  const positions = new Map(vertices.map((v) => [v.id, v]));
  const weldedEdges = stampOutline.edges.map(({ a, b }) => ({
    a: { ...a, ...positions.get(vertexIds.get(a.id)!)! },
    b: { ...b, ...positions.get(vertexIds.get(b.id)!)! },
  }));
  if (
    restsOnEdge(stampOutline, new Set(matches.keys()), targetOutline.edges, eps) ||
    restsOnEdge(targetOutline, new Set(matches.values()), weldedEdges, eps)
  ) {
    return { ok: false, error: "A corner rests on the middle of an edge; edges must meet end to end" };
  }

  const targetEdges = new Set(targetOutline.edges.map((e) => vertexPairKey([e.a.id, e.b.id])));
  const seams = stampOutline.edges
    .map((e) => remap([e.a.id, e.b.id]))
    .filter((pair) => targetEdges.has(vertexPairKey(pair)));
  const seamKeys = new Set(seams.map(vertexPairKey));

  // Spreading the entries carries over optional fields this module does not know.
  const remapEntry = <T extends { readonly vertices: VertexPair }>(entry: T): T => ({
    ...entry,
    vertices: remap(entry.vertices),
  });
  // "arc" is boundary-only, so it cannot stay on an edge that became interior.
  const staysValid = (o: ProjectData["cornerOverrides"][number]): boolean =>
    o.cornerStyle !== "arc" || !seamKeys.has(vertexPairKey(o.vertices));
  const project: ProjectData = {
    ...target,
    vertices,
    faces: [...target.faces, ...stampFaces],
    edgeStates: [
      ...target.edgeStates,
      ...placed.edgeStates.map(remapEntry),
      ...seams.map((pair) => ({ vertices: pair, state: "wall" as const })),
    ],
    cornerOverrides: mergeByKey(
      target.cornerOverrides.filter(staysValid),
      placed.cornerOverrides.map(remapEntry).filter(staysValid),
      (o) => vertexPairKey(o.vertices),
    ),
    vertexCornerOverrides: mergeByKey(
      target.vertexCornerOverrides ?? [],
      (placed.vertexCornerOverrides ?? []).map((o) => ({ ...o, vertexId: vertexIds.get(o.vertexId)! })),
      (o) => o.vertexId,
    ),
  };
  projectDataToMesh(project);
  return { ok: true, project, seams };
}

/**
 * Merge the placed `stamp` into `target`, whose settings win; the edges they share become walls.
 * `tolerance` defaults to the one `findStampSnap` counts shared edges with.
 */
export function weldStamp(
  target: ProjectData,
  stamp: ProjectData,
  placement: StampPlacement,
  tolerance?: number,
): StampWeld {
  try {
    return weld(target, stamp, placement, tolerance);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
