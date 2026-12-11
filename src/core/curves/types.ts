import type { CubicBezier } from "../math/index.ts";

export type CornerStyle = "round" | "sharp" | "pike" | "pinched" | "arc";
export type VertexCornerStyle = "round" | "sharp" | "pike" | "pinched" | "bevel";
export type VertexCornerSetting = "inherit" | VertexCornerStyle;

export interface RibbonParams {
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly weaveAngleDeg: number;
  readonly tension: number;
  readonly cornerStyle: CornerStyle;
  readonly vertexCornerStyle: VertexCornerSetting;
}

export interface StrandCurve {
  readonly strandId: string;
  readonly segments: readonly CubicBezier[];
  readonly stepEndSegmentIndices?: readonly number[];
}
