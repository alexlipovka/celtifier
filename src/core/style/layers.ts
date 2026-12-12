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

/** Width of one paint layer of a ribbon `ribbonWidth` wide; not above 0 where the ribbon is too narrow for the layer. */
export function ribbonLayerWidth(
  role: RibbonLayerRole | "halo",
  stroke: RibbonStrokeStyle,
  ribbonWidth: number,
  crossingGap: number,
): number {
  switch (role) {
    case "stroke":
    case "outline":
    case "rails":
      return ribbonWidth;
    case "fill":
      return ribbonWidth - 2 * stroke.outlineWidth;
    case "slit":
      return ribbonWidth * stroke.doubleGapRatio;
    case "rail":
      return computeRailMetrics(ribbonWidth, stroke.doubleGapRatio, 0).railWidth;
    case "halo": {
      if (stroke.ribbonStyle !== "interlaced") {
        return ribbonWidth + 2 * crossingGap;
      }
      const { railWidth, effectiveGap } = computeRailMetrics(ribbonWidth, stroke.doubleGapRatio, crossingGap);
      return railWidth + 2 * effectiveGap;
    }
  }
}

/**
 * Concentric stroke layers, outermost first; the outermost spans `ribbonWidth`, or one rail when interlaced. A layer
 * that only fits where the ribbon is wider, up to `maxWidthScale` times, has a width of 0 or less.
 */
export function computeRibbonStrokeLayers(
  stroke: RibbonStrokeStyle,
  ribbonWidth: number,
  colors: RibbonLayerColors,
  maxWidthScale: number = 1,
): RibbonStrokeLayer[] {
  const layer = (role: RibbonLayerRole, color: string): RibbonStrokeLayer => ({
    role,
    color,
    width: ribbonLayerWidth(role, stroke, ribbonWidth, 0),
  });
  if (stroke.ribbonStyle === "interlaced") {
    return [layer("rail", colors.strand)];
  }
  if (stroke.ribbonStyle === "double") {
    return [layer("rails", colors.strand), layer("slit", colors.halo)];
  }
  if (stroke.ribbonStyle === "outlined") {
    const outlineColor = stroke.outlineColor ?? colors.ink;
    const layers = [layer("outline", outlineColor)];
    if (ribbonLayerWidth("fill", stroke, ribbonWidth * maxWidthScale, 0) > 0) {
      // A fill matching its outline would erase the border, so hollow it out instead.
      layers.push(layer("fill", colors.strand === outlineColor ? colors.halo : colors.strand));
    }
    return layers;
  }
  return [layer("stroke", colors.strand)];
}

export interface KnotPaintInput {
  readonly strandIds: readonly string[];
  readonly bridgeOverStrandIds: readonly string[];
  /** Resolved color of each strand, by strand index. */
  readonly strandColors: readonly string[];
  readonly ribbonWidth: number;
  /** Largest width scale on any strand; 1 when omitted. */
  readonly maxWidthScale?: number;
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

export function planKnotPaint(input: KnotPaintInput): KnotPaintPlan {
  const { stroke, ribbonWidth, inkColor, haloColor } = input;
  const colorById = new Map<string, string>();
  input.strandIds.forEach((id, i) => colorById.set(id, input.strandColors[i] ?? inkColor));
  const layersFor = (color: string) =>
    computeRibbonStrokeLayers(stroke, ribbonWidth, { strand: color, ink: inkColor, halo: haloColor }, input.maxWidthScale);
  return {
    strands: input.strandIds.map((id) => layersFor(colorById.get(id)!)),
    halo: { color: haloColor, width: ribbonLayerWidth("halo", stroke, ribbonWidth, input.crossingGap) },
    bridges: input.bridgeOverStrandIds.map((id) => layersFor(colorById.get(id) ?? inkColor)),
  };
}
