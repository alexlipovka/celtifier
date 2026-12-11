import { HalfEdgeMesh } from "../index.ts";
import type { StrandStep } from "../knot/index.ts";

/** Plus pentomino of 100-unit squares: the Shield Knot base mesh. */
export function shieldMesh(): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const ids = new Map<string, string>();
  const at = (x: number, y: number): string => {
    const key = `${x},${y}`;
    if (!ids.has(key)) {
      ids.set(key, mesh.addVertex({ x, y }).id);
    }
    return ids.get(key)!;
  };
  for (const [x, y] of [[100, 0], [0, 100], [100, 100], [200, 100], [100, 200]] as const) {
    mesh.addFace([at(x, y), at(x + 100, y), at(x + 100, y + 100), at(x, y + 100)]);
  }
  return mesh;
}

/** Boundary edges whose endpoints both have degree 2: the middle edge of each Shield Knot arm. */
export function armMiddleEdges(mesh: HalfEdgeMesh): string[] {
  return mesh
    .getEdges()
    .filter((e) => mesh.getEdgeEndpoints(e.id).every((v) => mesh.getVertexEdges(v.id).length === 2))
    .map((e) => e.id);
}

/** Step indices of wall hits whose neighbouring steps are not walls. */
export function singleWallBounces(steps: readonly StrandStep[]): number[] {
  const n = steps.length;
  const isWall = (i: number): boolean => steps[(i + n) % n]!.transition === "wall";
  return steps.flatMap((_, i) => (isWall(i) && !isWall(i - 1) && !isWall(i + 1) ? [i] : []));
}
