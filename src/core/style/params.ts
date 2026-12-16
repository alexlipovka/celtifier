import { getPaletteColors, STRAND_PALETTE_IDS } from "./palettes.ts";
import type {
  ColorMode,
  CornerJoin,
  EndCapStyle,
  ProjectStyle,
  ResolvedTheme,
  RibbonStrokeStyle,
  RibbonStyle,
} from "./types.ts";

export const RIBBON_STYLES: readonly RibbonStyle[] = ["solid", "outlined", "double", "interlaced"];
export const CORNER_JOINS: readonly CornerJoin[] = ["round", "miter", "miter-clip", "bevel", "arcs"];
export const END_CAP_STYLES: readonly EndCapStyle[] = ["flat", "round", "square"];
/** Corners of 30 degrees between their sides just keep their tips. */
export const DEFAULT_MITER_LIMIT = 3.864;
const VALID_CORNER_JOINS: ReadonlySet<CornerJoin> = new Set(CORNER_JOINS);
const VALID_END_CAPS: ReadonlySet<EndCapStyle> = new Set(END_CAP_STYLES);
const COLOR_MODES: readonly ColorMode[] = ["single", "palette"];
const STRAND_INDEX_KEY = /^(0|[1-9]\d*)$/;

export function isCornerJoin(value: unknown): value is CornerJoin {
  return typeof value === "string" && VALID_CORNER_JOINS.has(value as CornerJoin);
}

export function isEndCapStyle(value: unknown): value is EndCapStyle {
  return typeof value === "string" && VALID_END_CAPS.has(value as EndCapStyle);
}

export const LINE_CAPS = { flat: "butt", round: "round", square: "square" } as const satisfies Record<EndCapStyle, string>;
export type LineCap = (typeof LINE_CAPS)[EndCapStyle];

/**
 * Whether a plain stroke cannot draw `cornerJoin`: no canvas or browser supports `miter-clip` and `arcs`, and the
 * edges of a miter only run on smoothly from a curve, not from the chords of a flattened one.
 */
export function needsDrawnJoin(cornerJoin: CornerJoin, isFlattened: boolean): boolean {
  return cornerJoin === "miter-clip" || cornerJoin === "arcs" || (cornerJoin === "miter" && isFlattened);
}

/** The join that plain strokes use for `cornerJoin`, the same as it wherever the corner is gentle. */
export function plainLineJoin(cornerJoin: CornerJoin): "round" | "miter" | "bevel" {
  return cornerJoin === "miter-clip" || cornerJoin === "arcs" ? "miter" : cornerJoin;
}

export const DEFAULT_RIBBON_STROKE_STYLE: RibbonStrokeStyle = {
  ribbonStyle: "solid",
  outlineWidth: 1.5,
  outlineColor: null,
  doubleGapRatio: 0.4,
  cornerJoin: "round",
  miterLimit: DEFAULT_MITER_LIMIT,
  endCap: "flat",
};

export const DEFAULT_PROJECT_STYLE: ProjectStyle = {
  colorMode: "single",
  paletteId: "studio",
  strandColors: {},
  inkColor: null,
  backgroundColor: null,
};

