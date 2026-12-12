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

/** Trefoil as a fan of three quads, so that each lobe turns in a 60 degree corner between two boundary walls. */
export function trefoilFanMesh(): { readonly mesh: HalfEdgeMesh; readonly lobeVertices: readonly string[] } {
  const mesh = new HalfEdgeMesh();
  const onCircle = (radius: number, turns: number): string =>
    mesh.addVertex({ x: radius * Math.cos(2 * Math.PI * turns), y: radius * Math.sin(2 * Math.PI * turns) }).id;
  const center = mesh.addVertex({ x: 0, y: 0 }).id;
  const lobeVertices = [0, 1, 2].map((i) => onCircle(150, i / 3));
  const sides = [0, 1, 2].map((i) => onCircle(75, i / 3 + 1 / 6));
  lobeVertices.forEach((corner, i) => mesh.addFace([center, sides[(i + 2) % 3]!, corner, sides[i]!]));
  return { mesh, lobeVertices };
}
