import { resolveRibbonParams } from "../curves/index.ts";
import { cubicBezierBounds } from "../math/index.ts";
import type { BoundingBox, CubicBezier, Vec2 } from "../math/index.ts";
import { buildInterlacedRailGeometry } from "../ribbon/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import {
  DEFAULT_MITER_LIMIT,
  planKnotPaint,
  resolveRibbonStrokeStyle,
  resolveStrandColor,
  THEME_INK,
} from "../style/index.ts";
import type { CornerJoin, ProjectStyle, ResolvedTheme, RibbonStrokeStyle } from "../style/index.ts";

export interface SvgExportOptions {
  /** Ink color; overrides `style.inkColor` and the theme ink. */
  readonly strokeColor?: string;
  readonly backgroundColor?: string;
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
  linecap: "round" | "butt",
  cornerJoin: CornerJoin,
): string {
  const classAttr = cls !== null ? `class="${cls}" ` : "";
  const join =
    cornerJoin === "miter"
      ? `stroke-linejoin="miter" stroke-miterlimit="${formatSvgNumber(DEFAULT_MITER_LIMIT)}"`
      : `stroke-linejoin="round"`;
  return `<path ${classAttr}d="${d}" fill="none" stroke="${escapeXmlAttr(layer.color)}" stroke-width="${formatSvgNumber(layer.width)}" stroke-linecap="${linecap}" ${join} />`;
}

function assertFiniteBezier(b: CubicBezier): void {
  const pts = [b.p0, b.p1, b.p2, b.p3];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      throw new Error("Strand or bridge cubic Bezier contains non-finite coordinates");
    }
  }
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
    includeBezier(bridge.inSegment);
    includeBezier(bridge.outSegment);
  }

  return hasCurve ? { minX, minY, maxX, maxY } : null;
}

function closedBezierLoopPath(segments: readonly CubicBezier[]): string {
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
  parts.push("Z");
  return parts.join(" ");
}

