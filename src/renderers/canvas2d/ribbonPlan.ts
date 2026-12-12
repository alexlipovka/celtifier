import { planKnotPaint } from "../../core/index.ts";
import { HIGHLIGHT_ACCENT, HIGHLIGHT_ACCENT_ALTERNATE } from "../../editor/theme.ts";
import type { RailMetrics, ResolvedTheme, RibbonStrokeStyle } from "../../core/index.ts";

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

export interface InterlacedRibbonPlanInput {
  readonly strands: readonly { readonly strandId: string }[];
  readonly rails: readonly { readonly strandId: string }[];
  readonly bridges: readonly { readonly overStrandId: string }[];
  readonly metrics: Pick<RailMetrics, "railWidth" | "effectiveGap">;
  /** Resolved color of each strand, by strand index. */
  readonly strandColors: readonly string[];
  readonly ribbonWidth: number;
  readonly inkColor: string;
  readonly haloColor: string;
  readonly highlightedStrandId: string | null;
  readonly theme: ResolvedTheme;
}

export type RibbonStrokePass =
  | "strand"
  | "rail"
  | "centerline"
  | "halo"
  | "bridge"
  | "bridgeCenterline";

/** One stroke of a strand path (`strand`, `centerline`), rail path (`rail`), or bridge path (the others), by index. */
export interface RibbonStrokeOp {
  readonly pass: RibbonStrokePass;
  readonly index: number;
  readonly color: string;
  readonly width: number;
  readonly cap: "round" | "butt";
  readonly alpha: number;
}

function resolveHighlightContext(
  strands: readonly { readonly strandId: string }[],
  strandColors: readonly string[],
  ribbonWidth: number,
  inkColor: string,
  highlightedStrandId: string | null,
  theme: ResolvedTheme,
) {
  const alphaOf = (strandId: string): number =>
    highlightedStrandId !== null && highlightedStrandId !== strandId ? DIMMED_STRAND_ALPHA : 1;
  const highlightedIndex = strands.findIndex((s) => s.strandId === highlightedStrandId);
  let centerline: { color: string; width: number } | null = null;
  if (highlightedIndex >= 0) {
    const baseColor = (strandColors[highlightedIndex] ?? inkColor).toLowerCase();
    const accent = HIGHLIGHT_ACCENT[theme];
    centerline = {
      color: baseColor === accent ? HIGHLIGHT_ACCENT_ALTERNATE : accent,
      width: Math.max(1.5, Math.min(3, ribbonWidth * 0.22)),
    };
  }
  return { alphaOf, highlightedIndex, centerline };
}

/** Ordered strokes that paint the knot: strand layers, centerline, bridge halos, bridge layers, bridge centerlines. */
export function planKnotRibbonStrokes(input: KnotRibbonPlanInput): RibbonStrokeOp[] {
  const { strands, bridges, ribbonWidth, inkColor, highlightedStrandId } = input;
  const plan = planKnotPaint({
    strandIds: strands.map((s) => s.strandId),
    bridgeOverStrandIds: bridges.map((b) => b.overStrandId),
    strandColors: input.strandColors,
    ribbonWidth,
    crossingGap: input.crossingGap,
    stroke: input.stroke,
    inkColor,
    haloColor: input.haloColor,
  });
  const { alphaOf, highlightedIndex, centerline } = resolveHighlightContext(
    strands,
    input.strandColors,
    ribbonWidth,
    inkColor,
    highlightedStrandId,
    input.theme,
  );

  const ops: RibbonStrokeOp[] = [];
  strands.forEach((strand, index) => {
    const alpha = alphaOf(strand.strandId);
    for (const layer of plan.strands[index]!) {
      ops.push({ pass: "strand", index, color: layer.color, width: layer.width, cap: "round", alpha });
    }
  });

  if (centerline !== null) {
    ops.push({ pass: "centerline", index: highlightedIndex, ...centerline, cap: "round", alpha: 1 });
  }

  bridges.forEach((_, index) => {
    ops.push({ pass: "halo", index, ...plan.halo, cap: "butt", alpha: 1 });
  });
  bridges.forEach((bridge, index) => {
    const alpha = alphaOf(bridge.overStrandId);
    for (const layer of plan.bridges[index]!) {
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

/** Ordered strokes that paint an interlaced knot: border rails, optional centerline, bridge halos, and bridge rails. */
export function planInterlacedRibbonStrokes(input: InterlacedRibbonPlanInput): RibbonStrokeOp[] {
  const { strands, rails, bridges, metrics, ribbonWidth, inkColor, haloColor, highlightedStrandId } =
    input;
  const colorById = new Map<string, string>();
  strands.forEach((s, i) => colorById.set(s.strandId, input.strandColors[i] ?? inkColor));
  const { alphaOf, highlightedIndex, centerline } = resolveHighlightContext(
    strands,
    input.strandColors,
    ribbonWidth,
    inkColor,
    highlightedStrandId,
    input.theme,
  );

  const ops: RibbonStrokeOp[] = [];
  rails.forEach((rail, index) => {
    ops.push({
      pass: "rail",
      index,
      color: colorById.get(rail.strandId) ?? inkColor,
      width: metrics.railWidth,
      cap: "round",
      alpha: alphaOf(rail.strandId),
    });
  });

  if (centerline !== null) {
    ops.push({ pass: "centerline", index: highlightedIndex, ...centerline, cap: "round", alpha: 1 });
  }

  const haloWidth = metrics.railWidth + 2 * metrics.effectiveGap;
  bridges.forEach((_, index) => {
    ops.push({ pass: "halo", index, color: haloColor, width: haloWidth, cap: "butt", alpha: 1 });
  });

  bridges.forEach((bridge, index) => {
    ops.push({
      pass: "bridge",
      index,
      color: colorById.get(bridge.overStrandId) ?? inkColor,
      width: metrics.railWidth,
      cap: "butt",
      alpha: alphaOf(bridge.overStrandId),
    });
  });

  return ops;
}
