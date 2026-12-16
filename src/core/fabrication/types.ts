import type { KnotTopology } from "../knot/index.ts";
import type { BoundingBox, Vec2 } from "../math/index.ts";
import type { CornerJoin, RibbonStrokeStyle } from "../style/index.ts";

export type { CornerJoin };

export interface FabricationPolygon {
  /** Outer contour ordered counter-clockwise (positive signed area). */
  readonly outer: readonly Vec2[];
  /** Hole contours ordered clockwise (negative signed area). */
  readonly holes: readonly (readonly Vec2[])[];
}

export type FabricationLayerRole = "solid" | "rails" | "outline" | "fill";

export interface FabricationContourLayer {
  readonly role: FabricationLayerRole;
  readonly polygons: readonly FabricationPolygon[];
}

export interface StrandFabricationResult {
  readonly strandId: string;
  readonly strandIndex: number;
  /** Non-overlapping filled polygon layers (`solid`, `rails`, or `outline` + `fill`). */
  readonly layers: readonly FabricationContourLayer[];
  /** Deduplicated closed boundary loops for hairline laser cutting (outer CCW / hole CW). */
  readonly hairlineLoops: readonly (readonly Vec2[])[];
}

export interface FabricationOptions {
  /** Chord-error tolerance for adaptive cubic Bezier flattening (world units, default `0.05`). */
  readonly chordTolerance?: number;
  /** Corner join style for ribbon offsetting (default: that of `ribbonStroke`). */
  readonly cornerJoin?: CornerJoin;
  /** Miter limit of the `"miter"`, `"miter-clip"` and `"arcs"` joins (default: that of `ribbonStroke`). */
  readonly miterLimit?: number;
  /** Ribbon stroke style (`solid` | `outlined` | `double` | `interlaced`). */
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  /** When `true`, union all strands into a single merged silhouette (default `false`). */
  readonly mergeSilhouette?: boolean;
  /** Optional precomputed knot topology for O(1) crossing step lookups. */
  readonly topology?: KnotTopology;
}

export interface ResolvedFabricationOptions {
  readonly chordTolerance: number;
  readonly cornerJoin: CornerJoin;
  readonly miterLimit: number;
  readonly ribbonStroke: RibbonStrokeStyle;
  readonly mergeSilhouette: boolean;
}

export interface KnotFabricationResult {
  readonly options: ResolvedFabricationOptions;
  readonly strands: readonly StrandFabricationResult[];
  readonly bounds: BoundingBox | null;
}

export type FabricationSilhouetteOptions = Pick<
  FabricationOptions,
  "chordTolerance" | "cornerJoin" | "miterLimit" | "ribbonStroke"
>;
