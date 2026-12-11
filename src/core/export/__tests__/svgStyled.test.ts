import { describe, expect, test } from "bun:test";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { buildKnotGeometry } from "../../ribbon/index.ts";
import { getPaletteColors, resolveProjectStyle } from "../../style/index.ts";
import { exportToSvg } from "../index.ts";

/** 2x2 grid: 2 strands, 4 crossings. */
function gridGeometry() {
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 120, height: 120, margin: 0 });
  return buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth: 10, crossingGap: 3 });
}

function strandGroup(svg: string, strandId: string): string[] {
  const match = svg.match(new RegExp(`<g id="${strandId}">([\\s\\S]*?)</g>`));
  expect(match).not.toBeNull();
  return match![1]!.match(/<path[^>]*\/>/g) ?? [];
}

function attr(tag: string, name: string): string {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))![1]!;
}

function pathsOfClass(svg: string, cls: string): string[] {
  return svg.match(new RegExp(`<path class="${cls}"[^>]*/>`, "g")) ?? [];
}

describe("exportToSvg — ribbon stroke styles", () => {
  test("solid ribbons keep a single stroke per strand at ribbonWidth", () => {
    const svg = exportToSvg(gridGeometry(), { ribbonStroke: { ribbonStyle: "solid" } });
    const paths = strandGroup(svg, "strand-0");
    expect(paths).toHaveLength(1);
    expect(attr(paths[0]!, "stroke-width")).toBe("10");
    expect(pathsOfClass(svg, "bridge-stroke")).toHaveLength(4);
  });

  test("outlined ribbons layer an outline at ribbonWidth under a narrower strand-colored fill", () => {
    const svg = exportToSvg(gridGeometry(), {
      backgroundColor: "#fafafa",
      style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#aa0000", "1": "#00aa00" } }),
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 2, outlineColor: "#000000" },
    });
    const [outline, fill, ...rest] = strandGroup(svg, "strand-1");
    expect(rest).toHaveLength(0);
    expect(attr(outline!, "class")).toBe("ribbon-outline");
    expect(attr(outline!, "stroke")).toBe("#000000");
    expect(attr(outline!, "stroke-width")).toBe("10");
    expect(attr(fill!, "class")).toBe("ribbon-fill");
    expect(attr(fill!, "stroke")).toBe("#00aa00");
    expect(attr(fill!, "stroke-width")).toBe("6");
    expect(attr(outline!, "d")).toBe(attr(fill!, "d"));

    expect(pathsOfClass(svg, "bridge-halo")).toHaveLength(4);
    const bridgeOutlines = pathsOfClass(svg, "bridge-outline");
    const bridgeFills = pathsOfClass(svg, "bridge-fill");
    expect(bridgeOutlines).toHaveLength(4);
    expect(bridgeFills).toHaveLength(4);
    for (const p of bridgeOutlines) {
      expect(attr(p, "stroke-width")).toBe("10");
      expect(attr(p, "stroke-linecap")).toBe("butt");
    }
    for (const p of bridgeFills) {
      expect(attr(p, "stroke-width")).toBe("6");
    }
    expect(svg.lastIndexOf('class="bridge-halo"')).toBeLessThan(svg.indexOf('class="bridge-outline"'));
  });

  test("outlined single-color ribbons default the outline to ink and hollow the fill with the halo color", () => {
    const svg = exportToSvg(gridGeometry(), {
      strokeColor: "#222222",
      backgroundColor: "#fafafa",
      ribbonStroke: { ribbonStyle: "outlined" },
    });
    const [outline, fill] = strandGroup(svg, "strand-0");
    expect(attr(outline!, "stroke")).toBe("#222222");
    expect(attr(fill!, "stroke")).toBe("#fafafa");
    expect(attr(fill!, "stroke-width")).toBe("7");
  });

  test("double ribbons cut a slit sized by doubleGapRatio, reusing the halo color on transparent export", () => {
    const transparent = exportToSvg(gridGeometry(), {
      strokeColor: "#222222",
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.3 },
    });
    const [rails, slit] = strandGroup(transparent, "strand-0");
    expect(attr(rails!, "class")).toBe("ribbon-rails");
    expect(attr(rails!, "stroke")).toBe("#222222");
    expect(attr(rails!, "stroke-width")).toBe("10");
    expect(attr(slit!, "class")).toBe("ribbon-slit");
    expect(attr(slit!, "stroke")).toBe("#ffffff");
    expect(attr(slit!, "stroke-width")).toBe("3");
    for (const p of pathsOfClass(transparent, "bridge-slit")) {
      expect(attr(p, "stroke")).toBe("#ffffff");
    }
    expect(pathsOfClass(transparent, "bridge-rails")).toHaveLength(4);

    const onBackground = exportToSvg(gridGeometry(), {
      backgroundColor: "#101010",
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.3 },
    });
    expect(attr(strandGroup(onBackground, "strand-0")[1]!, "stroke")).toBe("#101010");
  });

  test("rejects invalid ribbon stroke options", () => {
    expect(() => exportToSvg(gridGeometry(), { ribbonStroke: { doubleGapRatio: 2 } })).toThrow(/doubleGapRatio/);
  });
});

describe("exportToSvg — project style colors", () => {
  test("palette mode cycles the theme's palette and honors per-strand overrides on strands and bridges", () => {
    const geometry = gridGeometry();
    const style = resolveProjectStyle({ colorMode: "palette", paletteId: "nordic", strandColors: { "1": "#ff00ff" } });
    const svg = exportToSvg(geometry, { style, theme: "dark" });

    const nordic = getPaletteColors("nordic", "dark");
    expect(attr(strandGroup(svg, "strand-0")[0]!, "stroke")).toBe(nordic[0]!);
    expect(attr(strandGroup(svg, "strand-1")[0]!, "stroke")).toBe("#ff00ff");

    const colorByStrand = new Map([
      [geometry.strands[0]!.strandId, nordic[0]!],
      [geometry.strands[1]!.strandId, "#ff00ff"],
    ]);
    const bridgeStrokes = pathsOfClass(svg, "bridge-stroke");
    geometry.bridges.forEach((bridge, i) => {
      expect(attr(bridgeStrokes[i]!, "stroke")).toBe(colorByStrand.get(bridge.overStrandId)!);
    });
  });

  test("single mode paints strands with the style's ink, falling back to the theme ink", () => {
    const custom = exportToSvg(gridGeometry(), { style: resolveProjectStyle({ inkColor: "#123456" }) });
    expect(attr(strandGroup(custom, "strand-0")[0]!, "stroke")).toBe("#123456");

    const dark = exportToSvg(gridGeometry(), { style: resolveProjectStyle(), theme: "dark" });
    expect(attr(strandGroup(dark, "strand-0")[0]!, "stroke")).toBe("#e2e8f0");
  });
});

describe("exportToSvg — corner join", () => {
  test("defaults to round joins without a miter limit", () => {
    const svg = exportToSvg(gridGeometry());
    const paths = svg.match(/<path[^>]*\/>/g)!;
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(attr(p, "stroke-linejoin")).toBe("round");
      expect(p).not.toContain("stroke-miterlimit");
    }
  });

  test("miter joins carry the clamped miter limit on every stroked path", () => {
    const svg = exportToSvg(gridGeometry(), { ribbonStroke: { ribbonStyle: "outlined", cornerJoin: "miter" } });
    const paths = svg.match(/<path[^>]*\/>/g)!;
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(attr(p, "stroke-linejoin")).toBe("miter");
      expect(attr(p, "stroke-miterlimit")).toBe("2.5");
    }
  });
});
