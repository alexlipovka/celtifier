export { HalfEdgeMesh } from "./halfEdgeMesh.ts";
export {
  MAX_WIDTH_SCALE,
  MIN_WIDTH_SCALE,
  isCrossingChirality,
  isEdgeWidthScales,
  isSameTurnPosition,
  isTurnPosition,
  isTurnSide,
  isWidthScale,
  mergeEdgeWidthScales,
  mirrorEdgeWidthScales,
  oppositeTurnSide,
  reverseEdgeWidthScales,
  validateEdgeChirality,
} from "./types.ts";
export type {
  CrossingChirality,
  Edge,
  EdgeQuarter,
  EdgeState,
  EdgeWidthScales,
  Face,
  HalfEdge,
  TurnPosition,
  TurnSide,
  Vertex,
} from "./types.ts";
export { CORNER_TURN_THRESHOLD_DEG, DEFAULT_SUBDIVISION_MAX_FACES, subdivideCatmullClark } from "./subdivideCatmullClark.ts";
export type { CatmullClarkOptions, SubdivisionBoundaryMode } from "./subdivideCatmullClark.ts";
