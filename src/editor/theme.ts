import { STRAND_PALETTES, THEME_BACKGROUND, THEME_INK, resolveStrandColor } from "../core/index.ts";
import type { ProjectStyle } from "../core/index.ts";
import type { UiStoreState } from "./uiStore.ts";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface ThemeColorDefaults {
  readonly background: string;
  readonly ink: string;
}

export interface CanvasColorInput {
  readonly themePreference: ThemePreference;
  readonly systemDark: boolean;
  readonly customBackgroundColor?: string | null;
  readonly customInkColor?: string | null;
}

export interface ResolvedCanvasColors {
  readonly backgroundColor: string;
  readonly inkColor: string;
  readonly resolvedTheme: ResolvedTheme;
}

export const LIGHT_THEME_COLORS: ThemeColorDefaults = {
  background: THEME_BACKGROUND.light,
  ink: THEME_INK.light,
};

export const DARK_THEME_COLORS: ThemeColorDefaults = {
  background: THEME_BACKGROUND.dark,
  ink: THEME_INK.dark,
};

/** Resolve a theme preference against the host dark-mode flag. */
export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === "system") {
    return systemDark ? "dark" : "light";
  }
  return preference;
}

function resolveColorOverride(custom: string | null | undefined, fallback: string): string {
  if (typeof custom === "string" && custom.trim().length > 0) {
    return custom;
  }
  return fallback;
}

/** Resolve effective canvas background and ink colors with optional custom overrides. */
export function resolveCanvasColors(input: CanvasColorInput): ResolvedCanvasColors {
  const resolvedTheme = resolveTheme(input.themePreference, input.systemDark);
  const defaults = resolvedTheme === "dark" ? DARK_THEME_COLORS : LIGHT_THEME_COLORS;

  return {
    resolvedTheme,
    backgroundColor: resolveColorOverride(input.customBackgroundColor, defaults.background),
    inkColor: resolveColorOverride(input.customInkColor, defaults.ink),
  };
}

/** Resolve effective canvas colors from the UI theme and the project's nullable ink/background overrides. */
export function resolveUiCanvasColors(
  ui: Pick<UiStoreState, "themePreference" | "systemDark">,
  style: Pick<ProjectStyle, "inkColor" | "backgroundColor">,
): ResolvedCanvasColors {
  return resolveCanvasColors({
    themePreference: ui.themePreference,
    systemDark: ui.systemDark,
    customBackgroundColor: style.backgroundColor,
    customInkColor: style.inkColor,
  });
}

/** Colors of the first `count` strands under `style`, for the active theme and resolved ink. */
export function resolveStrandColors(
  style: ProjectStyle,
  count: number,
  colors: ResolvedCanvasColors,
): string[] {
  return Array.from({ length: count }, (_, i) =>
    resolveStrandColor(style, i, colors.resolvedTheme, colors.inkColor),
  );
}

/** Return the deterministic studio strand color palette for a resolved theme. */
export function getStrandPalette(resolvedTheme: ResolvedTheme): readonly string[] {
  return STRAND_PALETTES.studio[resolvedTheme];
}

/** Return a deterministic high-contrast strand color for `index`. */
export function getStrandColor(index: number, resolvedTheme: ResolvedTheme): string {
  const palette = getStrandPalette(resolvedTheme);
  const safeIndex = Number.isFinite(index) ? Math.trunc(index) : 0;
  const wrapped = ((safeIndex % palette.length) + palette.length) % palette.length;
  return palette[wrapped]!;
}
