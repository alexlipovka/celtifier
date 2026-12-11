import type { KnotTopology } from "../knot/index.ts";
import type { RibbonStrokeStyle } from "../style/index.ts";

export type ExtrusionProfile = "flat" | "beveled" | "dome" | "tube";
export type BaseplateMode = "none" | "silhouette" | "rectangle" | "circle";
export type MeshQuality = "draft" | "standard" | "fine";

export interface BoundingBox3d {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface TriangleMesh {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly bounds: BoundingBox3d;
}

export interface StrandMesh3d {
  readonly strandId: string;
  readonly strandIndex: number;
  readonly shells: readonly TriangleMesh[];
}

export interface Extrusion3dOptions {
  readonly profile?: ExtrusionProfile;
  readonly thickness?: number;
  readonly weaveHeight?: number;
  readonly baseplate?: BaseplateMode;
  readonly baseplateThickness?: number;
  readonly baseplateMargin?: number;
  readonly quality?: MeshQuality;
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  readonly topology?: KnotTopology;
}

export interface ResolvedExtrusion3dOptions {
  readonly profile: ExtrusionProfile;
  readonly thickness: number;
  readonly weaveHeight: number;
  readonly baseplate: BaseplateMode;
  readonly baseplateThickness: number;
  readonly baseplateMargin: number;
  readonly quality: MeshQuality;
  readonly ribbonStroke: RibbonStrokeStyle;
}

export interface KnotMesh3d {
  readonly options: ResolvedExtrusion3dOptions;
  readonly strands: readonly StrandMesh3d[];
  readonly baseplate: TriangleMesh | null;
  readonly bounds: BoundingBox3d | null;
}
