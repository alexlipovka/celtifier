import { DEFAULT_RIBBON_STROKE_STYLE, resolveRibbonStrokeStyle } from "../style/index.ts";
import type { CornerJoin, FabricationOptions, ResolvedFabricationOptions } from "./types.ts";

export const DEFAULT_FABRICATION_CHORD_TOLERANCE = 0.05;
export const DEFAULT_FABRICATION_MITER_LIMIT = 2.5;
export const CORNER_JOINS: readonly CornerJoin[] = ["round", "miter"];

const VALID_CORNER_JOINS: ReadonlySet<CornerJoin> = new Set(CORNER_JOINS);

export const DEFAULT_FABRICATION_OPTIONS: ResolvedFabricationOptions = {
  chordTolerance: DEFAULT_FABRICATION_CHORD_TOLERANCE,
  cornerJoin: "round",
  miterLimit: DEFAULT_FABRICATION_MITER_LIMIT,
  ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
  mergeSilhouette: false,
};

export function isCornerJoin(value: unknown): value is CornerJoin {
  return typeof value === "string" && VALID_CORNER_JOINS.has(value as CornerJoin);
}

/** Merge partial fabrication options with defaults and validate all fields. */
export function resolveFabricationOptions(
  options?: FabricationOptions,
): ResolvedFabricationOptions {
  const chordTolerance = options?.chordTolerance ?? DEFAULT_FABRICATION_CHORD_TOLERANCE;
  if (typeof chordTolerance !== "number" || !Number.isFinite(chordTolerance) || chordTolerance <= 0) {
    throw new Error(
      `chordTolerance must be a finite number > 0, received ${String(chordTolerance)}`,
    );
  }

  const cornerJoin = options?.cornerJoin ?? DEFAULT_FABRICATION_OPTIONS.cornerJoin;
  if (!isCornerJoin(cornerJoin)) {
    throw new Error(`cornerJoin must be "round" or "miter", received ${String(cornerJoin)}`);
  }

  const miterLimit = options?.miterLimit ?? DEFAULT_FABRICATION_MITER_LIMIT;
  if (typeof miterLimit !== "number" || !Number.isFinite(miterLimit) || miterLimit < 1) {
    throw new Error(`miterLimit must be a finite number >= 1, received ${String(miterLimit)}`);
  }

  const mergeSilhouette = options?.mergeSilhouette ?? DEFAULT_FABRICATION_OPTIONS.mergeSilhouette;
  if (typeof mergeSilhouette !== "boolean") {
    throw new Error(`mergeSilhouette must be a boolean, received ${String(mergeSilhouette)}`);
  }

  return {
    chordTolerance,
    cornerJoin,
    miterLimit,
    ribbonStroke: resolveRibbonStrokeStyle(options?.ribbonStroke),
    mergeSilhouette,
  };
}
