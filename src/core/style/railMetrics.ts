export interface RailMetrics {
  readonly railWidth: number;
  readonly railHalfWidth: number;
  readonly railOffset: number;
  readonly innerGap: number;
  readonly effectiveGap: number;
}

export function computeRailMetrics(
  ribbonWidth: number,
  doubleGapRatio: number,
  crossingGap: number,
): RailMetrics {
  if (typeof ribbonWidth !== "number" || !Number.isFinite(ribbonWidth) || ribbonWidth <= 0) {
    throw new Error(`ribbonWidth must be a finite number > 0, received ${String(ribbonWidth)}`);
  }
  if (
    typeof doubleGapRatio !== "number" ||
    !Number.isFinite(doubleGapRatio) ||
    doubleGapRatio <= 0 ||
    doubleGapRatio >= 1
  ) {
    throw new Error(
      `doubleGapRatio must be a finite number strictly in (0, 1), received ${String(doubleGapRatio)}`,
    );
  }
  if (typeof crossingGap !== "number" || !Number.isFinite(crossingGap) || crossingGap < 0) {
    throw new Error(`crossingGap must be a finite number >= 0, received ${String(crossingGap)}`);
  }

  const railWidth = ribbonWidth * (1 - doubleGapRatio) * 0.5;
  const railHalfWidth = railWidth * 0.5;
  const railOffset = ribbonWidth * (1 + doubleGapRatio) * 0.25;
  const innerGap = ribbonWidth * doubleGapRatio;
  const effectiveGap = Math.min(crossingGap, innerGap * 0.45);
  return { railWidth, railHalfWidth, railOffset, innerGap, effectiveGap };
}
