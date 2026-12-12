export { HalfEdgeMesh } from "./halfEdgeMesh.ts";
export { isCrossingChirality, validateEdgeChirality } from "./types.ts";
export type { CrossingChirality, Edge, EdgeState, Face, HalfEdge, Vertex } from "./types.ts";
export { CORNER_TURN_THRESHOLD_DEG, DEFAULT_SUBDIVISION_MAX_FACES, subdivideCatmullClark } from "./subdivideCatmullClark.ts";
export type { CatmullClarkOptions, SubdivisionBoundaryMode } from "./subdivideCatmullClark.ts";
