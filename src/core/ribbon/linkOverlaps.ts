import { buildLinkThread, resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import { dist, evalCubicBezier, midpoint, pointInPolygon, pointToSegmentDistance, segmentSegmentIntersection } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh } from "../mesh/index.ts";

const THREAD_PIECES = 32;
const TOUCH_TOLERANCE = 1e-6;

/** A strand link whose ribbons run over something without a crossing there. */
export interface LinkOverlap {
  readonly edgeIds: readonly [string, string];
  /** What it runs over: a face, or a thread of a link. */
  readonly kind: "mesh" | "link";
  readonly point: Vec2;
}

type Segment = readonly [Vec2, Vec2];

interface Thread {
  readonly pieces: readonly Segment[];
  readonly ends: Segment;
}

function segmentDistance([a, b]: Segment, [c, d]: Segment): number {
  if (segmentSegmentIntersection(a, b, c, d) !== null) {
    return 0;
  }
  return Math.min(
    pointToSegmentDistance(a, c, d),
    pointToSegmentDistance(b, c, d),
    pointToSegmentDistance(c, a, b),
    pointToSegmentDistance(d, a, b),
  );
}

function buildThreads(mesh: HalfEdgeMesh, [edgeA, edgeB]: readonly [string, string], params: RibbonParams): Thread[] {
  const targetHalfEdgeId = mesh.getInnerHalfEdge(edgeA).id;
  const linkedHalfEdgeId = mesh.getInnerHalfEdge(edgeB).id;
  return ([1, -1] as const).map((dir) => {
    const curve = buildLinkThread(mesh, { targetHalfEdgeId, linkedHalfEdgeId, dir }, params)!;
    const points = Array.from({ length: THREAD_PIECES + 1 }, (_, i) => evalCubicBezier(curve, i / THREAD_PIECES));
    return { pieces: points.slice(1).map((p, i) => [points[i]!, p] as const), ends: [curve.p0, curve.p3] };
  });
}

/** Where `thread` runs into a face or the outline of the mesh, other than by leaving its own edges. */
function findMeshContact(
  thread: Thread,
  outline: readonly Segment[],
  faces: readonly (readonly Vec2[])[],
  ribbonWidth: number,
): Vec2 | null {
  const { pieces, ends } = thread;
  const isAtEnd = (p: Vec2, reach: number): boolean => ends.some((end) => dist(p, end) <= reach);
  for (const piece of pieces) {
    const middle = midpoint(...piece);
    if (faces.some((face) => pointInPolygon(middle, face, 0))) {
      return middle;
    }
    // Beside its own edges a ribbon lies next to the rest of the outline whatever its course.
    const isClearOfEnds = piece.every((p) => !isAtEnd(p, ribbonWidth));
    for (const edge of outline) {
      const hit = segmentSegmentIntersection(...piece, ...edge);
      if (hit !== null && !isAtEnd(hit, TOUCH_TOLERANCE * ribbonWidth)) {
        return hit;
      }
      if (isClearOfEnds && segmentDistance(piece, edge) < (ribbonWidth / 2) * (1 - TOUCH_TOLERANCE)) {
        return piece[0];
      }
    }
  }
  return null;
}

function findThreadContact(a: Thread, b: Thread, ribbonWidth: number): Vec2 | null {
  for (const piece of a.pieces) {
    if (b.pieces.some((other) => segmentDistance(piece, other) < ribbonWidth * (1 - TOUCH_TOLERANCE))) {
      return piece[0];
    }
  }
  return null;
}

/** Strand links that overlap a face, another link or their own other thread; at most one entry per link. */
export function findLinkOverlaps(mesh: HalfEdgeMesh, params?: Partial<RibbonParams>): LinkOverlap[] {
  const links = mesh.getLinks();
  if (links.length === 0) {
    return [];
  }
  const resolved = resolveRibbonParams(params);
  const { ribbonWidth } = resolved;
  const outline = mesh
    .getEdges()
    .filter((e) => mesh.isBoundaryEdge(e.id))
    .map((e): Segment => mesh.getEdgeEndpoints(e.id));
  const faces = mesh.getFaces().map((f) => mesh.getFaceVertices(f.id));
  const threads = links.map((link) => buildThreads(mesh, link, resolved));

  return links.flatMap((edgeIds, i): LinkOverlap[] => {
    const [first, second] = threads[i]!;
    for (const thread of threads[i]!) {
      const point = findMeshContact(thread, outline, faces, ribbonWidth);
      if (point !== null) {
        return [{ edgeIds, kind: "mesh", point }];
      }
    }
    const others = threads.flatMap((pair, j) => (j === i ? [] : pair));
    for (const [thread, against] of [
      [first!, [second!, ...others]],
      [second!, others],
    ] as const) {
      for (const other of against) {
        const point = findThreadContact(thread, other, ribbonWidth);
        if (point !== null) {
          return [{ edgeIds, kind: "link", point }];
        }
      }
    }
    return [];
  });
}
