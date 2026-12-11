import type { CornerStyle, RibbonParams } from "./types.ts";

export const DEFAULT_RIBBON_PARAMS: RibbonParams = {
  ribbonWidth: 10,
  crossingGap: 4,
  weaveAngleDeg: 45,
  tension: 0.55,
  cornerStyle: "round",
};

export const CORNER_STYLES: readonly CornerStyle[] = ["round", "sharp", "pike", "pinched"];

const VALID_CORNER_STYLES: ReadonlySet<CornerStyle> = new Set(CORNER_STYLES);

/** True when `value` is a known `CornerStyle`. */
export function isCornerStyle(value: unknown): value is CornerStyle {
  return typeof value === "string" && VALID_CORNER_STYLES.has(value as CornerStyle);
}

/** Merge partial ribbon parameters with defaults and validate all fields. */
export function resolveRibbonParams(params?: Partial<RibbonParams>): RibbonParams {
  const resolved: RibbonParams = {
    ribbonWidth: params?.ribbonWidth ?? DEFAULT_RIBBON_PARAMS.ribbonWidth,
    crossingGap: params?.crossingGap ?? DEFAULT_RIBBON_PARAMS.crossingGap,
    weaveAngleDeg: params?.weaveAngleDeg ?? DEFAULT_RIBBON_PARAMS.weaveAngleDeg,
    tension: params?.tension ?? DEFAULT_RIBBON_PARAMS.tension,
    cornerStyle: params?.cornerStyle ?? DEFAULT_RIBBON_PARAMS.cornerStyle,
  };

  if (typeof resolved.ribbonWidth !== "number" || !Number.isFinite(resolved.ribbonWidth) || resolved.ribbonWidth <= 0) {
    throw new Error(`ribbonWidth must be a finite number > 0, received ${String(resolved.ribbonWidth)}`);
  }
  if (typeof resolved.crossingGap !== "number" || !Number.isFinite(resolved.crossingGap) || resolved.crossingGap < 0) {
    throw new Error(`crossingGap must be a finite number >= 0, received ${String(resolved.crossingGap)}`);
  }
  if (
    typeof resolved.weaveAngleDeg !== "number" ||
    !Number.isFinite(resolved.weaveAngleDeg) ||
    resolved.weaveAngleDeg <= 0 ||
    resolved.weaveAngleDeg >= 90
  ) {
    throw new Error(
      `weaveAngleDeg must be a finite number strictly in (0, 90), received ${String(resolved.weaveAngleDeg)}`,
    );
  }
  if (
    typeof resolved.tension !== "number" ||
    !Number.isFinite(resolved.tension) ||
    resolved.tension <= 0 ||
    resolved.tension > 1.5
  ) {
    throw new Error(`tension must be a finite number in (0, 1.5], received ${String(resolved.tension)}`);
  }
  if (!isCornerStyle(resolved.cornerStyle)) {
    throw new Error(
      `cornerStyle must be "round", "sharp", "pike", or "pinched", received ${String(resolved.cornerStyle)}`,
    );
  }

  return resolved;
}
