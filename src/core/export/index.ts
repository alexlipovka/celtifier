export {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
} from "./json.ts";
export type {
  ProjectAppearance,
  ProjectCornerOverride,
  ProjectData,
  ProjectEdgeState,
  ProjectFace,
  ProjectGeneratorMetadata,
  ProjectVertex,
} from "./json.ts";
export { exportToSvg } from "./svg.ts";
export type { SvgExportOptions } from "./svg.ts";
