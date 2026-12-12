import { planKnotPaint } from "../../core/index.ts";
import { HIGHLIGHT_ACCENT, HIGHLIGHT_ACCENT_ALTERNATE } from "../../editor/theme.ts";
import type { ResolvedTheme, RibbonLayerRole, RibbonStrokeStyle } from "../../core/index.ts";

export const DIMMED_STRAND_ALPHA = 0.22;

export interface KnotRibbonPlanInput {
  readonly strands: readonly { readonly strandId: string; readonly closed?: boolean }[];
  /** Border rails that replace the strand strokes of an interlaced ribbon. */
  readonly rails?: readonly { readonly strandIndex: number; readonly closed?: boolean }[];
  readonly bridges: readonly { readonly overStrandId: string }[];
  /** Resolved color of each strand, by strand index. */
  readonly strandColors: readonly string[];
  readonly ribbonWidth: number;
  /** Largest width scale on any strand; 1 when omitted. */
  readonly maxWidthScale?: number;
  readonly crossingGap: number;
  readonly stroke: RibbonStrokeStyle;
  readonly inkColor: string;
  /** Canvas background: bridge halos and hollow ribbon centers. */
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
  readonly role?: RibbonLayerRole;
  readonly color: string;
  readonly width: number;
  readonly cap: "round" | "butt";
  readonly alpha: number;
}

/** Ordered strokes that paint the knot: strand layers, centerline, bridge halos, bridge layers, bridge centerlines. */
export function planKnotRibbonStrokes(input: KnotRibbonPlanInput): RibbonStrokeOp[] {
  const { strands, rails, bridges, ribbonWidth, inkColor, highlightedStrandId } = input;
  const plan = planKnotPaint({
    strandIds: strands.map((s) => s.strandId),
    bridgeOverStrandIds: bridges.map((b) => b.overStrandId),
    strandColors: input.strandColors,
    ribbonWidth,
    maxWidthScale: input.maxWidthScale,
    crossingGap: input.crossingGap,
    stroke: input.stroke,
    inkColor,
    haloColor: input.haloColor,
  });
  const alphaOf = (strandId: string): number =>
    highlightedStrandId !== null && highlightedStrandId !== strandId ? DIMMED_STRAND_ALPHA : 1;
  const openCap: "round" | "butt" = input.stroke.endCap === "flat" ? "butt" : "round";
  const capFor = (closed: boolean | undefined): "round" | "butt" => (closed === false ? openCap : "round");
  const highlightedIndex = strands.findIndex((s) => s.strandId === highlightedStrandId);
  let centerline: { color: string; width: number } | null = null;
  if (highlightedIndex >= 0) {
    const baseColor = (input.strandColors[highlightedIndex] ?? inkColor).toLowerCase();
    const accent = HIGHLIGHT_ACCENT[input.theme];
    centerline = {
      color: baseColor === accent ? HIGHLIGHT_ACCENT_ALTERNATE : accent,
      width: Math.max(1.5, Math.min(3, ribbonWidth * 0.22)),
    };
  }

  const ops: RibbonStrokeOp[] = [];
  const pushStrand = (pass: "strand" | "rail", index: number, strandIndex: number, closed: boolean | undefined): void => {
    const strand = strands[strandIndex]!;
    const alpha = alphaOf(strand.strandId);
    const cap = capFor(closed);
    for (const layer of plan.strands[strandIndex]!) {
      ops.push({ pass, index, role: layer.role, color: layer.color, width: layer.width, cap, alpha });
    }
  };
  if (rails) {
    rails.forEach((rail, index) =>
      pushStrand("rail", index, rail.strandIndex, rail.closed ?? strands[rail.strandIndex]!.closed),
    );
  } else {
    strands.forEach((strand, index) => pushStrand("strand", index, index, strand.closed));
  }

  if (centerline !== null) {
    ops.push({
      pass: "centerline",
      index: highlightedIndex,
      ...centerline,
      cap: capFor(strands[highlightedIndex]!.closed),
      alpha: 1,
    });
  }

  bridges.forEach((_, index) => {
    ops.push({ pass: "halo", index, ...plan.halo, cap: "butt", alpha: 1 });
  });
  bridges.forEach((bridge, index) => {
    const alpha = alphaOf(bridge.overStrandId);
    for (const layer of plan.bridges[index]!) {
      ops.push({ pass: "bridge", index, role: layer.role, color: layer.color, width: layer.width, cap: "butt", alpha });
    }
  });
  if (centerline !== null && !rails) {
    bridges.forEach((bridge, index) => {
      if (bridge.overStrandId === highlightedStrandId) {
        ops.push({ pass: "bridgeCenterline", index, ...centerline, cap: "butt", alpha: 1 });
      }
    });
  }
  return ops;
}