function isColor(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function assertNullableColor(value: unknown, label: string): string | null {
  if (value !== null && !isColor(value)) {
    throw new Error(`${label} must be a non-empty color string or null, received ${String(value)}`);
  }
  return value;
}

/** Merge partial ribbon stroke options with defaults and validate all fields. */
export function resolveRibbonStrokeStyle(style?: Partial<RibbonStrokeStyle>): RibbonStrokeStyle {
  const resolved: RibbonStrokeStyle = {
    ribbonStyle: style?.ribbonStyle ?? DEFAULT_RIBBON_STROKE_STYLE.ribbonStyle,
    outlineWidth: style?.outlineWidth ?? DEFAULT_RIBBON_STROKE_STYLE.outlineWidth,
    outlineColor:
      style?.outlineColor !== undefined ? style.outlineColor : DEFAULT_RIBBON_STROKE_STYLE.outlineColor,
    doubleGapRatio: style?.doubleGapRatio ?? DEFAULT_RIBBON_STROKE_STYLE.doubleGapRatio,
    cornerJoin: style?.cornerJoin !== undefined ? style.cornerJoin : DEFAULT_RIBBON_STROKE_STYLE.cornerJoin,
    miterLimit: style?.miterLimit ?? DEFAULT_RIBBON_STROKE_STYLE.miterLimit,
    endCap: style?.endCap !== undefined ? style.endCap : DEFAULT_RIBBON_STROKE_STYLE.endCap,
  };

  if (!RIBBON_STYLES.includes(resolved.ribbonStyle)) {
    throw new Error(
      `ribbonStyle must be "solid", "outlined", "double", or "interlaced", received ${String(resolved.ribbonStyle)}`,
    );
  }
  if (!isCornerJoin(resolved.cornerJoin)) {
    throw new Error(`cornerJoin must be one of ${CORNER_JOINS.join(", ")}, received ${String(resolved.cornerJoin)}`);
  }
  if (!isEndCapStyle(resolved.endCap)) {
    throw new Error(`endCap must be one of ${END_CAP_STYLES.join(", ")}, received ${String(resolved.endCap)}`);
  }
  const { outlineWidth, doubleGapRatio, miterLimit } = resolved;
  if (typeof miterLimit !== "number" || !Number.isFinite(miterLimit) || miterLimit < 1) {
    throw new Error(`miterLimit must be a finite number >= 1, received ${String(miterLimit)}`);
  }
  if (typeof outlineWidth !== "number" || !Number.isFinite(outlineWidth) || outlineWidth <= 0) {
    throw new Error(`outlineWidth must be a finite number > 0, received ${String(outlineWidth)}`);
  }
  if (
    typeof doubleGapRatio !== "number" ||
    !Number.isFinite(doubleGapRatio) ||
    doubleGapRatio <= 0 ||
    doubleGapRatio >= 1
  ) {
    throw new Error(`doubleGapRatio must be a finite number strictly in (0, 1), received ${String(doubleGapRatio)}`);
  }
  assertNullableColor(resolved.outlineColor, "outlineColor");
  return resolved;
}

/** Merge partial project style with defaults and validate all fields. */
export function resolveProjectStyle(style?: Partial<ProjectStyle>): ProjectStyle {
  const colorMode = style?.colorMode ?? DEFAULT_PROJECT_STYLE.colorMode;
  if (!COLOR_MODES.includes(colorMode)) {
    throw new Error(`colorMode must be "single" or "palette", received ${String(colorMode)}`);
  }
  const paletteId = style?.paletteId ?? DEFAULT_PROJECT_STYLE.paletteId;
  if (!STRAND_PALETTE_IDS.includes(paletteId)) {
    throw new Error(`paletteId must be one of ${STRAND_PALETTE_IDS.join(", ")}, received ${String(paletteId)}`);
  }

  const rawOverrides: unknown = style?.strandColors ?? {};
  if (typeof rawOverrides !== "object" || rawOverrides === null || Array.isArray(rawOverrides)) {
    throw new Error("strandColors must be an object keyed by strand index");
  }
  const strandColors: Record<string, string> = {};
  for (const [key, color] of Object.entries(rawOverrides)) {
    if (!STRAND_INDEX_KEY.test(key)) {
      throw new Error(`strandColors key "${key}" must be a non-negative integer strand index`);
    }
    if (!isColor(color)) {
      throw new Error(`strandColors["${key}"] must be a non-empty color string`);
    }
    strandColors[key] = color;
  }

  return {
    colorMode,
    paletteId,
    strandColors,
    inkColor: assertNullableColor(
      style?.inkColor !== undefined ? style.inkColor : DEFAULT_PROJECT_STYLE.inkColor,
      "inkColor",
    ),
    backgroundColor: assertNullableColor(
      style?.backgroundColor !== undefined ? style.backgroundColor : DEFAULT_PROJECT_STYLE.backgroundColor,
      "backgroundColor",
    ),
  };
}

/** Color of strand `index`: per-strand override, else ink in single mode, else the cycled palette color. */
export function resolveStrandColor(
  style: ProjectStyle,
  index: number,
  theme: ResolvedTheme,
  inkColor: string,
): string {
  const override = style.strandColors[String(index)];
  if (override !== undefined) {
    return override;
  }
  if (style.colorMode === "single") {
    return inkColor;
  }
  const colors = getPaletteColors(style.paletteId, theme);
  return colors[index % colors.length]!;
}
