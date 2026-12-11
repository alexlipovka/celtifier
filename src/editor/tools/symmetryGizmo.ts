import { dist } from "../../core/index.ts";
import type { Vec2 } from "../../core/index.ts";
import { normalizeZero } from "../transientStore.ts";
import type { CameraState, SymmetryGizmoDragState } from "../transientStore.ts";
import type { SnapUiSettings } from "./snap.ts";
import { worldToScreen } from "./coords.ts";
import type { SymmetryConfig } from "./symmetry.ts";

/** Screen distance from the origin handle to the angle handle. */
export const SYMMETRY_GIZMO_ANGLE_HANDLE_PX = 64;
export const SYMMETRY_GIZMO_PICK_RADIUS_PX = 12;
/** Angle step while Shift is held. */
export const SYMMETRY_GIZMO_ANGLE_STEP_DEG = 15;

export interface SymmetryGizmoHandles {
  readonly origin: Vec2;
  readonly angleHandle: Vec2;
}

/** World positions of the gizmo's origin and angle handles, or `null` when symmetry is off. */
export function getSymmetryGizmoHandles(config: SymmetryConfig, camera: CameraState): SymmetryGizmoHandles | null {
  if (config.mode === "off") {
    return null;
  }
  const rad = (config.angleDeg * Math.PI) / 180;
  const len = SYMMETRY_GIZMO_ANGLE_HANDLE_PX / camera.zoom;
  return {
    origin: { x: config.origin.x, y: config.origin.y },
    angleHandle: { x: config.origin.x + Math.cos(rad) * len, y: config.origin.y + Math.sin(rad) * len },
  };
}

/** Which gizmo handle is under `screenPt`; the angle handle wins over the origin. */
export function hitTestSymmetryGizmo(
  config: SymmetryConfig,
  camera: CameraState,
  screenPt: Vec2,
  pickRadiusPx = SYMMETRY_GIZMO_PICK_RADIUS_PX,
): SymmetryGizmoDragState["kind"] | null {
  const handles = getSymmetryGizmoHandles(config, camera);
  if (handles === null) {
    return null;
  }
  if (dist(worldToScreen(handles.angleHandle, camera), screenPt) <= pickRadiusPx) {
    return "angle";
  }
  if (dist(worldToScreen(handles.origin, camera), screenPt) <= pickRadiusPx) {
    return "origin";
  }
  return null;
}

/** New origin for an origin drag, grid-snapped when grid snap is on. */
export function dragSymmetryOrigin(drag: SymmetryGizmoDragState, pointer: Vec2, ui: SnapUiSettings): Vec2 {
  const x = drag.startOrigin.x + pointer.x - drag.startPointer.x;
  const y = drag.startOrigin.y + pointer.y - drag.startPointer.y;
  if (ui.gridSnapEnabled && ui.gridSpacing > 0) {
    const s = ui.gridSpacing;
    return { x: normalizeZero(Math.round(x / s) * s), y: normalizeZero(Math.round(y / s) * s) };
  }
  return { x: normalizeZero(x), y: normalizeZero(y) };
}

/** Angle in `[0, 360)` from `origin` towards `pointer`, in 15-degree steps when `stepped`. */
export function dragSymmetryAngle(origin: Vec2, pointer: Vec2, stepped: boolean): number {
  let deg = (Math.atan2(pointer.y - origin.y, pointer.x - origin.x) * 180) / Math.PI;
  if (stepped) {
    deg = Math.round(deg / SYMMETRY_GIZMO_ANGLE_STEP_DEG) * SYMMETRY_GIZMO_ANGLE_STEP_DEG;
  }
  return normalizeZero(((deg % 360) + 360) % 360);
}
