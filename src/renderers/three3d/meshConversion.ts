import * as THREE from "three";
import type { BoundingBox3d, ResolvedTheme, TriangleMesh } from "../../core/index.ts";

export interface MeshTransform3d {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  readonly scale: number;
}

/** Resolve the studio pedestal color for 3D baseplates synced to the active theme. */
export function resolveBaseplateColor(resolvedTheme: ResolvedTheme): string {
  return resolvedTheme === "dark" ? "#334155" : "#cbd5e1";
}

/**
 * Compute a centering/grounding/scaling transform from `bounds` (knot units) to Three.js Y-up
 * coordinates (centered in X/Z, resting on Y=0).
 */
export function computeKnotMeshTransform(
  bounds: BoundingBox3d | null,
  targetWidth?: number,
): MeshTransform3d {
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

/**
 * Convert a Z-up `TriangleMesh` (where +Y is 2D-down) into a Three.js `BufferGeometry` in Y-up
 * coordinates `(x, z, y)` with swapped triangle winding so outward normals remain positive.
 */
export function triangleMeshToBufferGeometry(
  mesh: TriangleMesh,
  transform: MeshTransform3d,
  flatNormals: boolean,
): THREE.BufferGeometry {
  const vertexCount = mesh.positions.length / 3;
  const positions = new Float32Array(mesh.positions.length);
  const { offsetX, offsetY, offsetZ, scale } = transform;

  for (let i = 0; i < vertexCount; i++) {
    const i3 = i * 3;
    const x = mesh.positions[i3]!;
    const y = mesh.positions[i3 + 1]!;
    const z = mesh.positions[i3 + 2]!;
    positions[i3] = (x + offsetX) * scale;
    positions[i3 + 1] = (z + offsetZ) * scale;
    positions[i3 + 2] = (y + offsetY) * scale;
  }

  const indices = new Uint32Array(mesh.indices.length);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    indices[t] = mesh.indices[t]!;
    indices[t + 1] = mesh.indices[t + 2]!;
    indices[t + 2] = mesh.indices[t + 1]!;
  }

  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  indexed.setIndex(new THREE.BufferAttribute(indices, 1));

  if (flatNormals) {
    const nonIndexed = indexed.toNonIndexed();
    indexed.dispose();
    nonIndexed.computeVertexNormals();
    return nonIndexed;
  }

  indexed.computeVertexNormals();
  return indexed;
}
