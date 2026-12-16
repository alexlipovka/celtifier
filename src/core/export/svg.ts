import { resolveRibbonParams, trimStrandCurveEnds } from "../curves/index.ts";
import { cubicBezierBounds } from "../math/index.ts";
import type { BoundingBox, CubicBezier, Vec2 } from "../math/index.ts";
import { bridgeSegments, buildInterlacedRailGeometry, buildLayerOutline, earTip, flattenLayer, hasEar, maxWidthScale } from "../ribbon/index.ts";
import type { KnotGeometry, LayerPath } from "../ribbon/index.ts";
import {
  LINE_CAPS,
  plainLineJoin,
  planKnotPaint,
  resolveRibbonStrokeStyle,
  resolveStrandColor,
  THEME_INK,
} from "../style/index.ts";
import type { EndCapStyle, ProjectStyle, ResolvedTheme, RibbonLayerRole, RibbonStrokeStyle } from "../style/index.ts";

export interface SvgExportOptions {
  /** Ink color; overrides `style.inkColor` and the theme ink. */
  readonly strokeColor?: string;
  readonly backgroundColor?: string;
  /** Colour of the gap round an over strand; by default the background, or white without one. */
  readonly haloColor?: string;
  readonly padding?: number;
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  /** Resolves strand colors from color mode, palette and per-strand overrides. */
  readonly style?: ProjectStyle;
  /** Theme used for theme-adaptive palettes and the default ink; defaults to `"light"`. */
  readonly theme?: ResolvedTheme;
}

import { escapeXmlAttr, formatSvgNumber, validateSvgPadding } from "./svgShared.ts";


const DEFAULT_HALO_COLOR = "#ffffff";

function strokePath(
  cls: string | null,
  d: string,
  layer: { readonly color: string; readonly width: number },
  endCap: EndCapStyle,
  { cornerJoin, miterLimit }: RibbonStrokeStyle,
): string {
  const classAttr = cls !== null ? `class="${cls}" ` : "";
  const linejoin = plainLineJoin(cornerJoin);
  const limit = linejoin === "miter" ? ` stroke-miterlimit="${formatSvgNumber(miterLimit)}"` : "";
  return `<path ${classAttr}d="${d}" fill="none" stroke="${escapeXmlAttr(layer.color)}" stroke-width="${formatSvgNumber(layer.width)}" stroke-linecap="${LINE_CAPS[endCap]}" stroke-linejoin="${linejoin}"${limit} />`;
}

function fillPath(cls: string | null, rings: readonly (readonly Vec2[])[], color: string): string {
  const classAttr = cls !== null ? `class="${cls}" ` : "";
  const d = rings.map((ring) => polylinePath(ring, true)).join(" ");
  return `<path ${classAttr}d="${d}" fill="${escapeXmlAttr(color)}" fill-rule="nonzero" stroke="none" />`;
}

function assertFiniteBezier(b: CubicBezier): void {
  const pts = [b.p0, b.p1, b.p2, b.p3];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      throw new Error("Strand or bridge cubic Bezier contains non-finite coordinates");
    }
  }
}

/** Bounds of `points`, inside out and infinite when there are none. */
function computePointBounds(points: readonly Vec2[]): BoundingBox {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function computeGeometryBounds(geometry: KnotGeometry): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasCurve = false;

  const includeBezier = (seg: CubicBezier): void => {
    assertFiniteBezier(seg);
    const b = cubicBezierBounds(seg);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
    hasCurve = true;
  };

  for (const strand of geometry.strands) {
    for (const seg of strand.segments) {
      includeBezier(seg);
    }
  }
  for (const bridge of geometry.bridges) {
    bridgeSegments(bridge).forEach(includeBezier);
  }

  return hasCurve ? { minX, minY, maxX, maxY } : null;
}

