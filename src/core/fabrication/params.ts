import {
  CORNER_JOINS,
  DEFAULT_MITER_LIMIT,
  DEFAULT_RIBBON_STROKE_STYLE,
  isCornerJoin,
  resolveRibbonStrokeStyle,
} from "../style/index.ts";
import type { CornerJoin, FabricationOptions, ResolvedFabricationOptions } from "./types.ts";

export { CORNER_JOINS, isCornerJoin };

export const DEFAULT_FABRICATION_CHORD_TOLERANCE = 0.05;
export const DEFAULT_FABRICATION_MITER_LIMIT = DEFAULT_MITER_LIMIT;

export const DEFAULT_FABRICATION_OPTIONS: ResolvedFabricationOptions = {
  chordTolerance: DEFAULT_FABRICATION_CHORD_TOLERANCE,
  cornerJoin: "round",
  miterLimit: DEFAULT_FABRICATION_MITER_LIMIT,
  ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
  mergeSilhouette: false,
};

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

  const ribbonStroke = resolveRibbonStrokeStyle(options?.ribbonStroke);
  const cornerJoin = options?.cornerJoin ?? ribbonStroke.cornerJoin;
  if (!isCornerJoin(cornerJoin)) {
    throw new Error(`cornerJoin must be one of ${CORNER_JOINS.join(", ")}, received ${String(cornerJoin)}`);
  }

  const miterLimit = options?.miterLimit ?? ribbonStroke.miterLimit;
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
    ribbonStroke,
    mergeSilhouette,
  };
}
