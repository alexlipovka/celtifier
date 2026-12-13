import type { BoundingBox, HalfEdgeMesh, Vec2 } from "../../core/index.ts";
import { assertValidCamera, normalizeZero } from "../../editor/transientStore.ts";
import type { CameraState, CoonsDraftState, StampDraftState } from "../../editor/transientStore.ts";
import { getCoonsHandlePoints } from "../../editor/tools/coonsStaging.ts";
import { getStampGhost } from "../../editor/tools/stampStaging.ts";

export const DEFAULT_MIN_ZOOM = 0.08;
export const DEFAULT_MAX_ZOOM = 24;

function assertFinitePoint(pt: Vec2, label: string): void {
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
    throw new Error(`${label} must have finite coordinates, received (${String(pt.x)}, ${String(pt.y)})`);
  }
}

function clampZoom(zoom: number, minZoom: number, maxZoom: number): number {
  return Math.min(maxZoom, Math.max(minZoom, zoom));
}

/** Zoom `camera` by `factor` while keeping the world point under `screenPt` fixed. */
export function zoomAtScreenPoint(
  camera: CameraState,
  screenPt: Vec2,
  factor: number,
  minZoom: number = DEFAULT_MIN_ZOOM,
  maxZoom: number = DEFAULT_MAX_ZOOM,
): CameraState {
  assertValidCamera(camera);
  assertFinitePoint(screenPt, "screenPt");
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new Error(`Zoom factor must be a finite number > 0, received ${String(factor)}`);
  }
  if (
    !Number.isFinite(minZoom) ||
    !Number.isFinite(maxZoom) ||
    minZoom <= 0 ||
    minZoom > maxZoom
  ) {
    throw new Error(
      `Invalid zoom bounds [${String(minZoom)}, ${String(maxZoom)}]`,
    );
  }

  const nextZoom = clampZoom(camera.zoom * factor, minZoom, maxZoom);
  if (nextZoom === camera.zoom) {
    return camera;
  }

  const worldX = (screenPt.x - camera.x) / camera.zoom;
  const worldY = (screenPt.y - camera.y) / camera.zoom;

  return {
    x: normalizeZero(screenPt.x - worldX * nextZoom),
    y: normalizeZero(screenPt.y - worldY * nextZoom),
    zoom: nextZoom,
  };
}

/** Pan `camera` by `(dx, dy)` screen pixels while preserving zoom. */
export function panByScreenDelta(camera: CameraState, dx: number, dy: number): CameraState {
  assertValidCamera(camera);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    throw new Error(`Pan delta must be finite, received (${String(dx)}, ${String(dy)})`);
  }
  return {
    x: normalizeZero(camera.x + dx),
    y: normalizeZero(camera.y + dy),
    zoom: camera.zoom,
  };
}

/**
 * Compute a camera that centers `bounds` cleanly inside `(viewportWidth, viewportHeight)`
 * with `paddingPx` margin. Null or zero-size bounds center at zoom = 1.
 */
export function computeFitToViewCamera(
  bounds: BoundingBox | null,
  viewportWidth: number,
  viewportHeight: number,
  paddingPx: number = 48,
): CameraState {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(paddingPx) ||
    paddingPx < 0
  ) {
    throw new Error(
      `Invalid viewport or padding (${String(viewportWidth)}, ${String(viewportHeight)}, ${String(paddingPx)})`,
    );
  }

  const safeWidth = Math.max(1, viewportWidth);
  const safeHeight = Math.max(1, viewportHeight);

  if (bounds === null) {
    return {
      x: normalizeZero(safeWidth / 2),
      y: normalizeZero(safeHeight / 2),
      zoom: 1,
    };
  }

  const bw = bounds.maxX - bounds.minX;
  const bh = bounds.maxY - bounds.minY;
  if (
    !Number.isFinite(bw) ||
    !Number.isFinite(bh) ||
    bounds.maxX < bounds.minX ||
    bounds.maxY < bounds.minY ||
    (bw <= 0 && bh <= 0)
  ) {
    const cx = Number.isFinite(bounds.minX) && bounds.maxX === bounds.minX ? bounds.minX : 0;
    const cy = Number.isFinite(bounds.minY) && bounds.maxY === bounds.minY ? bounds.minY : 0;
    return {
      x: normalizeZero(safeWidth / 2 - cx),
      y: normalizeZero(safeHeight / 2 - cy),
      zoom: 1,
    };
  }

  const availW = Math.max(1, safeWidth - 2 * paddingPx);
  const availH = Math.max(1, safeHeight - 2 * paddingPx);
  const rawZoom =
    bw > 0 && bh > 0
      ? Math.min(availW / bw, availH / bh)
      : bw > 0
        ? availW / bw
        : availH / bh;
  const zoom = clampZoom(rawZoom, DEFAULT_MIN_ZOOM, DEFAULT_MAX_ZOOM);

  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;

  return {
    x: normalizeZero(safeWidth / 2 - cx * zoom),
    y: normalizeZero(safeHeight / 2 - cy * zoom),
    zoom,
  };
}

function computePointBounds(points: Iterable<Vec2>): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    count += 1;
  }

  return count > 0 ? { minX, minY, maxX, maxY } : null;
}

/** Compute the axis-aligned bounding box of all vertices in `mesh`, or `null` if empty. */
export function computeMeshVertexBounds(mesh: HalfEdgeMesh): BoundingBox | null {
  return computePointBounds(mesh.getVertices());
}

/**
 * What Fit to View frames: every control point of a staged Coons Patch, else the knot (or its mesh) with any
 * staged stamp and `otherPoints`, which mark out the other visible layers.
 */
export function computeFitBounds(
  derived: { readonly bounds: BoundingBox | null; readonly mesh: HalfEdgeMesh },
  coonsDraft: CoonsDraftState | null,
  stampDraft: StampDraftState | null = null,
  otherPoints: readonly Vec2[] = [],
): BoundingBox | null {
  if (coonsDraft !== null) {
    return computePointBounds(getCoonsHandlePoints(coonsDraft.controls).map((p) => p.position));
  }
  const knot = derived.bounds ?? computeMeshVertexBounds(derived.mesh);
  if (stampDraft === null && otherPoints.length === 0) {
    return knot;
  }
  const corners = knot === null ? [] : [{ x: knot.minX, y: knot.minY }, { x: knot.maxX, y: knot.maxY }];
  const stamp = stampDraft === null ? [] : getStampGhost(stampDraft).boundary.flat();
  return computePointBounds([...corners, ...otherPoints, ...stamp]);
}
