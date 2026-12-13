export { exportToFabricationSvg, formatFabricationResultToSvg } from "./fabricationSvg.ts";
export type {
  FabricationSvgAppearance,
  FabricationSvgOptions,
  FabricationSvgUnit,
} from "./fabricationSvg.ts";
export {
  PROJECT_SCHEMA_VERSION,
  deserializeProject,
  findTurnHalfEdge,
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
  ProjectTurnPosition,
  ProjectVertex,
  ProjectVertexCornerOverride,
  ProjectWidthOverride,
  VertexPair,
} from "./json.ts";
export { DEFAULT_STL_TARGET_WIDTH_MM, exportToBinaryStl } from "./stl.ts";
export type { BinaryStlExportOptions } from "./stl.ts";
export { exportToSvg } from "./svg.ts";
export type { SvgExportOptions } from "./svg.ts";
export { combineSvgLayers } from "./svgLayers.ts";
export type { CombineSvgOptions, SvgLayer } from "./svgLayers.ts";
