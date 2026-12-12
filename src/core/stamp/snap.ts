import { cross, dist, dot, len, midpoint, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { coincidenceTolerance } from "./outline.ts";
import type { BoundaryOutline, OutlineEdge } from "./outline.ts";
import { placementTransform } from "./placement.ts";
import type { StampPlacement } from "./placement.ts";
import { PointGrid } from "./pointGrid.ts";

export const MAX_SNAP_ROTATION_DEG = 15;
export const MAX_SNAP_SCALE_CHANGE = 0.15;

const LIMIT_EPS = 1e-9;
/** Edge pairs tried per query, nearest first. */
const MAX_CANDIDATES = 32;

interface PlacedEdge {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly mid: Vec2;
}

function placeEdges(stamp: BoundaryOutline, placement: StampPlacement): PlacedEdge[] {
  const apply = placementTransform(stamp.center, placement);
  return stamp.edges.map((edge) => {
    const p = apply(edge.a);
    const q = apply(edge.b);
    const [a, b] = placement.mirrored ? [q, p] : [p, q];
    return { a, b, mid: midpoint(a, b) };
  });
}

/** `placement` adjusted so that `edge`, placed by it, lies on `target` the other way round; null past the limits. */
function layOnTarget(placement: StampPlacement, edge: PlacedEdge, target: OutlineEdge): StampPlacement | null {
  const from = sub(edge.b, edge.a);
  const to = sub(target.a, target.b);
  const ratio = len(to) / len(from);
  const turnDeg = (Math.atan2(cross(from, to), dot(from, to)) * 180) / Math.PI;
  if (Math.abs(turnDeg) > MAX_SNAP_ROTATION_DEG + LIMIT_EPS || Math.abs(ratio - 1) > MAX_SNAP_SCALE_CHANGE + LIMIT_EPS) {
    return null;
  }
  const adjust = placementTransform(edge.mid, {
    position: midpoint(target.a, target.b),
    rotationDeg: turnDeg,
    scale: ratio,
    mirrored: false,
  });
  return {
    ...placement,
    position: adjust(placement.position),
    // Rounded so that right angles stay exact.
    rotationDeg: Math.round((placement.rotationDeg + turnDeg) * 1e10) / 1e10,
    scale: placement.scale * ratio,
  };
}

function midpointGrid(target: BoundaryOutline, cellSize: number): PointGrid<OutlineEdge> {
  return new PointGrid(target.edges, (e) => midpoint(e.a, e.b), cellSize);
}

function sharedEdges(
  target: BoundaryOutline,
  targetMids: PointGrid<OutlineEdge>,
  stamp: BoundaryOutline,
  placement: StampPlacement,
): OutlineEdge[] {
  const eps = coincidenceTolerance(target.shortestEdge, stamp.shortestEdge * placement.scale);
  return placeEdges(stamp, placement).flatMap((s) => {
    const hit = targetMids.near(s.mid, eps).find(({ item: t }) => dist(s.a, t.b) <= eps && dist(s.b, t.a) <= eps);
    return hit ? [hit.item] : [];
  });
}

/** The target boundary edges the placed stamp runs along: the seams a weld would make. */
export function findSharedEdges(
  target: BoundaryOutline,
  stamp: BoundaryOutline,
  placement: StampPlacement,
): OutlineEdge[] {
  return sharedEdges(target, midpointGrid(target, target.shortestEdge), stamp, placement);
}

/**
 * The placement that lays a stamp boundary edge on a target one with its midpoint within `tolerance`:
 * the one sharing the most boundary edges, then the nearest.
 */
export function findStampSnap(
  target: BoundaryOutline,
  stamp: BoundaryOutline,
  placement: StampPlacement,
  tolerance: number,
): StampPlacement | null {
  const targetMids = midpointGrid(target, Math.max(tolerance, target.shortestEdge));
  const candidates = placeEdges(stamp, placement)
    .flatMap((edge) => targetMids.near(edge.mid, tolerance).map(({ item, distance }) => ({ edge, target: item, distance })))
    .sort((p, q) => p.distance - q.distance);

  let best: StampPlacement | null = null;
  let bestShared = 0;
  let tried = 0;
  for (const candidate of candidates) {
    const snapped = layOnTarget(placement, candidate.edge, candidate.target);
    if (snapped === null) {
      continue;
    }
    const shared = sharedEdges(target, targetMids, stamp, snapped).length;
    if (shared > bestShared) {
      best = snapped;
      bestShared = shared;
    }
    tried += 1;
    if (tried === MAX_CANDIDATES) {
      break;
    }
  }
  return best;
}
