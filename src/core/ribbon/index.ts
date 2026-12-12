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
export type { CrossingBridge, KnotGeometry } from "./types.ts";
