import { computeRibbonStrokeLayers } from "../../core/index.ts";
import type { ResolvedTheme, RibbonStrokeStyle } from "../../core/index.ts";

export const DIMMED_STRAND_ALPHA = 0.22;

export interface KnotRibbonPlanInput {
  readonly strands: readonly { readonly strandId: string }[];
  readonly bridges: readonly { readonly overStrandId: string }[];
  /** Resolved color of each strand, by strand index. */
  readonly strandColors: readonly string[];
  readonly ribbonWidth: number;
  readonly crossingGap: number;
  readonly stroke: RibbonStrokeStyle;
  readonly inkColor: string;
  /** Canvas background: bridge halos and hollow ribbon centers. */
  readonly haloColor: string;
  readonly highlightedStrandId: string | null;
  readonly theme: ResolvedTheme;
}

export type RibbonStrokePass = "strand" | "centerline" | "halo" | "bridge" | "bridgeCenterline";

/** One stroke of a strand path (`strand`, `centerline`) or bridge path (the others), by index. */
export interface RibbonStrokeOp {
  readonly pass: RibbonStrokePass;
  readonly index: number;
  readonly color: string;
  readonly width: number;
  readonly cap: "round" | "butt";
  readonly alpha: number;
}

/** Ordered strokes that paint the knot: strand layers, centerline, bridge halos, bridge layers, bridge centerlines. */
export function planKnotRibbonStrokes(input: KnotRibbonPlanInput): RibbonStrokeOp[] {
  const { strands, bridges, ribbonWidth, stroke, inkColor, haloColor, highlightedStrandId } = input;
  const colorById = new Map<string, string>();
  strands.forEach((s, i) => colorById.set(s.strandId, input.strandColors[i] ?? inkColor));
  const alphaOf = (strandId: string): number =>
    highlightedStrandId !== null && highlightedStrandId !== strandId ? DIMMED_STRAND_ALPHA : 1;
  const layersOf = (strandId: string) =>
    computeRibbonStrokeLayers(stroke, ribbonWidth, colorById.get(strandId) ?? inkColor, inkColor, haloColor);

  const ops: RibbonStrokeOp[] = [];
  strands.forEach((strand, index) => {
    const alpha = alphaOf(strand.strandId);
    for (const layer of layersOf(strand.strandId)) {
      ops.push({ pass: "strand", index, color: layer.color, width: layer.width, cap: "round", alpha });
    }
  });

  const highlightedIndex = strands.findIndex((s) => s.strandId === highlightedStrandId);
  let centerline: { color: string; width: number } | null = null;
  if (highlightedIndex >= 0) {
    const baseColor = (colorById.get(highlightedStrandId!) ?? inkColor).toLowerCase();
    const accent = input.theme === "dark" ? "#0284c7" : "#38bdf8";
    centerline = {
      color: baseColor === accent ? "#f59e0b" : accent,
      width: Math.max(1.5, Math.min(3, ribbonWidth * 0.22)),
    };
    ops.push({ pass: "centerline", index: highlightedIndex, ...centerline, cap: "round", alpha: 1 });
  }

  const haloWidth = ribbonWidth + 2 * input.crossingGap;
  bridges.forEach((_, index) => {
    ops.push({ pass: "halo", index, color: haloColor, width: haloWidth, cap: "butt", alpha: 1 });
  });
  bridges.forEach((bridge, index) => {
    const alpha = alphaOf(bridge.overStrandId);
    for (const layer of layersOf(bridge.overStrandId)) {
      ops.push({ pass: "bridge", index, color: layer.color, width: layer.width, cap: "butt", alpha });
    }
  });
  if (centerline !== null) {
    bridges.forEach((bridge, index) => {
      if (bridge.overStrandId === highlightedStrandId) {
        ops.push({ pass: "bridgeCenterline", index, ...centerline, cap: "butt", alpha: 1 });
      }
    });
  }
  return ops;
}
