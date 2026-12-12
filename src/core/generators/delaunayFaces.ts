import Delaunator from "delaunator";
import { cross, dist, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

const SAME_CENTER_EPS = 1e-6;

function circumcenter(a: Vec2, b: Vec2, c: Vec2): Vec2 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const d = 0.5 / cross(ab, ac);
  const abSq = ab.x * ab.x + ab.y * ab.y;
  const acSq = ac.x * ac.x + ac.y * ac.y;
  return { x: a.x + (ac.y * abSq - ab.y * acSq) * d, y: a.y + (ab.x * acSq - ac.x * abSq) * d };
}

/**
 * Delaunay faces over `points`, as loops of point indices. Neighbouring triangles on one circumcircle
 * merge, so points on a regular lattice give squares instead of arbitrarily split triangles.
 */
export function delaunayFaces(points: readonly Vec2[]): number[][] {
  const { triangles, halfedges } = Delaunator.from([...points], (p) => p.x, (p) => p.y);
  const centers: Vec2[] = [];
  for (let e = 0; e < triangles.length; e += 3) {
    centers.push(circumcenter(points[triangles[e]!]!, points[triangles[e + 1]!]!, points[triangles[e + 2]!]!));
  }

  const isMerged = (e: number): boolean => {
    const twin = halfedges[e]!;
    return twin >= 0 && dist(centers[Math.floor(e / 3)]!, centers[Math.floor(twin / 3)]!) < SAME_CENTER_EPS;
  };
  const nextInTriangle = (e: number): number => (e % 3 === 2 ? e - 2 : e + 1);

  const visited = new Uint8Array(triangles.length);
  const faces: number[][] = [];
  for (let start = 0; start < triangles.length; start++) {
    if (visited[start] || isMerged(start)) {
      continue;
    }
    const loop: number[] = [];
    let e = start;
    do {
      visited[e] = 1;
      loop.push(triangles[e]!);
      e = nextInTriangle(e);
      while (isMerged(e)) {
        e = nextInTriangle(halfedges[e]!);
      }
    } while (e !== start);
    faces.push(loop);
  }
  return faces;
}
