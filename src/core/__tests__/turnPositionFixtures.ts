import { projectDataToMesh } from "../export/index.ts";
import type { ProjectData } from "../export/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { HalfEdge, HalfEdgeMesh, TurnPosition } from "../mesh/index.ts";

/** The half-edge of the edge whose middle is `edgeMid`, on the side of the face nearest to `towards`. */
export function sideAt(mesh: HalfEdgeMesh, edgeMid: Vec2, towards: Vec2): HalfEdge {
  const hit = mesh.findNearestEdge(edgeMid, 1e-6);
  if (!hit) {
    throw new Error(`no edge at (${edgeMid.x}, ${edgeMid.y})`);
  }
  const sides = mesh
    .getHalfEdges()
    .filter((he) => he.edge === hit.edge.id && he.face !== null)
    .map((he) => {
      const c = mesh.getFaceCentroid(he.face!);
      return { he, distance: Math.hypot(c.x - towards.x, c.y - towards.y) };
    })
    .sort((a, b) => a.distance - b.distance);
  return sides[0]!.he;
}

/** The moved turn of `project` at that side, or undefined when it is at rest. */
export function turnAt(project: ProjectData, edgeMid: Vec2, towards: Vec2): TurnPosition | undefined {
  const mesh = projectDataToMesh(project);
  return mesh.getTurnPosition(sideAt(mesh, edgeMid, towards).id);
}

/** `project` with the turn at that side moved to `position`. */
export function withTurnAt(project: ProjectData, edgeMid: Vec2, towards: Vec2, position: TurnPosition): ProjectData {
  const mesh = projectDataToMesh(project);
  const he = sideAt(mesh, edgeMid, towards);
  const a = he.origin;
  const b = mesh.requireHalfEdge(he.twin).origin;
  return { ...project, turnPositions: [...(project.turnPositions ?? []), { vertices: [a, b], side: "left", ...position }] };
}

/** World points of all moved turns of `project`, as sorted `x,y` strings rounded to 1e-3. */
export function turnPoints(project: ProjectData): string[] {
  const mesh = projectDataToMesh(project);
  const points: string[] = [];
  for (const he of mesh.getHalfEdges()) {
    const position = mesh.getTurnPosition(he.id);
    if (!position) {
      continue;
    }
    const o = mesh.requireVertex(he.origin);
    const d = mesh.getHalfEdgeDest(he.id);
    const mid = { x: (o.x + d.x) / 2, y: (o.y + d.y) / 2 };
    const t = { x: d.x - o.x, y: d.y - o.y };
    const c = mesh.getFaceCentroid(he.face!);
    const sign = Math.sign(-t.y * (c.x - mid.x) + t.x * (c.y - mid.y));
    const x = mid.x + position.along * t.x - sign * position.inward * t.y;
    const y = mid.y + position.along * t.y + sign * position.inward * t.x;
    points.push(`${(Math.round(x * 1000) / 1000 + 0).toFixed(3)},${(Math.round(y * 1000) / 1000 + 0).toFixed(3)}`);
  }
  return points.sort();
}
