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
  /** Ribbon width scales around the edge, whatever its `state`; omitted when all are 1. */
  widthScales?: EdgeWidthScales;
  /** Moved turns by side: `left` is the side of `halfEdge`, `right` that of its twin. Only while the edge is an uncut wall. */
  turnPositions?: { left?: TurnPosition; right?: TurnPosition };
}

/**
 * Where a strand turns on one side of a wall, in edge lengths from the middle of the edge. `along` is positive in the
 * direction of that side's half-edge, `inward` is positive into its face.
 */
export interface TurnPosition {
  readonly along: number;
  readonly inward: number;
}

/** A side of an edge `[a, b]`: `"left"` is the face of the half-edge from `a` to `b`, `"right"` that of its twin. */
export type TurnSide = "left" | "right";

export function isTurnSide(value: unknown): value is TurnSide {
  return value === "left" || value === "right";
}

export function oppositeTurnSide(side: TurnSide): TurnSide {
  return side === "left" ? "right" : "left";
}

export function isSameTurnPosition(a: TurnPosition | undefined, b: TurnPosition | undefined): boolean {
  return a?.along === b?.along && a?.inward === b?.inward;
}

export function isTurnPosition(value: unknown): value is TurnPosition {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { along, inward } = value as Record<string, unknown>;
  return Number.isFinite(along) && Number.isFinite(inward);
}

/**
 * Width scales of the four quarters of an edge `[a, b]`: left of `a -> b` near `a` and near `b`, then right of it near
 * `a` and near `b`. Every strand passing the edge covers two quarters, whichever state pairs them up.
 */
export type EdgeWidthScales = readonly [number, number, number, number];

export type EdgeQuarter = 0 | 1 | 2 | 3;

export const MIN_WIDTH_SCALE = 0.25;
export const MAX_WIDTH_SCALE = 3;

export function isWidthScale(value: unknown): value is number {
  return typeof value === "number" && value >= MIN_WIDTH_SCALE && value <= MAX_WIDTH_SCALE;
}

export function isEdgeWidthScales(value: unknown): value is EdgeWidthScales {
  return Array.isArray(value) && value.length === 4 && value.every(isWidthScale);
}

/** The scales of `[a, b]` listed for the same edge as `[b, a]`. */
export function reverseEdgeWidthScales([leftA, leftB, rightA, rightB]: EdgeWidthScales): EdgeWidthScales {
  return [rightB, rightA, leftB, leftA];
}

/** `first` with the scales of `second` on the quarters it leaves at 1. */
export function mergeEdgeWidthScales(first: EdgeWidthScales, second: EdgeWidthScales): EdgeWidthScales {
  const merged = (quarter: EdgeQuarter): number => (first[quarter] === 1 ? second[quarter] : first[quarter]);
  return [merged(0), merged(1), merged(2), merged(3)];
}

/** The scales of an edge whose left and right sides have traded places. */
export function mirrorEdgeWidthScales([leftA, leftB, rightA, rightB]: EdgeWidthScales): EdgeWidthScales {
  return [rightA, rightB, leftA, leftB];
}

export interface Face {
  readonly id: string;
  outerEdge: string;
}
