import { convexPolygonsOverlap, projectDataToMesh } from "../../core/index.ts";
import type { ProjectData, Vec2 } from "../../core/index.ts";
import { normalizeZero } from "../transientStore.ts";

/** Overlaps thinner than this are rounding noise, as between faces that share an edge. */
const OVERLAP_EPS = 1e-6;

/** Ids of the vertices inside the rectangle with opposite corners `a` and `b`, its border included. */
export function findVerticesInRect(project: Pick<ProjectData, "vertices">, a: Vec2, b: Vec2): string[] {
  const [minX, maxX] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [minY, maxY] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return project.vertices.filter((v) => v.x >= minX && v.x <= maxX && v.y >= minY && v.y <= maxY).map((v) => v.id);
}

interface PlacedFace {
  readonly points: readonly Vec2[];
  readonly movedVertexCount: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** `project` with the vertices `ids` moved by `delta`. Throws when a face becomes invalid or lands on another. */
export function withTranslatedVertices(project: ProjectData, ids: ReadonlySet<string>, delta: Vec2): ProjectData {
  const vertices = project.vertices.map((v) =>
    ids.has(v.id) ? { ...v, x: normalizeZero(v.x + delta.x), y: normalizeZero(v.y + delta.y) } : v,
  );
  const next = { ...project, vertices };
  projectDataToMesh(next);

  const positions = new Map(vertices.map((v) => [v.id, v]));
  const faces = project.faces.map((f): PlacedFace => {
    const points = f.vertexIds.map((id) => positions.get(id)!);
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return {
      points,
      movedVertexCount: f.vertexIds.filter((id) => ids.has(id)).length,
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
    };
  });
  const movedRigidly = (f: PlacedFace): boolean => f.movedVertexCount === f.points.length;
  const overlaps = (a: PlacedFace, b: PlacedFace): boolean =>
    a.minX < b.maxX &&
    b.minX < a.maxX &&
    a.minY < b.maxY &&
    b.minY < a.maxY &&
    convexPolygonsOverlap(a.points, b.points, OVERLAP_EPS);
  const collides = faces.some(
    (a, i) =>
      a.movedVertexCount > 0 &&
      faces.some((b, j) => j !== i && (b.movedVertexCount === 0 || j > i) && !(movedRigidly(a) && movedRigidly(b)) && overlaps(a, b)),
  );
  if (collides) {
    throw new Error("The moved vertices would make faces overlap");
  }
  return next;
}