function openBridgePath(inSeg: CubicBezier, outSeg: CubicBezier): string {
  return [
    `M ${formatSvgNumber(inSeg.p0.x)} ${formatSvgNumber(inSeg.p0.y)}`,
    `C ${formatSvgNumber(inSeg.p1.x)} ${formatSvgNumber(inSeg.p1.y)} ${formatSvgNumber(inSeg.p2.x)} ${formatSvgNumber(inSeg.p2.y)} ${formatSvgNumber(inSeg.p3.x)} ${formatSvgNumber(inSeg.p3.y)}`,
    `C ${formatSvgNumber(outSeg.p1.x)} ${formatSvgNumber(outSeg.p1.y)} ${formatSvgNumber(outSeg.p2.x)} ${formatSvgNumber(outSeg.p2.y)} ${formatSvgNumber(outSeg.p3.x)} ${formatSvgNumber(outSeg.p3.y)}`,
  ].join(" ");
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

function appendInterlacedSvgBody(
  lines: string[],
  geometry: KnotGeometry,
  strandColors: readonly string[],
  defaultStroke: string,
  haloColor: string,
  stroke: RibbonStrokeStyle,
): void {
  const interlaced = buildInterlacedRailGeometry(geometry, {
    doubleGapRatio: stroke.doubleGapRatio,
    cornerJoin: stroke.cornerJoin,
  });
  const { railWidth, effectiveGap } = interlaced.metrics;
  const colorByStrand = new Map<string, string>();
  geometry.strands.forEach((s, i) => colorByStrand.set(s.strandId, strandColors[i] ?? defaultStroke));

  lines.push('  <g class="strands">');
  geometry.strands.forEach((strand, i) => {
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    const rails = interlaced.railsByStrand.get(strand.strandId);
    if (rails) {
      const layer = { color: strandColors[i] ?? defaultStroke, width: railWidth };
      for (const rail of rails) {
        if (rail.points.length > 0) {
          lines.push(
            `      ${strokePath("ribbon-rail", polylinePath(rail.points, true), layer, "round", stroke.cornerJoin)}`,
          );
        }
      }
    }
    lines.push("    </g>");
  });
  lines.push("  </g>");

  const bridgeItems = interlaced.bridges
    .map((bridge) => ({
      d: polylinePath(bridge.points, false),
      color: colorByStrand.get(bridge.overStrandId) ?? defaultStroke,
    }))
    .filter((item) => item.d.length > 0);

  const haloLayer = { color: haloColor, width: railWidth + 2 * effectiveGap };
  lines.push('  <g class="bridges">');
  for (const item of bridgeItems) {
    lines.push(`    ${strokePath("bridge-halo", item.d, haloLayer, "butt", stroke.cornerJoin)}`);
  }
  for (const item of bridgeItems) {
    lines.push(
      `    ${strokePath("bridge-rail", item.d, { color: item.color, width: railWidth }, "butt", stroke.cornerJoin)}`,
    );
  }
  lines.push("  </g>");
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
    backgroundColor && backgroundColor !== "none" && backgroundColor !== "transparent"
      ? backgroundColor
      : DEFAULT_HALO_COLOR;

  const bounds = computeGeometryBounds(geometry);
  const margin = padding + params.ribbonWidth * 0.5 + params.crossingGap;
  const vbMinX = bounds ? bounds.minX - margin : 0;
  const vbMinY = bounds ? bounds.minY - margin : 0;
  const vbWidth = bounds ? bounds.maxX - bounds.minX + 2 * margin : 2 * padding;
  const vbHeight = bounds ? bounds.maxY - bounds.minY + 2 * margin : 2 * padding;

  const viewBox = `${formatSvgNumber(vbMinX)} ${formatSvgNumber(vbMinY)} ${formatSvgNumber(vbWidth)} ${formatSvgNumber(vbHeight)}`;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${formatSvgNumber(vbWidth)}" height="${formatSvgNumber(vbHeight)}">`,
  ];

  if (backgroundColor !== undefined) {
    lines.push(
      `  <rect x="${formatSvgNumber(vbMinX)}" y="${formatSvgNumber(vbMinY)}" width="${formatSvgNumber(vbWidth)}" height="${formatSvgNumber(vbHeight)}" fill="${escapeXmlAttr(backgroundColor)}" />`,
    );
  }

  const strandColors = geometry.strands.map((_, i) =>
    style !== undefined ? resolveStrandColor(style, i, theme, defaultStroke) : defaultStroke,
  );

  if (stroke.ribbonStyle === "interlaced") {
    appendInterlacedSvgBody(lines, geometry, strandColors, defaultStroke, haloColor, stroke);
    lines.push("</svg>");
    return lines.join("\n");
  }

  const plan = planKnotPaint({
    strandIds: geometry.strands.map((s) => s.strandId),
    bridgeOverStrandIds: geometry.bridges.map((b) => b.overStrandId),
    strandColors,
    ribbonWidth: params.ribbonWidth,
    crossingGap: params.crossingGap,
    stroke,
    inkColor: defaultStroke,
    haloColor,
  });

  lines.push('  <g class="strands">');
  geometry.strands.forEach((strand, i) => {
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    if (strand.segments.length > 0) {
      const d = closedBezierLoopPath(strand.segments);
      for (const layer of plan.strands[i]!) {
        const cls = layer.role === "stroke" ? null : `ribbon-${layer.role}`;
        lines.push(`      ${strokePath(cls, d, layer, "round", stroke.cornerJoin)}`);
      }
    }
    lines.push("    </g>");
  });
  lines.push("  </g>");

  const bridgePaths = geometry.bridges.map((bridge) => openBridgePath(bridge.inSegment, bridge.outSegment));
  lines.push('  <g class="bridges">');
  for (const d of bridgePaths) {
    lines.push(`    ${strokePath("bridge-halo", d, plan.halo, "butt", stroke.cornerJoin)}`);
  }
  bridgePaths.forEach((d, i) => {
    for (const layer of plan.bridges[i]!) {
      lines.push(`    ${strokePath(`bridge-${layer.role}`, d, layer, "butt", stroke.cornerJoin)}`);
    }
  });
  lines.push("  </g>");

  lines.push("</svg>");
  return lines.join("\n");
}
