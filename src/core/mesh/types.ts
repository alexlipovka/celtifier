import type { CornerStyle, VertexCornerStyle } from "../curves/types.ts";

export type EdgeState = "cross" | "wall" | "straight";

export type CrossingChirality = "left" | "right";

export function isCrossingChirality(value: unknown): value is CrossingChirality {
  return value === "left" || value === "right";
}

/** Validate and normalize an optional edge chirality against `state` (`"left"` normalizes to `undefined`). */
export function validateEdgeChirality(
  state: EdgeState,
  chirality: unknown,
  context: string,
): CrossingChirality | undefined {
  if (chirality === undefined) {
    return undefined;
  }
  if (!isCrossingChirality(chirality)) {
    throw new Error(`Invalid crossing chirality "${String(chirality)}" at ${context}; expected "left" or "right"`);
  }
  if (state !== "cross") {
    throw new Error(`${context}.chirality is only allowed when state is "cross" (got "${state}")`);
  }
  return chirality === "right" ? "right" : undefined;
}

export interface Vertex {
  readonly id: string;
  x: number;
  y: number;
  incidentEdge: string | null;
  /** Per-vertex override for incident wall->wall corners. */
  cornerStyle?: VertexCornerStyle;
}

export interface HalfEdge {
  readonly id: string;
  origin: string;
  twin: string;
  next: string;
  prev: string;
  face: string | null;
  edge: string;
}

export interface Edge {
  readonly id: string;
  halfEdge: string;
  state: EdgeState;
  /** Crossing handedness; omitted when `"left"` (default). Only meaningful while `state === "cross"`. */
  chirality?: CrossingChirality;
  /** Per-edge override of the global corner style; only meaningful while the edge acts as a wall. */
  cornerStyle?: CornerStyle;
  /** Set on an interior edge where two welded pieces meet, whatever its `state`. */
  seam?: true;
  /** Set on a boundary edge to sever the strand that bounces there into two free ends. */
  cut?: true;
  /** Id of the cut edge whose free ends this cut edge's are joined to; set on both. */
  link?: string;
}

export interface Face {
  readonly id: string;
  outerEdge: string;
}
