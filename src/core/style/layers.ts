import type { RibbonStrokeStyle } from "./types.ts";

export type RibbonLayerRole = "stroke" | "outline" | "fill" | "rails" | "slit";

export interface RibbonStrokeLayer {
  readonly role: RibbonLayerRole;
  readonly color: string;
  readonly width: number;
}

/** Concentric stroke layers, outermost first; the outermost always spans exactly `ribbonWidth`. */
export function computeRibbonStrokeLayers(
  stroke: RibbonStrokeStyle,
  ribbonWidth: number,
  strandColor: string,
  inkColor: string,
  haloColor: string,
): RibbonStrokeLayer[] {
  if (stroke.ribbonStyle === "double") {
    return [
      { role: "rails", color: strandColor, width: ribbonWidth },
      { role: "slit", color: haloColor, width: ribbonWidth * stroke.doubleGapRatio },
    ];
  }
  if (stroke.ribbonStyle === "outlined") {
    const outlineColor = stroke.outlineColor ?? inkColor;
    const layers: RibbonStrokeLayer[] = [{ role: "outline", color: outlineColor, width: ribbonWidth }];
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
