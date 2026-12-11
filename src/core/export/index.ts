export {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  meshToProjectData,
  projectDataToMesh,
  sameVertexPair,
  serializeProject,
  vertexPairKey,
} from "./json.ts";
export type {
  ProjectAppearance,
  ProjectCornerOverride,
  ProjectData,
  ProjectEdgeState,
  ProjectFace,
  ProjectGeneratorMetadata,
  ProjectVertex,
  VertexPair,
} from "./json.ts";
export { exportToSvg } from "./svg.ts";
export type { SvgExportOptions } from "./svg.ts";
