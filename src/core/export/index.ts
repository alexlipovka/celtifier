export { exportToFabricationSvg, formatFabricationResultToSvg } from "./fabricationSvg.ts";
export type {
  FabricationSvgAppearance,
  FabricationSvgOptions,
  FabricationSvgUnit,
} from "./fabricationSvg.ts";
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
