import type { RibbonParams } from "../curves/index.ts";
import { approxCubicBezierLength, collectFlatParams, evalCubicBezier, widthScaleAt } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { ribbonLayerWidth } from "../style/index.ts";
import type { RibbonLayerRole, RibbonStrokeStyle } from "../style/index.ts";
import { ribbonPoint } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";
import { buildTaperedOutline, isTapered } from "./taperedOutline.ts";

const MAX_FLATTEN_DEPTH = 10;

export interface LayerPaint {
  readonly params: Pick<RibbonParams, "ribbonWidth" | "crossingGap">;
  readonly stroke: RibbonStrokeStyle;
}

/** A flattened rail or bridge, or the curves of a strand or bridge. */
export type LayerPath = { readonly points: readonly RibbonPoint[] } | { readonly segments: readonly CubicBezier[] };

function flattenSegments(segments: readonly CubicBezier[], chordTolerance: number): RibbonPoint[] {
  const points: RibbonPoint[] = [];
  for (const segment of segments) {
    if (approxCubicBezierLength(segment, 4) <= 1e-9) {
      continue;
    }
    const params = points.length === 0 ? [0] : [];
    collectFlatParams(segment, 0, 1, chordTolerance * chordTolerance, MAX_FLATTEN_DEPTH, params);
    for (const t of params) {
      points.push(ribbonPoint(evalCubicBezier(segment, t), segment.taper && widthScaleAt(segment, t)));
    }
  }
  return points;
}

/**
 * Rings that fill one paint layer of a path whose width changes, by the nonzero rule; null when the width is the same
 * all along, so that a plain stroke paints it.
 */
export function buildLayerOutline(
  path: LayerPath,
  closed: boolean,
  role: RibbonLayerRole | "halo",
  { params, stroke }: LayerPaint,
  roundCaps: boolean,
): (readonly Vec2[])[] | null {
  const chordTolerance = Math.max(1e-4, Math.min(0.05, params.ribbonWidth * 0.02));
  if ("segments" in path ? !path.segments.some((s) => s.taper) : !isTapered(path.points)) {
    return null;
  }
  const points = "segments" in path ? flattenSegments(path.segments, chordTolerance) : path.points;
  return buildTaperedOutline(
    points,
    (widthScale) => ribbonLayerWidth(role, stroke, params.ribbonWidth * widthScale, params.crossingGap) / 2,
    { closed, cornerJoin: stroke.cornerJoin, chordTolerance, roundCaps },
  );
}
