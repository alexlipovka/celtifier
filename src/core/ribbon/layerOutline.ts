import type { RibbonParams } from "../curves/index.ts";
import { approxCubicBezierLength, collectFlatParams, evalCubicBezier, widthScaleAt } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { needsDrawnJoin, ribbonLayerWidth } from "../style/index.ts";
import type { EndCapStyle, RibbonLayerRole, RibbonStrokeStyle } from "../style/index.ts";
import { buildEarPatch, hasEar } from "./catsEar.ts";
import { ribbonPoint, withCorner } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";
import { buildTaperedOutline, hasCorner, needsOutline } from "./taperedOutline.ts";

const MAX_FLATTEN_DEPTH = 10;

export interface LayerPaint {
  readonly params: Pick<RibbonParams, "ribbonWidth" | "crossingGap">;
  readonly stroke: RibbonStrokeStyle;
}

/** A flattened rail or bridge, or the curves of a strand or bridge. */
export type LayerPath = { readonly points: readonly RibbonPoint[] } | { readonly segments: readonly CubicBezier[] };

function flattenSegments(allSegments: readonly CubicBezier[], closed: boolean, chordTolerance: number): RibbonPoint[] {
  const segments = allSegments.filter((segment) => approxCubicBezierLength(segment, 4) > 1e-9);
  const points: RibbonPoint[] = [];
  segments.forEach((segment, i) => {
    const params = points.length === 0 ? [0] : [];
    collectFlatParams(segment, 0, 1, chordTolerance * chordTolerance, MAX_FLATTEN_DEPTH, params);
    for (const t of params) {
      points.push(ribbonPoint(evalCubicBezier(segment, t), segment.taper && widthScaleAt(segment, t)));
    }
    points.push(withCorner(points.pop()!, segment, segments[i + 1]));
  });
  if (closed && points.length > 0) {
    points[0] = withCorner(points[0]!, segments.at(-1), segments[0]);
  }
  return points;
}

/** The points of `path`, close enough together for the edges of a ribbon along it to look smooth. */
export function flattenLayer(path: LayerPath, closed: boolean, ribbonWidth: number): readonly RibbonPoint[] {
  return "segments" in path ? flattenSegments(path.segments, closed, chordToleranceFor(ribbonWidth) / 8) : path.points;
}

function chordToleranceFor(ribbonWidth: number): number {
  return Math.max(1e-4, Math.min(0.05, ribbonWidth * 0.02));
}

/**
 * Rings that fill one paint layer of a path by the nonzero rule, where its width changes, it has cat's ears or its
 * corners need a join that strokes lack; null when a plain stroke paints it.
 */
export function buildLayerOutline(
  path: LayerPath,
  closed: boolean,
  role: RibbonLayerRole | "halo",
  { params, stroke }: LayerPaint,
  endCap: EndCapStyle,
): (readonly Vec2[])[] | null {
  const chordTolerance = chordToleranceFor(params.ribbonWidth);
  const isShaped = "segments" in path ? path.segments.some((s) => s.taper || s.ear) : needsOutline(path.points);
  const isJoinDrawn = needsDrawnJoin(stroke.cornerJoin, "points" in path);
  if (!isShaped && !isJoinDrawn) {
    return null;
  }
  const points = flattenLayer(path, closed, params.ribbonWidth);
  if (!isShaped && !hasCorner(points, closed)) {
    return null;
  }
  const halfWidthAt = (widthScale: number): number =>
    ribbonLayerWidth(role, stroke, params.ribbonWidth * widthScale, params.crossingGap) / 2;
  const { cornerJoin, miterLimit } = stroke;
  const outline = buildTaperedOutline(points, halfWidthAt, { closed, cornerJoin, miterLimit, chordTolerance, endCap });
  const ears = "segments" in path ? path.segments.filter(hasEar) : [];
  const patches = ears.map((segment) => buildEarPatch(segment, params.ribbonWidth / 2, halfWidthAt, chordTolerance));
  return [...outline, ...patches.filter((patch) => patch !== null)];
}
