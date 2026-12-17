import type { ProjectData } from "../core/index.ts";

export type MeshShape = Pick<ProjectData, "vertices" | "faces">;

/** FNV-1a over the mesh's shape, ignoring edge states and styling. */
export function meshFingerprint({ vertices, faces }: MeshShape): string {
  const text = JSON.stringify([vertices.map((v) => [v.id, v.x, v.y]), faces.map((f) => f.vertexIds)]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/** The faces in `faceIds` with their vertices, or null unless they stand apart from the other faces. */
export function separatePart(project: MeshShape, faceIds: readonly unknown[]): MeshShape | null {
  const owned = new Set(faceIds);
  const faces = project.faces.filter((f) => owned.has(f.id));
  const used = new Set(faces.flatMap((f) => f.vertexIds));
  const isShared = project.faces.some((f) => !owned.has(f.id) && f.vertexIds.some((id) => used.has(id)));
  return isShared ? null : { faces, vertices: project.vertices.filter((v) => used.has(v.id)) };
}
