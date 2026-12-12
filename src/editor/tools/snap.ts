import { dist } from "../../core/index.ts";
import type { HalfEdgeMesh, Vec2, Vertex } from "../../core/index.ts";
import { normalizeZero } from "../transientStore.ts";
import type { CameraState } from "../transientStore.ts";
import type { UiStoreState } from "../uiStore.ts";
import { worldToScreen } from "./coords.ts";

export interface SnapResult {
  readonly position: Vec2;
  readonly snappedVertexId: string | null;
  readonly snappedToGrid: boolean;
}

export type SnapUiSettings = Pick<
  UiStoreState,
  "vertexSnapEnabled" | "vertexSnapRadiusPx" | "gridSnapEnabled" | "gridSpacing"
>;

export interface ResolveSnapOptions {
  readonly excludeVertexId?: string;
  readonly excludeVertexIds?: ReadonlySet<string>;
  readonly allowVertexSnap?: boolean;
}

/** `p` on the nearest grid intersection, or as it is with grid snap off. */
export function snapToGrid(p: Vec2, ui: SnapUiSettings): Vec2 {
  if (!ui.gridSnapEnabled || ui.gridSpacing <= 0) {
    return { x: normalizeZero(p.x), y: normalizeZero(p.y) };
  }
  const s = ui.gridSpacing;
  return { x: normalizeZero(Math.round(p.x / s) * s), y: normalizeZero(Math.round(p.y / s) * s) };
}

/**
 * Resolve cursor snapping against mesh vertices (in screen pixels) and grid lines (in world units).
 * Screen-px vertex snapping always takes precedence over grid snapping when both are enabled.
 */
export function resolveSnap(
  worldPt: Vec2,
  mesh: HalfEdgeMesh,
  camera: CameraState,
  ui: SnapUiSettings,
  options?: ResolveSnapOptions,
): SnapResult {
  const allowVertexSnap = options?.allowVertexSnap ?? true;
  if (ui.vertexSnapEnabled && allowVertexSnap) {
    const cursorScreen = worldToScreen(worldPt, camera);
    let bestVertex: Vertex | null = null;
    let bestDistPx = ui.vertexSnapRadiusPx;

    for (const v of mesh.getVertices()) {
      if (v.id === options?.excludeVertexId || options?.excludeVertexIds?.has(v.id)) {
        continue;
      }
      const dPx = dist(worldToScreen(v, camera), cursorScreen);
      if (dPx <= bestDistPx) {
        bestDistPx = dPx;
        bestVertex = v;
      }
    }

    if (bestVertex !== null) {
      return {
        position: { x: bestVertex.x, y: bestVertex.y },
        snappedVertexId: bestVertex.id,
        snappedToGrid: false,
      };
    }
  }

  if (ui.gridSnapEnabled && ui.gridSpacing > 0) {
    const spacing = ui.gridSpacing;
    return {
      position: {
        x: normalizeZero(Math.round(worldPt.x / spacing) * spacing),
        y: normalizeZero(Math.round(worldPt.y / spacing) * spacing),
      },
      snappedVertexId: null,
      snappedToGrid: true,
    };
  }

  return {
    position: { x: normalizeZero(worldPt.x), y: normalizeZero(worldPt.y) },
    snappedVertexId: null,
    snappedToGrid: false,
  };
}
