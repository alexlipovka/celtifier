import type { BoundingBox, HalfEdgeMesh, Vec2 } from "../../core/index.ts";
import type { CameraState } from "../../editor/transientStore.ts";

export const DEFAULT_MIN_ZOOM = 0.08;
export const DEFAULT_MAX_ZOOM = 24;

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function assertFinitePoint(pt: Vec2, label: string): void {
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
    throw new Error(`${label} must have finite coordinates, received (${String(pt.x)}, ${String(pt.y)})`);
  }
}

function assertValidCamera(camera: CameraState): void {
  if (
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    throw new Error(
      `Camera must have finite x, y and zoom > 0, received (${String(camera.x)}, ${String(camera.y)}, ${String(camera.zoom)})`,
    );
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

/** Compute the axis-aligned bounding box of all vertices in `mesh`, or `null` if empty. */
export function computeMeshVertexBounds(mesh: HalfEdgeMesh): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const v of mesh.getVertices()) {
    minX = Math.min(minX, v.x);
    minY = Math.min(minY, v.y);
    maxX = Math.max(maxX, v.x);
    maxY = Math.max(maxY, v.y);
    count += 1;
  }

  return count > 0 ? { minX, minY, maxX, maxY } : null;
}
