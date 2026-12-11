import { resolveRibbonParams } from "../curves/index.ts";
import { cubicBezierBounds } from "../math/index.ts";
import type { BoundingBox, CubicBezier } from "../math/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import { resolveRibbonStrokeStyle, resolveStrandColor, THEME_INK } from "../style/index.ts";
import type { ProjectStyle, ResolvedTheme, RibbonStrokeStyle } from "../style/index.ts";

export interface SvgExportOptions {
  /** Ink color; overrides `style.inkColor` and the theme ink. */
  readonly strokeColor?: string;
  readonly backgroundColor?: string;
  readonly padding?: number;
  /** Explicit cycled strand colors; ignored when `style` is given. */
  readonly strandColors?: readonly string[];
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  /** Resolves strand colors from color mode, palette and per-strand overrides. */
  readonly style?: ProjectStyle;
  /** Theme used for theme-adaptive palettes and the default ink; defaults to `"light"`. */
  readonly theme?: ResolvedTheme;
}

const DEFAULT_HALO_COLOR = "#ffffff";

type LayerRole = "stroke" | "outline" | "fill" | "rails" | "slit";

interface StrokeLayer {
  readonly role: LayerRole;
  readonly color: string;
  readonly width: number;
}

/** Concentric stroke layers, outermost first; the outermost always spans exactly `ribbonWidth`. */
function ribbonLayers(
  stroke: RibbonStrokeStyle,
  ribbonWidth: number,
  strandColor: string,
  inkColor: string,
  haloColor: string,
): StrokeLayer[] {
  if (stroke.ribbonStyle === "double") {
    return [
      { role: "rails", color: strandColor, width: ribbonWidth },
      { role: "slit", color: haloColor, width: ribbonWidth * stroke.doubleGapRatio },
    ];
  }
  if (stroke.ribbonStyle === "outlined") {
    const outlineColor = stroke.outlineColor ?? inkColor;
    const layers: StrokeLayer[] = [{ role: "outline", color: outlineColor, width: ribbonWidth }];
    const innerWidth = ribbonWidth - 2 * stroke.outlineWidth;
    if (innerWidth > 0) {
      // A fill matching its outline would erase the border, so hollow it out instead.
      const fillColor = strandColor === outlineColor ? haloColor : strandColor;
      layers.push({ role: "fill", color: fillColor, width: innerWidth });
    }
    return layers;
  }
  return [{ role: "stroke", color: strandColor, width: ribbonWidth }];
}

function strokePath(
  cls: string | null,
  d: string,
  layer: StrokeLayer,
  linecap: "round" | "butt",
): string {
  const classAttr = cls !== null ? `class="${cls}" ` : "";
  return `<path ${classAttr}d="${d}" fill="none" stroke="${escapeXmlAttr(layer.color)}" stroke-width="${formatNumber(layer.width)}" stroke-linecap="${linecap}" stroke-linejoin="round" />`;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) {
    throw new Error(`Non-finite numeric value in SVG export: ${String(n)}`);
  }
  if (Math.abs(n) < 1e-12) {
    return "0";
  }
  return String(Number(n.toPrecision(10)));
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
  const parts: string[] = [`M ${formatNumber(first.p0.x)} ${formatNumber(first.p0.y)}`];
  for (const seg of segments) {
    parts.push(
      `C ${formatNumber(seg.p1.x)} ${formatNumber(seg.p1.y)} ${formatNumber(seg.p2.x)} ${formatNumber(seg.p2.y)} ${formatNumber(seg.p3.x)} ${formatNumber(seg.p3.y)}`,
    );
  }
  parts.push("Z");
  return parts.join(" ");
}

