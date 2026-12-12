import { buildLinkThread, buildStrandCurves, resolveRibbonParams } from "../curves/index.ts";
import type { RibbonParams } from "../curves/index.ts";
import { solveKnot } from "../knot/index.ts";
import {
  dist,
  evalCubicBezier,
  midpoint,
  pointInPolygon,
  pointToSegmentDistance,
  segmentSegmentIntersection,
  widthScaleAt,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import type { HalfEdgeMesh } from "../mesh/index.ts";
import { stepEndSegmentIndex } from "./crossingLookup.ts";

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
  /** Ribbon width along each piece. */
  readonly widths: readonly number[];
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

/** Curves of every link's two threads, by the edge each one leaves; `buildStrandCurves` knows how wide they are. */
function findWidenedThreads(mesh: HalfEdgeMesh, params: RibbonParams): Map<string, CubicBezier[]> {
  const threads = new Map<string, CubicBezier[]>();
  const topology = solveKnot(mesh);
  const curves = buildStrandCurves(mesh, topology, params);
  topology.strands.forEach(({ steps }, i) => {
    steps.forEach(({ linkedHalfEdgeId, targetEdgeId }, stepIndex) => {
      if (linkedHalfEdgeId !== undefined) {
        const curve = curves[i]!;
        const thread = curve.segments[stepEndSegmentIndex(curve, stepIndex)]!;
        threads.set(targetEdgeId, [...(threads.get(targetEdgeId) ?? []), thread]);
      }
    });
  });
  return threads;
}

function buildThreads(mesh: HalfEdgeMesh, links: readonly (readonly [string, string])[], params: RibbonParams): Thread[][] {
  const widened = mesh.getEdges().some((e) => e.widthScales) ? findWidenedThreads(mesh, params) : null;
  return links.map(([edgeA, edgeB]) => {
    const targetHalfEdgeId = mesh.getInnerHalfEdge(edgeA).id;
    const linkedHalfEdgeId = mesh.getInnerHalfEdge(edgeB).id;
    const curves = widened
      ? [...(widened.get(edgeA) ?? []), ...(widened.get(edgeB) ?? [])]
      : ([1, -1] as const).map((dir) => buildLinkThread(mesh, { targetHalfEdgeId, linkedHalfEdgeId, dir }, params)!);
    return curves.map((curve) => {
      const at = (i: number): number => i / THREAD_PIECES;
      const points = Array.from({ length: THREAD_PIECES + 1 }, (_, i) => evalCubicBezier(curve, at(i)));
      return {
        pieces: points.slice(1).map((p, i) => [points[i]!, p] as const),
        ends: [curve.p0, curve.p3],
        widths: points.slice(1).map((_, i) => params.ribbonWidth * Math.max(widthScaleAt(curve, at(i)), widthScaleAt(curve, at(i + 1)))),
      };
    });
  });
}

/** Where `thread` runs into a face or the outline of the mesh, other than by leaving its own edges. */
function findMeshContact(
  thread: Thread,
  outline: readonly Segment[],
  faces: readonly (readonly Vec2[])[],
): Vec2 | null {
  const { pieces, ends, widths } = thread;
  const isAtEnd = (p: Vec2, reach: number): boolean => ends.some((end) => dist(p, end) <= reach);
  for (const [i, piece] of pieces.entries()) {
    const ribbonWidth = widths[i]!;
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

function findThreadContact(a: Thread, b: Thread): Vec2 | null {
  for (const [i, piece] of a.pieces.entries()) {
    const reachOf = (j: number): number => ((a.widths[i]! + b.widths[j]!) / 2) * (1 - TOUCH_TOLERANCE);
    if (b.pieces.some((other, j) => segmentDistance(piece, other) < reachOf(j))) {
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
  const outline = mesh
    .getEdges()
    .filter((e) => mesh.isBoundaryEdge(e.id))
    .map((e): Segment => mesh.getEdgeEndpoints(e.id));
  const faces = mesh.getFaces().map((f) => mesh.getFaceVertices(f.id));
  const threads = buildThreads(mesh, links, resolved);

  return links.flatMap((edgeIds, i): LinkOverlap[] => {
    const [first, second] = threads[i]!;
    for (const thread of threads[i]!) {
      const point = findMeshContact(thread, outline, faces);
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
        const point = findThreadContact(thread, other);
        if (point !== null) {
          return [{ edgeIds, kind: "link", point }];
        }
      }
    }
    return [];
  });
}
