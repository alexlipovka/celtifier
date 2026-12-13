import {
  DEFAULT_MESH_TARGET_WIDTH_MM,
  computeMesh3dCenterAndScale,
  unionBounds3d,
  validateTargetWidthMm,
} from "../mesh3d/index.ts";
import type { KnotMesh3d, TriangleMesh } from "../mesh3d/index.ts";

export const DEFAULT_STL_TARGET_WIDTH_MM = DEFAULT_MESH_TARGET_WIDTH_MM;
const DEFAULT_STL_HEADER = "Celtifier Binary STL";
const STL_HEADER_BYTES = 80;
const STL_TRIANGLE_BYTES = 50;

export interface BinaryStlExportOptions {
  /** Target physical width along X in millimeters (default `100`). */
  readonly targetWidthMm?: number;
  /** Optional ASCII header string (up to 80 bytes). */
  readonly header?: string;
}

function writeTriangle(
  view: DataView,
  byteOffset: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
): void {
  const fx0 = Math.fround(x0);
  const fy0 = Math.fround(y0);
  const fz0 = Math.fround(z0);
  const fx1 = Math.fround(x1);
  const fy1 = Math.fround(y1);
  const fz1 = Math.fround(z1);
  const fx2 = Math.fround(x2);
  const fy2 = Math.fround(y2);
  const fz2 = Math.fround(z2);

  const ux = fx1 - fx0;
  const uy = fy1 - fy0;
  const uz = fz1 - fz0;
  const vx = fx2 - fx0;
  const vy = fy2 - fy0;
  const vz = fz2 - fz0;

  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 0) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 0;
    nz = 1;
  }

  view.setFloat32(byteOffset, nx, true);
  view.setFloat32(byteOffset + 4, ny, true);
  view.setFloat32(byteOffset + 8, nz, true);

  view.setFloat32(byteOffset + 12, fx0, true);
  view.setFloat32(byteOffset + 16, fy0, true);
  view.setFloat32(byteOffset + 20, fz0, true);

  view.setFloat32(byteOffset + 24, fx1, true);
  view.setFloat32(byteOffset + 28, fy1, true);
  view.setFloat32(byteOffset + 32, fz1, true);

  view.setFloat32(byteOffset + 36, fx2, true);
  view.setFloat32(byteOffset + 40, fy2, true);
  view.setFloat32(byteOffset + 44, fz2, true);

  view.setUint16(byteOffset + 48, 0, true);
}

/**
 * Serialize a `KnotMesh3d`, or several as separate bodies of one file, to a pure-binary STL `Uint8Array`,
 * scaled uniformly to `targetWidthMm`, centered in XY, and grounded at `z = 0`.
 */
export function exportToBinaryStl(
  mesh: KnotMesh3d | readonly KnotMesh3d[],
  options?: BinaryStlExportOptions,
): Uint8Array {
  const bodies: readonly KnotMesh3d[] = "strands" in mesh ? [mesh] : mesh;
  const bounds = unionBounds3d(bodies.map((body) => body.bounds));
  const targetWidthMm = validateTargetWidthMm(options?.targetWidthMm, DEFAULT_STL_TARGET_WIDTH_MM);

  const meshes: TriangleMesh[] = [];
  for (const body of bodies) {
    for (const strand of body.strands) {
      for (const shell of strand.shells) {
        if (shell.indices.length > 0) {
          meshes.push(shell);
        }
      }
    }
    if (body.baseplate && body.baseplate.indices.length > 0) {
      meshes.push(body.baseplate);
    }
  }

  let totalTriangles = 0;
  for (const m of meshes) {
    totalTriangles += m.indices.length / 3;
  }

  const buffer = new ArrayBuffer(STL_HEADER_BYTES + 4 + totalTriangles * STL_TRIANGLE_BYTES);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const headerText = options?.header ?? DEFAULT_STL_HEADER;
  const encoded = new TextEncoder().encode(headerText);
  bytes.set(encoded.subarray(0, STL_HEADER_BYTES), 0);
  // Guard against binary STL headers starting with ASCII STL signature "solid "
  if (
    bytes[0] === 0x73 &&
    bytes[1] === 0x6f &&
    bytes[2] === 0x6c &&
    bytes[3] === 0x69 &&
    bytes[4] === 0x64 &&
    bytes[5] === 0x20
  ) {
    bytes[0] = 0x53; // "Solid " -> never matches lowercase "solid "
    bytes[5] = 0x5f; // "Solid_"
  }

  view.setUint32(STL_HEADER_BYTES, totalTriangles, true);

  if (totalTriangles === 0 || !bounds) {
    return bytes;
  }

  const { offsetX, offsetY, offsetZ, scale } = computeMesh3dCenterAndScale(
    bounds,
    targetWidthMm,
  );

  let byteOffset = STL_HEADER_BYTES + 4;
  for (const m of meshes) {
    const pos = m.positions;
    const idx = m.indices;
    const triCount = idx.length / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx[t * 3]! * 3;
      const i1 = idx[t * 3 + 1]! * 3;
      const i2 = idx[t * 3 + 2]! * 3;

      writeTriangle(
        view,
        byteOffset,
        (pos[i0]! + offsetX) * scale,
        (pos[i0 + 1]! + offsetY) * scale,
        (pos[i0 + 2]! + offsetZ) * scale,
        (pos[i1]! + offsetX) * scale,
        (pos[i1 + 1]! + offsetY) * scale,
        (pos[i1 + 2]! + offsetZ) * scale,
        (pos[i2]! + offsetX) * scale,
        (pos[i2 + 1]! + offsetY) * scale,
        (pos[i2 + 2]! + offsetZ) * scale,
      );
      byteOffset += STL_TRIANGLE_BYTES;
    }
  }

  return bytes;
}
