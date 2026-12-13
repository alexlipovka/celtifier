export { buildKnotMesh3d } from "./buildMesh3d.ts";
export {
  BASEPLATE_THEME_COLORS,
  DEFAULT_MESH_TARGET_WIDTH_MM,
  computeMesh3dCenterAndScale,
  validateTargetWidthMm,
  unionBounds3d,
} from "./exportHelpers.ts";
export type { MeshCenterAndScale3d } from "./exportHelpers.ts";
export { computeTriangleMeshSignedVolume } from "./sweep.ts";
export {
  BASEPLATE_MODES,
  DEFAULT_EXTRUSION_3D_OPTIONS,
  EXTRUSION_PROFILES,
  MESH_QUALITIES,
  isBaseplateMode,
  isExtrusionProfile,
  isMeshQuality,
  resolveExtrusion3dOptions,
  sanitizeExtrusion3dOptions,
} from "./params.ts";
export type {
  BaseplateMode,
  BoundingBox3d,
  Extrusion3dOptions,
  ExtrusionProfile,
  KnotMesh3d,
  MeshQuality,
  ResolvedExtrusion3dOptions,
  StrandMesh3d,
  TriangleMesh,
} from "./types.ts";
