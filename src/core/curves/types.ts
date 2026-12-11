import type { CubicBezier } from "../math/index.ts";

export type CornerStyle = "round" | "sharp" | "pike";

export interface RibbonParams {
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly weaveAngleDeg: number;
  readonly tension: number;
  readonly cornerStyle: CornerStyle;
}

export interface StrandCurve {
  readonly strandId: string;
  readonly segments: readonly CubicBezier[];
}