function openBridgePath(inSeg: CubicBezier, outSeg: CubicBezier): string {
  return [
    `M ${formatNumber(inSeg.p0.x)} ${formatNumber(inSeg.p0.y)}`,
    `C ${formatNumber(inSeg.p1.x)} ${formatNumber(inSeg.p1.y)} ${formatNumber(inSeg.p2.x)} ${formatNumber(inSeg.p2.y)} ${formatNumber(inSeg.p3.x)} ${formatNumber(inSeg.p3.y)}`,
    `C ${formatNumber(outSeg.p1.x)} ${formatNumber(outSeg.p1.y)} ${formatNumber(outSeg.p2.x)} ${formatNumber(outSeg.p2.y)} ${formatNumber(outSeg.p3.x)} ${formatNumber(outSeg.p3.y)}`,
  ].join(" ");
}

/**
 * Serialize `KnotGeometry` to a standalone, editor-chrome-free SVG document string
 * with a tight computed viewBox, grouped strand paths, and two-pass crossing bridges.
 */
export function exportToSvg(geometry: KnotGeometry, options?: SvgExportOptions): string {
  const params = resolveRibbonParams(geometry.params);
  const padding = options?.padding ?? 0;
  if (typeof padding !== "number" || !Number.isFinite(padding) || padding < 0) {
    throw new Error(`padding must be a finite number >= 0, received ${String(padding)}`);
  }

  const stroke = resolveRibbonStrokeStyle(options?.ribbonStroke);
  const theme = options?.theme ?? "light";
  const style = options?.style;
  const defaultStroke = options?.strokeColor ?? style?.inkColor ?? THEME_INK[theme];
  const strandColors = options?.strandColors;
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

  const viewBox = `${formatNumber(vbMinX)} ${formatNumber(vbMinY)} ${formatNumber(vbWidth)} ${formatNumber(vbHeight)}`;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${formatNumber(vbWidth)}" height="${formatNumber(vbHeight)}">`,
  ];

  if (backgroundColor !== undefined) {
    lines.push(
      `  <rect x="${formatNumber(vbMinX)}" y="${formatNumber(vbMinY)}" width="${formatNumber(vbWidth)}" height="${formatNumber(vbHeight)}" fill="${escapeXmlAttr(backgroundColor)}" />`,
    );
  }

  const strandColorById = new Map<string, string>();
  lines.push('  <g class="strands">');
  for (let i = 0; i < geometry.strands.length; i++) {
    const strand = geometry.strands[i]!;
    let color = defaultStroke;
    if (style !== undefined) {
      color = resolveStrandColor(style, i, theme, defaultStroke);
    } else if (strandColors && strandColors.length > 0) {
      color = strandColors[i % strandColors.length] ?? defaultStroke;
    }
    strandColorById.set(strand.strandId, color);
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    if (strand.segments.length > 0) {
      const d = closedBezierLoopPath(strand.segments);
      for (const layer of ribbonLayers(stroke, params.ribbonWidth, color, defaultStroke, haloColor)) {
        const cls = layer.role === "stroke" ? null : `ribbon-${layer.role}`;
        lines.push(`      ${strokePath(cls, d, layer, "round")}`);
      }
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");

  const haloWidth = params.ribbonWidth + 2 * params.crossingGap;
  const bridgePaths = geometry.bridges.map((bridge) => ({
    bridge,
    d: openBridgePath(bridge.inSegment, bridge.outSegment),
  }));
  lines.push('  <g class="bridges">');
  for (const { d } of bridgePaths) {
    lines.push(
      `    <path class="bridge-halo" d="${d}" fill="none" stroke="${escapeXmlAttr(haloColor)}" stroke-width="${formatNumber(haloWidth)}" stroke-linecap="butt" stroke-linejoin="round" />`,
    );
  }
  for (const { bridge, d } of bridgePaths) {
    const bridgeColor = strandColorById.get(bridge.overStrandId) ?? defaultStroke;
    for (const layer of ribbonLayers(stroke, params.ribbonWidth, bridgeColor, defaultStroke, haloColor)) {
      lines.push(`    ${strokePath(`bridge-${layer.role}`, d, layer, "butt")}`);
    }
  }
  lines.push("  </g>");

  lines.push("</svg>");
  return lines.join("\n");
}
