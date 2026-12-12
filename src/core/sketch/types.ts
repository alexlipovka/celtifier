import type { Vec2 } from "../math/index.ts";
import type { CrossingChirality, EdgeState } from "../mesh/index.ts";

/**
 * One edge of a sketched planar graph, carrying one crossing. Strokes meet only at their ends, and
 * strokes that share a junction hold exactly equal end points. Points in between are bends.
 */
export interface SketchStroke {
  readonly points: readonly Vec2[];
  /** State of the mesh edge that crosses the stroke; `"cross"` when omitted. */
  readonly state?: EdgeState;
  readonly chirality?: CrossingChirality;
}
