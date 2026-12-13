import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import {
  BASEPLATE_THEME_COLORS,
  DEFAULT_STL_TARGET_WIDTH_MM,
  unionBounds3d,
  validateTargetWidthMm,
} from "../../core/index.ts";
import type { KnotMesh3d } from "../../core/index.ts";
import { computeKnotMeshTransform, triangleMeshToBufferGeometry } from "./meshConversion.ts";

export interface GlbExportOptions {
  readonly strandColors?: readonly string[];
  readonly defaultStrandColor?: string;
  readonly baseplateColor?: string;
  /** Target physical width along X in millimeters (converted to glTF meters; default `100`). */
  readonly targetWidthMm?: number;
}

const MM_TO_METERS = 0.001;

/** One knot layer of a GLB file. */
export interface GlbBody {
  readonly name: string;
  readonly mesh: KnotMesh3d;
  readonly strandColors?: readonly string[];
  readonly defaultStrandColor?: string;
}

/**
 * Serialize a `KnotMesh3d` to a binary glTF 2.0 `.glb` buffer using Three.js `GLTFExporter`,
 * preserving per-strand colors, baseplate material, and physical meter scaling (`targetWidthMm * 0.001`).
 */
export async function exportKnotMeshToGlb(
  mesh: KnotMesh3d,
  options?: GlbExportOptions,
): Promise<Uint8Array> {
  const { strandColors, defaultStrandColor } = options ?? {};
  return exportBodies([{ name: "", mesh, strandColors, defaultStrandColor }], false, options);
}

/** Like `exportKnotMeshToGlb` for several knots: each is a named group, and they share one scale and centre. */
export async function exportKnotBodiesToGlb(
  bodies: readonly GlbBody[],
  options?: Pick<GlbExportOptions, "baseplateColor" | "targetWidthMm">,
): Promise<Uint8Array> {
  return exportBodies(bodies, true, options);
}

async function exportBodies(
  bodies: readonly GlbBody[],
  grouped: boolean,
  options?: Pick<GlbExportOptions, "baseplateColor" | "targetWidthMm">,
): Promise<Uint8Array> {
  const targetWidthMm = validateTargetWidthMm(options?.targetWidthMm, DEFAULT_STL_TARGET_WIDTH_MM);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  try {
    const root = new THREE.Group();
    root.name = "CeltifierKnot";

    const bounds = unionBounds3d(bodies.map((body) => body.mesh.bounds));
    const transform = computeKnotMeshTransform(bounds, targetWidthMm * MM_TO_METERS);

    for (const { name, mesh, strandColors, defaultStrandColor = "#1e293b" } of bodies) {
      let parent = root;
      if (grouped) {
        parent = new THREE.Group();
        parent.name = name;
        root.add(parent);
      }
      const flatStrandNormals = mesh.options.profile === "flat" || mesh.options.profile === "beveled";

      for (const strand of mesh.strands) {
        const color = strandColors?.[strand.strandIndex] ?? defaultStrandColor;
        const mat = new THREE.MeshStandardMaterial({
          name: `Strand_${strand.strandIndex + 1}`,
          color: new THREE.Color(color),
          roughness: 0.45,
          metalness: 0.08,
        });
        materials.push(mat);

        for (let sIdx = 0; sIdx < strand.shells.length; sIdx++) {
          const shell = strand.shells[sIdx]!;
          if (shell.indices.length === 0) {
            continue;
          }
          const geo = triangleMeshToBufferGeometry(shell, transform, flatStrandNormals);
          geometries.push(geo);
          const child = new THREE.Mesh(geo, mat);
          child.name =
            strand.shells.length > 1
              ? `Strand_${strand.strandIndex + 1}_Rail_${sIdx + 1}`
              : `Strand_${strand.strandIndex + 1}`;
          parent.add(child);
        }
      }

      if (mesh.baseplate && mesh.baseplate.indices.length > 0) {
        const baseMat = new THREE.MeshStandardMaterial({
          name: "Baseplate",
          color: new THREE.Color(options?.baseplateColor ?? BASEPLATE_THEME_COLORS.light),
          roughness: 0.72,
          metalness: 0.05,
        });
        materials.push(baseMat);

        const baseGeo = triangleMeshToBufferGeometry(mesh.baseplate, transform, true);
        geometries.push(baseGeo);
        const baseMesh = new THREE.Mesh(baseGeo, baseMat);
        baseMesh.name = "Baseplate";
        parent.add(baseMesh);
      }
    }

    const exporter = new GLTFExporter();
    const glb = await exporter.parseAsync(root, { binary: true });
    if (!(glb instanceof ArrayBuffer)) {
      throw new Error("GLTFExporter did not return a binary ArrayBuffer");
    }
    return new Uint8Array(glb);
  } finally {
    for (const geo of geometries) {
      geo.dispose();
    }
    for (const mat of materials) {
      mat.dispose();
    }
  }
}
