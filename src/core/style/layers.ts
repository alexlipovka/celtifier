import { computeRailMetrics } from "./railMetrics.ts";
import type { RibbonStrokeStyle } from "./types.ts";

export type RibbonLayerRole = "stroke" | "outline" | "fill" | "rails" | "slit" | "rail";

export interface RibbonStrokeLayer {
  readonly role: RibbonLayerRole;
  readonly color: string;
  readonly width: number;
}

export interface RibbonLayerColors {
  readonly strand: string;
  readonly ink: string;
  /** Background seen through the ribbon: double-ribbon slits and hollow fills. */
  readonly halo: string;
}

/** Concentric stroke layers, outermost first; the outermost spans `ribbonWidth`, or one rail when interlaced. */
export function computeRibbonStrokeLayers(
  stroke: RibbonStrokeStyle,
  ribbonWidth: number,
  colors: RibbonLayerColors,
): RibbonStrokeLayer[] {
  if (stroke.ribbonStyle === "interlaced") {
    const { railWidth } = computeRailMetrics(ribbonWidth, stroke.doubleGapRatio, 0);
    return [{ role: "rail", color: colors.strand, width: railWidth }];
  }
  if (stroke.ribbonStyle === "double") {
    return [
      { role: "rails", color: colors.strand, width: ribbonWidth },
      { role: "slit", color: colors.halo, width: ribbonWidth * stroke.doubleGapRatio },
    ];
  }
  if (stroke.ribbonStyle === "outlined") {
    const outlineColor = stroke.outlineColor ?? colors.ink;
    const layers: RibbonStrokeLayer[] = [{ role: "outline", color: outlineColor, width: ribbonWidth }];
    const innerWidth = ribbonWidth - 2 * stroke.outlineWidth;
    if (innerWidth > 0) {
      // A fill matching its outline would erase the border, so hollow it out instead.
      const fillColor = colors.strand === outlineColor ? colors.halo : colors.strand;
      layers.push({ role: "fill", color: fillColor, width: innerWidth });
    }
    return layers;
  }
  return [{ role: "stroke", color: colors.strand, width: ribbonWidth }];
}

export interface KnotPaintInput {
  readonly strandIds: readonly string[];
  readonly bridgeOverStrandIds: readonly string[];
  /** Resolved color of each strand, by strand index. */
  readonly strandColors: readonly string[];
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly stroke: RibbonStrokeStyle;
  readonly inkColor: string;
  readonly haloColor: string;
}

/** Paint order of a knot: every strand, then a halo under every bridge, then every bridge. */
export interface KnotPaintPlan {
  readonly strands: RibbonStrokeLayer[][];
  /** Stroke under each bridge that cuts the under-strand. */
  readonly halo: { readonly color: string; readonly width: number };
  /** Layers of each bridge (in its over-strand's colour), by bridge index. */
  readonly bridges: RibbonStrokeLayer[][];
}

function haloWidth(stroke: RibbonStrokeStyle, ribbonWidth: number, crossingGap: number): number {
  if (stroke.ribbonStyle !== "interlaced") {
    return ribbonWidth + 2 * crossingGap;
  }
  const { railWidth, effectiveGap } = computeRailMetrics(ribbonWidth, stroke.doubleGapRatio, crossingGap);
  return railWidth + 2 * effectiveGap;
}

export function planKnotPaint(input: KnotPaintInput): KnotPaintPlan {
  const { stroke, ribbonWidth, inkColor, haloColor } = input;
  const colorById = new Map<string, string>();
  input.strandIds.forEach((id, i) => colorById.set(id, input.strandColors[i] ?? inkColor));
  const layersFor = (color: string) =>
    computeRibbonStrokeLayers(stroke, ribbonWidth, { strand: color, ink: inkColor, halo: haloColor });
  return {
    strands: input.strandIds.map((id) => layersFor(colorById.get(id)!)),
    halo: { color: haloColor, width: haloWidth(stroke, ribbonWidth, input.crossingGap) },
    bridges: input.bridgeOverStrandIds.map((id) => layersFor(colorById.get(id) ?? inkColor)),
  };
}
