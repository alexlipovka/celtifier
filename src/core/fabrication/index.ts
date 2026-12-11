export {
  buildKnotFabricationOutlines,
  buildKnotSilhouettePolygons,
} from "./buildFabrication.ts";
export { flattenBezierSegments, flattenCubicBezier, flattenStrandCurve } from "./flatten.ts";
export {
  CORNER_JOINS,
  DEFAULT_FABRICATION_CHORD_TOLERANCE,
  DEFAULT_FABRICATION_MITER_LIMIT,
  DEFAULT_FABRICATION_OPTIONS,
  isCornerJoin,
  resolveFabricationOptions,
} from "./params.ts";
export type {
  CornerJoin,
  FabricationContourLayer,
  FabricationLayerRole,
  FabricationOptions,
  FabricationPolygon,
  FabricationSilhouetteOptions,
  KnotFabricationResult,
  ResolvedFabricationOptions,
  StrandFabricationResult,
} from "./types.ts";
