import { resolveRibbonParams } from "../curves/index.ts";
import { buildKnotFabricationOutlines } from "../fabrication/index.ts";
import type {
  CornerJoin,
  FabricationOptions,
  FabricationPolygon,
  KnotFabricationResult,
} from "../fabrication/index.ts";
import type { KnotTopology } from "../knot/index.ts";
import type { Vec2 } from "../math/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import { plainLineJoin, resolveStrandColor, THEME_INK } from "../style/index.ts";
import type { ProjectStyle, ResolvedTheme, RibbonStrokeStyle } from "../style/index.ts";
import { escapeXmlAttr, formatSvgNumber, validateSvgPadding } from "./svgShared.ts";

export type FabricationSvgAppearance = "hairline" | "filled";
export type FabricationSvgUnit = "px" | "mm" | "in";

export interface FabricationSvgOptions {
  readonly appearance?: FabricationSvgAppearance;
  readonly cornerJoin?: CornerJoin;
  readonly miterLimit?: number;
  readonly chordTolerance?: number;
  readonly mergeSilhouette?: boolean;
  readonly ribbonStroke?: Partial<RibbonStrokeStyle>;
  readonly style?: ProjectStyle;
  readonly theme?: ResolvedTheme;
  readonly strokeColor?: string;
  readonly backgroundColor?: string;
  readonly padding?: number;
  readonly unit?: FabricationSvgUnit;
  readonly targetWidth?: number;
  readonly hairlineStrokeWidth?: number;
  readonly topology?: KnotTopology;
}

const VALID_APPEARANCES: ReadonlySet<string> = new Set<FabricationSvgAppearance>(["hairline", "filled"]);
const VALID_UNITS: ReadonlySet<string> = new Set<FabricationSvgUnit>(["px", "mm", "in"]);

function closedLoopPath(pts: readonly Vec2[]): string {
  const first = pts[0];
  if (!first) {
    return "";
  }
  const parts: string[] = [`M ${formatSvgNumber(first.x)} ${formatSvgNumber(first.y)}`];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    parts.push(`L ${formatSvgNumber(p.x)} ${formatSvgNumber(p.y)}`);
  }
  parts.push("Z");
  return parts.join(" ");
}

function polygonPath(polygon: FabricationPolygon): string {
  const loops = [polygon.outer, ...polygon.holes];
  return loops.map(closedLoopPath).filter((d) => d.length > 0).join(" ");
}

function formatSvgDimension(value: number, unit: FabricationSvgUnit): string {
  const formatted = formatSvgNumber(value);
  return unit === "px" ? formatted : `${formatted}${unit}`;
}

/**
 * Format an already-computed `KnotFabricationResult` into a standalone fabrication SVG string.
 * Shared by both `exportToFabricationSvg` and the editor's lazy fabrication cache export.
 */
