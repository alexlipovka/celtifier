export type RibbonStyle = "solid" | "outlined" | "double" | "interlaced";
/** Named after the SVG `stroke-linejoin` values. */
export type CornerJoin = "round" | "miter" | "miter-clip" | "bevel" | "arcs";
/** SVG calls `"flat"` a butt cap. */
export type EndCapStyle = "flat" | "round" | "square";

export interface RibbonStrokeStyle {
  readonly ribbonStyle: RibbonStyle;
  /** Border thickness of `"outlined"` ribbons, in mesh units. */
  readonly outlineWidth: number;
  /** `null` follows the active theme ink. */
  readonly outlineColor: string | null;
  /** Hollow slit width of `"double"` ribbons as a fraction of `ribbonWidth`, in (0, 1). */
  readonly doubleGapRatio: number;
  /** Outer join style for sharp corners. */
  readonly cornerJoin: CornerJoin;
  /** Longest tip of the `"miter"`, `"miter-clip"` and `"arcs"` joins, as a multiple of the stroke width; at least 1. */
  readonly miterLimit: number;
  /** End cap style for open strand ends. */
  readonly endCap: EndCapStyle;
}

export type ColorMode = "single" | "palette";
export type StrandPaletteId = "studio" | "celtic" | "parchment" | "nordic" | "vibrant";
export type ResolvedTheme = "light" | "dark";

export interface ProjectStyle {
  readonly colorMode: ColorMode;
  readonly paletteId: StrandPaletteId;
  /** Per-strand color overrides keyed by strand index (`"0"`, `"1"`, ...). */
  readonly strandColors: Readonly<Record<string, string>>;
  /** `null` follows the active Light/Dark theme. */
  readonly inkColor: string | null;
  /** `null` follows the active Light/Dark theme. */
  readonly backgroundColor: string | null;
}

export interface StrandPalette {
  readonly id: StrandPaletteId;
  readonly label: string;
  readonly light: readonly string[];
  readonly dark: readonly string[];
}
