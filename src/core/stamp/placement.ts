import type { ProjectData } from "../export/index.ts";
import { cosSinDeg } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { mirrorEdgeWidthScales, oppositeTurnSide } from "../mesh/index.ts";

/** Similarity about the stamp's bounding-box centre: mirror x, then scale and rotate, then move. */
export interface StampPlacement {
  /** Where the stamp's bounding-box centre lands. */
  readonly position: Vec2;
  readonly rotationDeg: number;
  readonly scale: number;
  readonly mirrored: boolean;
}

/** Centre of the bounding box of `points`; throws when there are none. */
export function boundingBoxCenter(points: Iterable<Vec2>): Vec2 {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (minX > maxX) {
    throw new Error("Stamp has no faces");
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/** The point map of `placement` for a stamp whose bounding-box centre is `center`. */
export function placementTransform(center: Vec2, placement: StampPlacement): (p: Vec2) => Vec2 {
  const { position, rotationDeg, scale, mirrored } = placement;
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    throw new Error("Stamp position must have finite coordinates");
  }
  if (!Number.isFinite(rotationDeg)) {
    throw new Error(`Stamp rotationDeg must be a finite number, received ${String(rotationDeg)}`);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Stamp scale must be a positive finite number, received ${String(scale)}`);
  }
  const [c, s] = cosSinDeg(rotationDeg);
  return (p) => {
    const x = (mirrored ? center.x - p.x : p.x - center.x) * scale;
    const y = (p.y - center.y) * scale;
    return { x: position.x + c * x - s * y, y: position.y + s * x + c * y };
  };
}

/** `stamp` with its vertices moved by `placement`; mirroring reverses the faces and keeps crossing chirality. */
export function placeStamp(stamp: ProjectData, placement: StampPlacement): ProjectData {
  const used = new Set(stamp.faces.flatMap((f) => f.vertexIds));
  const center = boundingBoxCenter(stamp.vertices.filter((v) => used.has(v.id)));
  const apply = placementTransform(center, placement);
  return {
    ...stamp,
    vertices: stamp.vertices.map((v) => ({ ...v, ...apply(v) })),
    faces: placement.mirrored
      ? stamp.faces.map((f) => ({ ...f, vertexIds: [...f.vertexIds].reverse() }))
      : stamp.faces,
    ...(placement.mirrored && stamp.widthOverrides
      ? { widthOverrides: stamp.widthOverrides.map((o) => ({ ...o, scales: mirrorEdgeWidthScales(o.scales) })) }
      : {}),
    ...(placement.mirrored && stamp.turnPositions
      ? {
          // Reversing a face reverses its half-edges, so the turn changes side and its `along` changes sign.
          turnPositions: stamp.turnPositions.map((t) => ({ ...t, side: oppositeTurnSide(t.side), along: -t.along })),
        }
      : {}),
  };
}
