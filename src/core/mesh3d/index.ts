export { buildKnotMesh3d } from "./buildMesh3d.ts";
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
