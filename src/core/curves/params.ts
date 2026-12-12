import type {
  CornerStyle,
  RibbonParams,
  StrandStyle,
  VertexCornerSetting,
  VertexCornerStyle,
} from "./types.ts";

export const DEFAULT_RIBBON_PARAMS: RibbonParams = {
  ribbonWidth: 10,
  crossingGap: 4,
  weaveAngleDeg: 45,
  tension: 0.55,
  cornerStyle: "round",
  vertexCornerStyle: "inherit",
  smoothing: 0,
  strandStyle: "curved",
};

export const CORNER_STYLES: readonly CornerStyle[] = ["round", "sharp", "pike", "pinched", "arc"];
export const VERTEX_CORNER_STYLES: readonly VertexCornerStyle[] = [
  "round",
  "sharp",
  "pike",
  "pinched",
  "bevel",
];
export const STRAND_STYLES: readonly StrandStyle[] = ["curved", "straight"];

const VALID_CORNER_STYLES: ReadonlySet<CornerStyle> = new Set(CORNER_STYLES);
const VALID_VERTEX_CORNER_STYLES: ReadonlySet<VertexCornerStyle> = new Set(VERTEX_CORNER_STYLES);

export function isCornerStyle(value: unknown): value is CornerStyle {
  return typeof value === "string" && VALID_CORNER_STYLES.has(value as CornerStyle);
}

export function isVertexCornerStyle(value: unknown): value is VertexCornerStyle {
  return typeof value === "string" && VALID_VERTEX_CORNER_STYLES.has(value as VertexCornerStyle);
}

export function isVertexCornerSetting(value: unknown): value is VertexCornerSetting {
  return value === "inherit" || isVertexCornerStyle(value);
}

export function isStrandStyle(value: unknown): value is StrandStyle {
  return STRAND_STYLES.includes(value as StrandStyle);
}

function formatChoices(choices: readonly string[]): string {
  const quoted = choices.map((c) => `"${c}"`);
  return `${quoted.slice(0, -1).join(", ")}, or ${quoted.at(-1)}`;
}

/** Merge partial ribbon parameters with defaults and validate all fields. */
export function resolveRibbonParams(params?: Partial<RibbonParams>): RibbonParams {
  const resolved: RibbonParams = {
    ribbonWidth: params?.ribbonWidth ?? DEFAULT_RIBBON_PARAMS.ribbonWidth,
    crossingGap: params?.crossingGap ?? DEFAULT_RIBBON_PARAMS.crossingGap,
    weaveAngleDeg: params?.weaveAngleDeg ?? DEFAULT_RIBBON_PARAMS.weaveAngleDeg,
    tension: params?.tension ?? DEFAULT_RIBBON_PARAMS.tension,
    cornerStyle:
      params?.cornerStyle !== undefined ? params.cornerStyle : DEFAULT_RIBBON_PARAMS.cornerStyle,
    vertexCornerStyle:
      params?.vertexCornerStyle !== undefined
        ? params.vertexCornerStyle
        : DEFAULT_RIBBON_PARAMS.vertexCornerStyle,
    smoothing: params?.smoothing !== undefined ? params.smoothing : DEFAULT_RIBBON_PARAMS.smoothing,
    strandStyle: params?.strandStyle !== undefined ? params.strandStyle : DEFAULT_RIBBON_PARAMS.strandStyle,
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
  if (
    typeof resolved.smoothing !== "number" ||
    !Number.isFinite(resolved.smoothing) ||
    resolved.smoothing < 0 ||
    resolved.smoothing > 1
  ) {
    throw new Error(`smoothing must be a finite number in [0, 1], received ${String(resolved.smoothing)}`);
  }
  if (!isCornerStyle(resolved.cornerStyle)) {
    throw new Error(`cornerStyle must be ${formatChoices(CORNER_STYLES)}, received ${String(resolved.cornerStyle)}`);
  }
  if (!isVertexCornerSetting(resolved.vertexCornerStyle)) {
    throw new Error(
      `vertexCornerStyle must be ${formatChoices(["inherit", ...VERTEX_CORNER_STYLES])}, received ${String(resolved.vertexCornerStyle)}`,
    );
  }
  if (!isStrandStyle(resolved.strandStyle)) {
    throw new Error(`strandStyle must be "curved" or "straight", received ${String(resolved.strandStyle)}`);
  }

  return resolved;
}
