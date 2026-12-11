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
  background: "#f8fafc",
  ink: "#1e293b",
};

export const DARK_THEME_COLORS: ThemeColorDefaults = {
  background: "#0f172a",
  ink: "#e2e8f0",
};

const LIGHT_STRAND_PALETTE: readonly string[] = [
  "#0369a1",
  "#b45309",
  "#0f766e",
  "#be123c",
  "#6d28d9",
  "#15803d",
  "#c2410c",
  "#4338ca",
  "#a21caf",
];

const DARK_STRAND_PALETTE: readonly string[] = [
  "#38bdf8",
  "#fbbf24",
  "#2dd4bf",
  "#fb7185",
  "#a78bfa",
  "#4ade80",
  "#fb923c",
  "#818cf8",
  "#e879f9",
];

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

/** Resolve effective canvas colors directly from UI store state fields. */
export function resolveUiCanvasColors(
  ui: Pick<
    UiStoreState,
    "themePreference" | "systemDark" | "customBackgroundColor" | "customInkColor"
  >,
): ResolvedCanvasColors {
  return resolveCanvasColors({
    themePreference: ui.themePreference,
    systemDark: ui.systemDark,
    customBackgroundColor: ui.customBackgroundColor,
    customInkColor: ui.customInkColor,
  });
}

/** Return the deterministic studio strand color palette for a resolved theme. */
export function getStrandPalette(resolvedTheme: ResolvedTheme): readonly string[] {
  return resolvedTheme === "dark" ? DARK_STRAND_PALETTE : LIGHT_STRAND_PALETTE;
}

/** Return a deterministic high-contrast strand color for `index`. */
export function getStrandColor(index: number, resolvedTheme: ResolvedTheme): string {
  const palette = getStrandPalette(resolvedTheme);
  const safeIndex = Number.isFinite(index) ? Math.trunc(index) : 0;
  const wrapped = ((safeIndex % palette.length) + palette.length) % palette.length;
  return palette[wrapped]!;
}
