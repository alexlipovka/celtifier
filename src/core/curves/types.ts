import type { CubicBezier } from "../math/index.ts";

export type CornerStyle = "round" | "sharp" | "pike" | "pinched" | "arc";
export type VertexCornerStyle = "round" | "sharp" | "pike" | "pinched" | "bevel" | "catsEar";
export type VertexCornerSetting = "inherit" | VertexCornerStyle;
export type StrandStyle = "curved" | "straight";
export type CrossingAngleMode = "auto" | "manual";

export interface RibbonParams {
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly weaveAngleDeg: number;
  readonly tension: number;
  readonly cornerStyle: CornerStyle;
  readonly vertexCornerStyle: VertexCornerSetting;
  /** How far the tips of cat's ears reach from the round outline toward their vertex, in [0, 1]. */
  readonly earReach: number;
  /** How far crossing tangents bend from the fixed weave angle toward the strand's own flow, in [0, 1]. */
  readonly smoothing: number;
  /** "straight" gives a step two straight runs meeting at one bend where they fit, and leaves it curved where not. */
  readonly strandStyle: StrandStyle;
  /** Straight strands only: "auto" aims crossings at the neighbouring ones, "manual" uses the weave angle and smoothing. */
  readonly crossingAngleMode: CrossingAngleMode;
}

export interface StrandCurve {
  readonly strandId: string;
  readonly closed: boolean;
  readonly segments: readonly CubicBezier[];
  readonly stepEndSegmentIndices?: readonly number[];
}
