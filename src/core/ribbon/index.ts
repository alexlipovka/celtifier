export { buildCrossingBridges } from "./buildCrossingBridges.ts";
export { buildKnotGeometry } from "./buildKnotGeometry.ts";
export {
  bridgeSegments,
  findBestJunctionSegmentIndex,
  resolveBridgeSegmentIndices,
  stepCount,
  stepSegmentRange,
} from "./crossingLookup.ts";
export type { BridgeSegmentIndices } from "./crossingLookup.ts";
export { buildEarLine, buildEarPatch, hasEar, sampleEar } from "./catsEar.ts";
export type { EarLine, EarSegment } from "./catsEar.ts";
export { cutFolds } from "./cutFolds.ts";
export { buildInterlacedRailGeometry } from "./interlacedRails.ts";
export type {
  InterlacedKnotGeometry,
  InterlacedRailBridge,
  InterlacedRailCurve,
  InterlacedRailOptions,
  InterlacedRailSubCrossing,
  RailSide,
} from "./interlacedRails.ts";
export { pointAtArcLen, sampleArcRange, wrapArcLen } from "./railSampling.ts";
export type { ArcLengthLoop, ArcSample } from "./railSampling.ts";
export { findLinkOverlaps } from "./linkOverlaps.ts";
export type { LinkOverlap } from "./linkOverlaps.ts";
export { fitRibbonWidth } from "./fitRibbonWidth.ts";
export type { FitRibbonWidthOptions, FitRibbonWidthResult, RibbonPinch } from "./fitRibbonWidth.ts";
export type { CrossingBridge, KnotGeometry } from "./types.ts";
