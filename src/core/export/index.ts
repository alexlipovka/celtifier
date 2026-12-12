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
  ProjectLink,
  ProjectVertex,
  ProjectVertexCornerOverride,
  ProjectWidthOverride,
  VertexPair,
} from "./json.ts";
export { DEFAULT_STL_TARGET_WIDTH_MM, exportToBinaryStl } from "./stl.ts";
export type { BinaryStlExportOptions } from "./stl.ts";
export { exportToSvg } from "./svg.ts";
export type { SvgExportOptions } from "./svg.ts";
