import type { Vec2 } from "../../core/index.ts";
import { assertValidCamera, normalizeZero } from "../transientStore.ts";
import type { CameraState } from "../transientStore.ts";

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