function bezierPath(segments: readonly CubicBezier[]): string {
  const first = segments[0];
  if (!first) {
    return "";
  }
  const parts: string[] = [`M ${formatSvgNumber(first.p0.x)} ${formatSvgNumber(first.p0.y)}`];
  for (const seg of segments) {
    parts.push(
      `C ${formatSvgNumber(seg.p1.x)} ${formatSvgNumber(seg.p1.y)} ${formatSvgNumber(seg.p2.x)} ${formatSvgNumber(seg.p2.y)} ${formatSvgNumber(seg.p3.x)} ${formatSvgNumber(seg.p3.y)}`,
    );
  }
  return parts.join(" ");
}

function polylinePath(points: readonly Vec2[], closed: boolean): string {
  const first = points[0];
  if (!first) {
    return "";
  }
  const parts: string[] = [`M ${formatSvgNumber(first.x)} ${formatSvgNumber(first.y)}`];
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    parts.push(`L ${formatSvgNumber(p.x)} ${formatSvgNumber(p.y)}`);
  }
  if (closed) {
    parts.push("Z");
  }
  return parts.join(" ");
}

/**
 * Serialize `KnotGeometry` to a standalone, editor-chrome-free SVG document string
 * with a tight computed viewBox, grouped strand paths, and two-pass crossing bridges.
 */