export function formatFabricationResultToSvg(
  fabrication: KnotFabricationResult,
  ribbonWidth: number,
  options?: FabricationSvgOptions,
): string {
  const appearance = options?.appearance ?? "hairline";
  if (!VALID_APPEARANCES.has(appearance)) {
    throw new Error(`appearance must be "hairline" or "filled", received ${String(appearance)}`);
  }

  const unit = options?.unit ?? "px";
  if (!VALID_UNITS.has(unit)) {
    throw new Error(`unit must be "px", "mm", or "in", received ${String(unit)}`);
  }

  const padding = validateSvgPadding(options?.padding);

  const targetWidth = options?.targetWidth;
  if (
    targetWidth !== undefined &&
    (typeof targetWidth !== "number" || !Number.isFinite(targetWidth) || targetWidth <= 0)
  ) {
    throw new Error(`targetWidth must be a finite number > 0, received ${String(targetWidth)}`);
  }

  const hairlineStrokeWidth = options?.hairlineStrokeWidth ?? Math.max(1e-6, ribbonWidth * 0.02);
  if (
    typeof hairlineStrokeWidth !== "number" ||
    !Number.isFinite(hairlineStrokeWidth) ||
    hairlineStrokeWidth <= 0
  ) {
    throw new Error(
      `hairlineStrokeWidth must be a finite number > 0, received ${String(hairlineStrokeWidth)}`,
    );
  }

  const theme = options?.theme ?? "light";
  const style = options?.style;
  const defaultStroke = options?.strokeColor ?? style?.inkColor ?? THEME_INK[theme];
  const backgroundColor = options?.backgroundColor;
  const strokeStyle = fabrication.options.ribbonStroke;
  const joinAttr = plainLineJoin(fabrication.options.cornerJoin);

  const bounds = fabrication.bounds;
  const vbMinX = bounds ? bounds.minX - padding : 0;
  const vbMinY = bounds ? bounds.minY - padding : 0;
  const vbWidth = bounds ? bounds.maxX - bounds.minX + 2 * padding : 2 * padding;
  const vbHeight = bounds ? bounds.maxY - bounds.minY + 2 * padding : 2 * padding;

  const outWidth = targetWidth ?? vbWidth;
  const outHeight =
    targetWidth !== undefined
      ? vbWidth > 0
        ? targetWidth * (vbHeight / vbWidth)
        : vbHeight > 0
          ? targetWidth
          : 0
      : vbHeight;

  const viewBox = `${formatSvgNumber(vbMinX)} ${formatSvgNumber(vbMinY)} ${formatSvgNumber(vbWidth)} ${formatSvgNumber(vbHeight)}`;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${formatSvgDimension(outWidth, unit)}" height="${formatSvgDimension(outHeight, unit)}">`,
  ];

  if (backgroundColor !== undefined) {
    lines.push(
      `  <rect x="${formatSvgNumber(vbMinX)}" y="${formatSvgNumber(vbMinY)}" width="${formatSvgNumber(vbWidth)}" height="${formatSvgNumber(vbHeight)}" fill="${escapeXmlAttr(backgroundColor)}" />`,
    );
  }

  lines.push('  <g class="strands">');
  for (const strand of fabrication.strands) {
    lines.push(`    <g id="${escapeXmlAttr(strand.strandId)}">`);
    if (appearance === "hairline") {
      for (const loop of strand.hairlineLoops) {
        const d = closedLoopPath(loop);
        if (d.length === 0) {
          continue;
        }
        lines.push(
          `      <path class="hairline-cut" d="${d}" fill="none" stroke="${escapeXmlAttr(defaultStroke)}" stroke-width="${formatSvgNumber(hairlineStrokeWidth)}" stroke-linejoin="${joinAttr}" vector-effect="non-scaling-stroke" />`,
        );
      }
    } else {
      const strandColor =
        style !== undefined
          ? resolveStrandColor(style, strand.strandIndex, theme, defaultStroke)
          : defaultStroke;
      const outlineColor = strokeStyle.outlineColor ?? defaultStroke;
      for (const layer of strand.layers) {
        if (layer.role === "fill" && strandColor === outlineColor) {
          continue;
        }
        const fillColor = layer.role === "outline" ? outlineColor : strandColor;
        for (const polygon of layer.polygons) {
          const d = polygonPath(polygon);
          if (d.length === 0) {
            continue;
          }
          lines.push(
            `      <path class="contour-${layer.role}" d="${d}" fill="${escapeXmlAttr(fillColor)}" fill-rule="evenodd" stroke="none" />`,
          );
        }
      }
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");
  lines.push("</svg>");
  return lines.join("\n");
}

/**
 * Serialize `KnotGeometry` to a standalone fabrication SVG with trimmed zero-overlap contours
 * (either stroke-only `"hairline"` cut paths or `"filled"` closed contours) and optional physical units.
 */
export function exportToFabricationSvg(
  geometry: KnotGeometry,
  options?: FabricationSvgOptions,
): string {
  const params = resolveRibbonParams(geometry.params);
  const fabOptions: FabricationOptions = {
    chordTolerance: options?.chordTolerance,
    cornerJoin: options?.cornerJoin,
    miterLimit: options?.miterLimit,
    ribbonStroke: options?.ribbonStroke,
    mergeSilhouette: options?.mergeSilhouette,
    topology: options?.topology,
  };
  const fabrication = buildKnotFabricationOutlines(geometry, fabOptions);
  return formatFabricationResultToSvg(fabrication, params.ribbonWidth, options);
}
