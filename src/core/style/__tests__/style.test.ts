import { describe, expect, test } from "bun:test";
import {
  CORNER_JOINS,
  DEFAULT_MITER_LIMIT,
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_STROKE_STYLE,
  RIBBON_STYLES,
  STRAND_PALETTE_IDS,
  computeRibbonStrokeLayers,
  getPaletteColors,
  isCornerJoin,
  planKnotPaint,
  resolveProjectStyle,
  resolveRibbonStrokeStyle,
  resolveStrandColor,
} from "../index.ts";

describe("ribbon stroke style", () => {
  test("defaults to a solid ribbon with round cornerJoin following the theme ink for outlines", () => {
    expect(CORNER_JOINS).toEqual(["round", "miter", "miter-clip", "bevel", "arcs"]);
    expect(DEFAULT_MITER_LIMIT).toBe(3.864);
    expect(isCornerJoin("round")).toBe(true);
    expect(isCornerJoin("miter")).toBe(true);
    expect(CORNER_JOINS.every(isCornerJoin)).toBe(true);
    expect(isCornerJoin("square")).toBe(false);
    expect(DEFAULT_RIBBON_STROKE_STYLE).toEqual({
      ribbonStyle: "solid",
      outlineWidth: 1.5,
      outlineColor: null,
      doubleGapRatio: 0.4,
      cornerJoin: "round",
      miterLimit: 3.864,
      endCap: "flat",
    });
    expect(resolveRibbonStrokeStyle()).toEqual(DEFAULT_RIBBON_STROKE_STYLE);
    expect(RIBBON_STYLES).toEqual(["solid", "outlined", "double", "interlaced"]);
    expect(
      resolveRibbonStrokeStyle({ ribbonStyle: "double", doubleGapRatio: 0.25, cornerJoin: "miter" }),
    ).toEqual({
      ...DEFAULT_RIBBON_STROKE_STYLE,
      ribbonStyle: "double",
      doubleGapRatio: 0.25,
      cornerJoin: "miter",
    });
    expect(
      resolveRibbonStrokeStyle({ ribbonStyle: "interlaced", doubleGapRatio: 0.3, cornerJoin: "miter" }),
    ).toEqual({
      ...DEFAULT_RIBBON_STROKE_STYLE,
      ribbonStyle: "interlaced",
      doubleGapRatio: 0.3,
      cornerJoin: "miter",
    });
  });

  test("rejects unknown styles and out-of-range options", () => {
    expect(() => resolveRibbonStrokeStyle({ ribbonStyle: "dashed" as "solid" })).toThrow(
      /ribbonStyle must be "solid", "outlined", "double", or "interlaced"/,
    );
    expect(() => resolveRibbonStrokeStyle({ cornerJoin: "notched" as "round" })).toThrow(/cornerJoin/);
    expect(() => resolveRibbonStrokeStyle({ miterLimit: 0.5 })).toThrow(/miterLimit/);
    expect(() => resolveRibbonStrokeStyle({ miterLimit: Infinity })).toThrow(/miterLimit/);
    expect(() => resolveRibbonStrokeStyle({ cornerJoin: null as unknown as "round" })).toThrow(/cornerJoin/);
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

describe("ribbon stroke layers", () => {
  const stroke = resolveRibbonStrokeStyle;

  test("solid is one stroke spanning the ribbon width", () => {
    expect(computeRibbonStrokeLayers(stroke({}), 10, { strand: "#123456", ink: "#000000", halo: "#ffffff" })).toEqual([
      { role: "stroke", color: "#123456", width: 10 },
    ]);
  });

  test("outlined is an ink border around a narrower strand fill", () => {
    expect(
      computeRibbonStrokeLayers(stroke({ ribbonStyle: "outlined", outlineWidth: 2 }), 10, { strand: "#aa0000", ink: "#111111", halo: "#ffffff" }),
    ).toEqual([
      { role: "outline", color: "#111111", width: 10 },
      { role: "fill", color: "#aa0000", width: 6 },
    ]);
  });

  test("outlined hollows a fill matching the outline and drops a non-positive fill", () => {
    const layers = computeRibbonStrokeLayers(stroke({ ribbonStyle: "outlined", outlineWidth: 1 }), 4, {
      strand: "#111111",
      ink: "#111111",
      halo: "#fafafa",
    });
    expect(layers[1]).toEqual({ role: "fill", color: "#fafafa", width: 2 });
    expect(
      computeRibbonStrokeLayers(stroke({ ribbonStyle: "outlined", outlineWidth: 5 }), 10, { strand: "#a", ink: "#b", halo: "#c" }),
    ).toEqual([{ role: "outline", color: "#b", width: 10 }]);
  });

  test("double is strand-colored rails with a halo slit of gapRatio * width", () => {
    expect(
      computeRibbonStrokeLayers(stroke({ ribbonStyle: "double", doubleGapRatio: 0.25 }), 8, { strand: "#aa0000", ink: "#111111", halo: "#ffffff" }),
    ).toEqual([
      { role: "rails", color: "#aa0000", width: 8 },
      { role: "slit", color: "#ffffff", width: 2 },
    ]);
  });

  test("interlaced is a single rail layer of width ribbonWidth * (1 - doubleGapRatio) * 0.5", () => {
    expect(
      computeRibbonStrokeLayers(stroke({ ribbonStyle: "interlaced", doubleGapRatio: 0.4 }), 10, {
        strand: "#aa0000",
        ink: "#111111",
        halo: "#ffffff",
      }),
    ).toEqual([{ role: "rail", color: "#aa0000", width: 3 }]);
  });
});

describe("knot paint plan", () => {
  test("strand layers, one halo width, then bridge layers in the over-strand's colour", () => {
    const plan = planKnotPaint({
      strandIds: ["s0", "s1"],
      bridgeOverStrandIds: ["s1", "s0", "gone"],
      strandColors: ["#aa0000", "#00aa00"],
      ribbonWidth: 10,
      crossingGap: 3,
      stroke: resolveRibbonStrokeStyle({}),
      inkColor: "#111111",
      haloColor: "#ffffff",
    });
    expect(plan).toEqual({
      strands: [
        [{ role: "stroke", color: "#aa0000", width: 10 }],
        [{ role: "stroke", color: "#00aa00", width: 10 }],
      ],
      halo: { color: "#ffffff", width: 16 },
      bridges: [
        [{ role: "stroke", color: "#00aa00", width: 10 }],
        [{ role: "stroke", color: "#aa0000", width: 10 }],
        [{ role: "stroke", color: "#111111", width: 10 }],
      ],
    });
  });
});
