import type { RibbonParams, StrandCurve } from "../curves/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";

export interface CrossingBridge {
  readonly edgeId: string;
  readonly crossingPoint: Vec2;
  readonly overStrandId: string;
  readonly underStrandId: string;
  readonly inSegment: CubicBezier;
  readonly outSegment: CubicBezier;
  /** Runs before `inSegment` and after `outSegment`, when the bridge reaches past a bend in the over-strand. */
  readonly leadSegment?: CubicBezier;
  readonly trailSegment?: CubicBezier;
}

export interface KnotGeometry {
  readonly params: RibbonParams;
  readonly strands: readonly StrandCurve[];
  readonly bridges: readonly CrossingBridge[];
}
