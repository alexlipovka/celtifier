import type { Vec2 } from "../../core/index.ts";
import type { CameraState } from "../transientStore.ts";

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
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

/** Convert screen-pixel coordinates into world-space coordinates using `camera`. */
export function screenToWorld(screen: Vec2, camera: CameraState): Vec2 {
  assertValidCamera(camera);
  return {
    x: normalizeZero((screen.x - camera.x) / camera.zoom),
    y: normalizeZero((screen.y - camera.y) / camera.zoom),
  };
}

/** Convert world-space coordinates into screen-pixel coordinates using `camera`. */
export function worldToScreen(world: Vec2, camera: CameraState): Vec2 {
  assertValidCamera(camera);
  return {
    x: normalizeZero(world.x * camera.zoom + camera.x),
    y: normalizeZero(world.y * camera.zoom + camera.y),
  };
}
