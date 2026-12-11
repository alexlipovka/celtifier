import type { ResolvedTheme, StrandPalette, StrandPaletteId } from "./types.ts";

export const THEME_INK: Readonly<Record<ResolvedTheme, string>> = {
  light: "#1e293b",
  dark: "#e2e8f0",
};

export const THEME_BACKGROUND: Readonly<Record<ResolvedTheme, string>> = {
  light: "#f8fafc",
  dark: "#0f172a",
};

function fixed(id: StrandPaletteId, label: string, colors: readonly string[]): StrandPalette {
  return { id, label, light: colors, dark: colors };
}

export const STRAND_PALETTES: Readonly<Record<StrandPaletteId, StrandPalette>> = {
  studio: {
    id: "studio",
    label: "Studio",
    light: ["#0369a1", "#b45309", "#0f766e", "#be123c", "#6d28d9", "#15803d", "#c2410c", "#4338ca", "#a21caf"],
    dark: ["#38bdf8", "#fbbf24", "#2dd4bf", "#fb7185", "#a78bfa", "#4ade80", "#fb923c", "#818cf8", "#e879f9"],
  },
  celtic: fixed("celtic", "Celtic", ["#1f6f43", "#b8860b", "#8b1e2d", "#1d4e89", "#5b3a29", "#3f7f7a"]),
  parchment: fixed("parchment", "Parchment", ["#6b4226", "#a0522d", "#8b6f47", "#4a3728", "#b5651d", "#705a3a"]),
  nordic: fixed("nordic", "Nordic", ["#2e4a62", "#5e81ac", "#88a0b8", "#3b6e6e", "#6f7d8c", "#8fbcbb"]),
  vibrant: fixed("vibrant", "Vibrant", ["#e63946", "#f4a261", "#2a9d8f", "#457b9d", "#9b5de5", "#00bb7f", "#f15bb5"]),
};

export const STRAND_PALETTE_IDS: readonly StrandPaletteId[] = [
  "studio",
  "celtic",
  "parchment",
  "nordic",
  "vibrant",
];

export function getPaletteColors(id: StrandPaletteId, theme: ResolvedTheme): readonly string[] {
  return STRAND_PALETTES[id][theme];
}
