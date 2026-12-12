import type { CornerStyle, VertexCornerStyle } from "../curves/types.ts";

export type EdgeState = "cross" | "wall" | "straight";

export type CrossingChirality = "left" | "right";

export function isCrossingChirality(value: unknown): value is CrossingChirality {
  return value === "left" || value === "right";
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
}

export interface Face {
  readonly id: string;
  outerEdge: string;
}
