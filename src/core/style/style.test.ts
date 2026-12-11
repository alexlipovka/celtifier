import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_STROKE_STYLE,
  STRAND_PALETTE_IDS,
  getPaletteColors,
  resolveProjectStyle,
  resolveRibbonStrokeStyle,
  resolveStrandColor,
} from "./index.ts";

describe("ribbon stroke style", () => {
  test("defaults to a solid ribbon following the theme ink for outlines", () => {
    expect(DEFAULT_RIBBON_STROKE_STYLE).toEqual({
      ribbonStyle: "solid",
      outlineWidth: 1.5,
      outlineColor: null,
      doubleGapRatio: 0.4,
    });
    expect(resolveRibbonStrokeStyle()).toEqual(DEFAULT_RIBBON_STROKE_STYLE);
    expect(resolveRibbonStrokeStyle({ ribbonStyle: "double", doubleGapRatio: 0.25 })).toEqual({
      ...DEFAULT_RIBBON_STROKE_STYLE,
      ribbonStyle: "double",
      doubleGapRatio: 0.25,
    });
  });

  test("rejects unknown styles and out-of-range options", () => {
    expect(() => resolveRibbonStrokeStyle({ ribbonStyle: "dashed" as "solid" })).toThrow(/ribbonStyle/);
    expect(() => resolveRibbonStrokeStyle({ outlineWidth: 0 })).toThrow(/outlineWidth/);
    expect(() => resolveRibbonStrokeStyle({ outlineWidth: Number.NaN })).toThrow(/outlineWidth/);
    expect(() => resolveRibbonStrokeStyle({ doubleGapRatio: 0 })).toThrow(/doubleGapRatio/);
    expect(() => resolveRibbonStrokeStyle({ doubleGapRatio: 1 })).toThrow(/doubleGapRatio/);
    expect(() => resolveRibbonStrokeStyle({ outlineColor: "" })).toThrow(/outlineColor/);
  });
});

describe("project style and palettes", () => {
  test("defaults to single-color mode on the Studio palette following the theme", () => {
    expect(DEFAULT_PROJECT_STYLE).toEqual({
      colorMode: "single",
      paletteId: "studio",
      strandColors: {},
      inkColor: null,
      backgroundColor: null,
    });
    expect(STRAND_PALETTE_IDS).toEqual(["studio", "celtic", "parchment", "nordic", "vibrant"]);
  });

  test("Studio adapts to the theme while curated palettes are theme-independent", () => {
    expect(getPaletteColors("studio", "light")).not.toEqual(getPaletteColors("studio", "dark"));
    expect(getPaletteColors("studio", "dark")[0]).toBe("#38bdf8");
    for (const id of ["celtic", "parchment", "nordic", "vibrant"] as const) {
      expect(getPaletteColors(id, "light").length).toBeGreaterThanOrEqual(4);
      expect(getPaletteColors(id, "light")).toEqual(getPaletteColors(id, "dark"));
    }
  });

  test("rejects invalid color modes, palettes, override keys and colors", () => {
    expect(() => resolveProjectStyle({ colorMode: "rainbow" as "single" })).toThrow(/colorMode/);
    expect(() => resolveProjectStyle({ paletteId: "neon" as "studio" })).toThrow(/paletteId/);
    expect(() => resolveProjectStyle({ strandColors: { "-1": "#fff" } })).toThrow(/strandColors/);
    expect(() => resolveProjectStyle({ strandColors: { "1.5": "#fff" } })).toThrow(/strandColors/);
    expect(() => resolveProjectStyle({ strandColors: { "0": "" } })).toThrow(/strandColors/);
    expect(() => resolveProjectStyle({ inkColor: "" })).toThrow(/inkColor/);
    expect(() => resolveProjectStyle({ backgroundColor: 3 as unknown as string })).toThrow(/backgroundColor/);
  });

  test("resolves each strand's color from overrides, then mode, then palette", () => {
    const ink = "#111111";
    const single = resolveProjectStyle({ strandColors: { "1": "#ff0000" } });
    expect(resolveStrandColor(single, 0, "light", ink)).toBe(ink);
    expect(resolveStrandColor(single, 1, "light", ink)).toBe("#ff0000");

    const palette = resolveProjectStyle({ colorMode: "palette", paletteId: "celtic" });
    const colors = getPaletteColors("celtic", "light");
    expect(resolveStrandColor(palette, 0, "light", ink)).toBe(colors[0]!);
    expect(resolveStrandColor(palette, colors.length + 2, "light", ink)).toBe(colors[2]!);
  });
});
