import { resolveRibbonParams } from "../curves/index.ts";
import { cubicBezierBounds } from "../math/index.ts";
import type { BoundingBox, CubicBezier } from "../math/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";

export interface SvgExportOptions {
  readonly strokeColor?: string;
  readonly backgroundColor?: string;
  readonly padding?: number;
  readonly strandColors?: readonly string[];
}

const DEFAULT_STROKE_COLOR = "#1e293b";
const DEFAULT_HALO_COLOR = "#ffffff";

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

  const defaultStroke = options?.strokeColor ?? DEFAULT_STROKE_COLOR;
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
    const color =
      strandColors && strandColors.length > 0
        ? (strandColors[i % strandColors.length] ?? defaultStroke)
        : defaultStroke;
    strandColorById.set(strand.strandId, color);
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    if (strand.segments.length > 0) {
      const d = closedBezierLoopPath(strand.segments);
      lines.push(
        `      <path d="${d}" fill="none" stroke="${escapeXmlAttr(color)}" stroke-width="${formatNumber(params.ribbonWidth)}" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");

  const haloWidth = params.ribbonWidth + 2 * params.crossingGap;
  lines.push('  <g class="bridges">');
  for (const bridge of geometry.bridges) {
    const d = openBridgePath(bridge.inSegment, bridge.outSegment);
    lines.push(
      `    <path class="bridge-halo" d="${d}" fill="none" stroke="${escapeXmlAttr(haloColor)}" stroke-width="${formatNumber(haloWidth)}" stroke-linecap="butt" stroke-linejoin="round" />`,
    );
  }
  for (const bridge of geometry.bridges) {
    const d = openBridgePath(bridge.inSegment, bridge.outSegment);
    const bridgeColor = strandColorById.get(bridge.overStrandId) ?? defaultStroke;
    lines.push(
      `    <path class="bridge-stroke" d="${d}" fill="none" stroke="${escapeXmlAttr(bridgeColor)}" stroke-width="${formatNumber(params.ribbonWidth)}" stroke-linecap="butt" stroke-linejoin="round" />`,
    );
  }
  lines.push("  </g>");

  lines.push("</svg>");
  return lines.join("\n");
}
