export { computeRibbonStrokeLayers, planKnotPaint, ribbonLayerWidth } from "./layers.ts";
export type {
  KnotPaintInput,
  KnotPaintPlan,
  RibbonLayerColors,
  RibbonLayerRole,
  RibbonStrokeLayer,
} from "./layers.ts";
export {
  STRAND_PALETTE_IDS,
  STRAND_PALETTES,
  THEME_BACKGROUND,
  THEME_INK,
  getPaletteColors,
} from "./palettes.ts";
export {
  CORNER_JOINS,
  DEFAULT_MITER_LIMIT,
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_STROKE_STYLE,
  END_CAP_STYLES,
  LINE_CAPS,
  RIBBON_STYLES,
  isCornerJoin,
  isEndCapStyle,
  needsDrawnJoin,
  plainLineJoin,
  resolveProjectStyle,
  resolveRibbonStrokeStyle,
  resolveStrandColor,
} from "./params.ts";
export type { LineCap } from "./params.ts";
export { computeRailMetrics } from "./railMetrics.ts";
export type { RailMetrics } from "./railMetrics.ts";
export type {
  ColorMode,
  CornerJoin,
  EndCapStyle,
  ProjectStyle,
  ResolvedTheme,
  RibbonStrokeStyle,
  RibbonStyle,
  StrandPalette,
  StrandPaletteId,
} from "./types.ts";