export function exportToSvg(geometry: KnotGeometry, options?: SvgExportOptions): string {
  const params = resolveRibbonParams(geometry.params);
  const padding = validateSvgPadding(options?.padding);

  const stroke = resolveRibbonStrokeStyle(options?.ribbonStroke);
  const theme = options?.theme ?? "light";
  const style = options?.style;
  const defaultStroke = options?.strokeColor ?? style?.inkColor ?? THEME_INK[theme];
  const backgroundColor = options?.backgroundColor;
  const haloColor =
    options?.haloColor ??
    (backgroundColor && backgroundColor !== "none" && backgroundColor !== "transparent"
      ? backgroundColor
      : DEFAULT_HALO_COLOR);

  const bounds = computeGeometryBounds(geometry);
  const widestScale = maxWidthScale(geometry);
  const hasSquareEnds = stroke.endCap === "square" && geometry.strands.some((strand) => !strand.closed);
  const endReach = hasSquareEnds ? Math.SQRT1_2 : 0.5;
  const margin = padding + params.ribbonWidth * widestScale * endReach + params.crossingGap;
  const tips = geometry.strands.flatMap(({ segments }) =>
    segments.filter(hasEar).map((segment) => earTip(segment, params.ribbonWidth / 2)),
  );
  const outlines: (readonly Vec2[])[] = [];
  const lines: string[] = [];

  const strandColors = geometry.strands.map((_, i) =>
    style !== undefined ? resolveStrandColor(style, i, theme, defaultStroke) : defaultStroke,
  );

  const interlaced =
    stroke.ribbonStyle === "interlaced"
      ? buildInterlacedRailGeometry(geometry, {
          doubleGapRatio: stroke.doubleGapRatio,
          cornerJoin: stroke.cornerJoin,
          miterLimit: stroke.miterLimit,
        })
      : null;

  const plan = planKnotPaint({
    strandIds: geometry.strands.map((s) => s.strandId),
    bridgeOverStrandIds: (interlaced ?? geometry).bridges.map((b) => b.overStrandId),
    strandColors,
    ribbonWidth: params.ribbonWidth,
    maxWidthScale: widestScale,
    crossingGap: params.crossingGap,
    stroke,
    inkColor: defaultStroke,
    haloColor,
  });

  /** One layer of a path, or null where the ribbon is too narrow for it. */
  const paintLayer = (
    cls: string | null,
    path: LayerPath,
    closed: boolean,
    layer: { readonly role: RibbonLayerRole | "halo"; readonly color: string; readonly width: number },
    endCap: EndCapStyle,
  ): string | null => {
    const rings = buildLayerOutline(path, closed, layer.role, { params, stroke }, endCap);
    if (rings !== null) {
      outlines.push(...rings);
      return fillPath(cls, rings, layer.color);
    }
    if (layer.width <= 0) {
      return null;
    }
    if (stroke.cornerJoin === "miter") {
      // Only a flattened path gets an outline for this join, which is needed here to make room for the tips.
      const points = flattenLayer(path, closed, params.ribbonWidth);
      outlines.push(...(buildLayerOutline({ points }, closed, layer.role, { params, stroke }, endCap) ?? []));
    }
    const d = "points" in path ? polylinePath(path.points, closed) : `${bezierPath(path.segments)}${closed ? " Z" : ""}`;
    return strokePath(cls, d, layer, endCap, stroke);
  };

  lines.push('  <g class="strands">');
  geometry.strands.forEach((strand, i) => {
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    const endCap = strand.closed ? "round" : stroke.endCap;
    const paths: LayerPath[] = interlaced ? [...interlaced.railsByStrand.get(strand.strandId)!] : [strand];
    for (const path of paths.filter((p) => ("points" in p ? p.points : p.segments).length > 0)) {
      for (const layer of plan.strands[i]!) {
        let layerPath = path;
        if (!interlaced && !strand.closed && layer.role === "fill" && stroke.endCap === "flat") {
          const trimmed = trimStrandCurveEnds(strand, stroke.outlineWidth);
          if (!trimmed || trimmed.segments.length === 0) {
            continue;
          }
          layerPath = trimmed;
        }
        const cls = layer.role === "stroke" ? null : `ribbon-${layer.role}`;
        const painted = paintLayer(cls, layerPath, strand.closed, layer, endCap);
        if (painted !== null) {
          lines.push(`      ${painted}`);
        }
      }
    }
    lines.push("    </g>");
  });
  lines.push("  </g>");

  const bridgePaths: LayerPath[] = interlaced
    ? [...interlaced.bridges]
    : geometry.bridges.map((bridge) => ({ segments: bridgeSegments(bridge) }));
  lines.push('  <g class="bridges">');
  for (const path of bridgePaths) {
    lines.push(`    ${paintLayer("bridge-halo", path, false, { ...plan.halo, role: "halo" }, "flat")}`);
  }
  bridgePaths.forEach((path, i) => {
    for (const layer of plan.bridges[i]!) {
      const painted = paintLayer(`bridge-${layer.role}`, path, false, layer, "flat");
      if (painted !== null) {
        lines.push(`    ${painted}`);
      }
    }
  });
  lines.push("  </g>");

  const drawn = computePointBounds([...tips, ...outlines.flat()]);
  const vbMinX = bounds ? Math.min(bounds.minX - margin, drawn.minX - padding) : 0;
  const vbMinY = bounds ? Math.min(bounds.minY - margin, drawn.minY - padding) : 0;
  const vbWidth = bounds ? Math.max(bounds.maxX + margin, drawn.maxX + padding) - vbMinX : 2 * padding;
  const vbHeight = bounds ? Math.max(bounds.maxY + margin, drawn.maxY + padding) - vbMinY : 2 * padding;

  const viewBox = `${formatSvgNumber(vbMinX)} ${formatSvgNumber(vbMinY)} ${formatSvgNumber(vbWidth)} ${formatSvgNumber(vbHeight)}`;
  const header: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${formatSvgNumber(vbWidth)}" height="${formatSvgNumber(vbHeight)}">`,
  ];

  if (backgroundColor !== undefined) {
    header.push(
      `  <rect x="${formatSvgNumber(vbMinX)}" y="${formatSvgNumber(vbMinY)}" width="${formatSvgNumber(vbWidth)}" height="${formatSvgNumber(vbHeight)}" fill="${escapeXmlAttr(backgroundColor)}" />`,
    );
  }

  return [...header, ...lines, "</svg>"].join("\n");
}
