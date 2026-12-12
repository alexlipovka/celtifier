export { buildCrossingBridges } from "./buildCrossingBridges.ts";
export { buildKnotGeometry } from "./buildKnotGeometry.ts";
export {
  findBestJunctionSegmentIndex,
  resolveBridgeSegmentIndices,
} from "./crossingLookup.ts";
export type { BridgeSegmentIndices } from "./crossingLookup.ts";
export { buildInterlacedRailGeometry, computeRailMetrics } from "./interlacedRails.ts";
export type {
  InterlacedKnotGeometry,
  InterlacedRailBridge,
  InterlacedRailCurve,
  InterlacedRailOptions,
  InterlacedRailSubCrossing,
  RailMetrics,
  RailSide,
} from "./interlacedRails.ts";
export { pointAtArcLen, sampleArcRange, wrapArcLen } from "./railSampling.ts";
export type { ArcLengthLoop, ArcSample } from "./railSampling.ts";
export { fitRibbonWidth } from "./fitRibbonWidth.ts";
export type { FitRibbonWidthOptions, FitRibbonWidthResult, RibbonPinch } from "./fitRibbonWidth.ts";
export type { CrossingBridge, KnotGeometry } from "./types.ts";
