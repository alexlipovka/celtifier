import type { ResolvedTheme } from "../style/index.ts";
import type { BoundingBox3d } from "./types.ts";

export const DEFAULT_MESH_TARGET_WIDTH_MM = 100;

export const BASEPLATE_THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = {
  light: "#cbd5e1",
  dark: "#334155",
};

export interface MeshCenterAndScale3d {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  readonly scale: number;
}

/** Validate an optional positive finite physical target width in millimeters, falling back to `defaultWidthMm`. */
export function validateTargetWidthMm(
  targetWidthMm: number | undefined,
  defaultWidthMm: number = DEFAULT_MESH_TARGET_WIDTH_MM,
): number {
  const resolved = targetWidthMm ?? defaultWidthMm;
  if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved <= 0) {
    throw new Error(`targetWidthMm must be a finite number > 0, received ${String(resolved)}`);
  }
  return resolved;
}

/**
 * Compute offsets to center a 3D mesh in XY and ground `minZ` to 0, plus a uniform scale factor
 * matching `targetWidth` along X (or `1` when `targetWidth` is omitted or `bounds` has zero width).
 */
export function computeMesh3dCenterAndScale(
  bounds: BoundingBox3d | null,
  targetWidth?: number,
): MeshCenterAndScale3d {
  if (!bounds) {
    return { offsetX: 0, offsetY: 0, offsetZ: 0, scale: 1 };
  }
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const minZ = bounds.minZ;
  const widthX = bounds.maxX - bounds.minX;
  const scale = targetWidth !== undefined && widthX > 0 ? targetWidth / widthX : 1;

  return {
    offsetX: -cx,
    offsetY: -cy,
    offsetZ: -minZ,
    scale,
  };
}

/** The box round all of `boxes`, or null when none has one. */
export function unionBounds3d(boxes: readonly (BoundingBox3d | null)[]): BoundingBox3d | null {
  const present = boxes.filter((box) => box !== null);
  if (present.length === 0) {
    return null;
  }
  return {
    minX: Math.min(...present.map((b) => b.minX)),
    minY: Math.min(...present.map((b) => b.minY)),
    minZ: Math.min(...present.map((b) => b.minZ)),
    maxX: Math.max(...present.map((b) => b.maxX)),
    maxY: Math.max(...present.map((b) => b.maxY)),
    maxZ: Math.max(...present.map((b) => b.maxZ)),
  };
}
