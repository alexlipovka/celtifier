import { describe, expect, test } from "bun:test";
import { generateMatrixMesh, generatePolarRingMesh, generatePrimeKnotMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { dist, pointToSegmentDistance, segmentSegmentIntersection } from "../../math/index.ts";
import type { Vec2 } from "../../math/index.ts";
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

function polylineOf(pathTag: string): Vec2[] {
  return [...attr(pathTag, "d").matchAll(/[ML] (\S+) (\S+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
}

/** Cyclic over/under sequence met along a closed rail, read only from the painted bridges. */
function paintedWeave(rail: readonly Vec2[], bridges: readonly Vec2[][]): string[] {
  const events: { at: number; parity: string }[] = [];
  for (const bridge of bridges) {
    const first = bridge[0]!;
    const last = bridge[bridge.length - 1]!;
    let arc = 0;
    let startAt = -1;
    let endAt = -1;
    const crossedAt: number[] = [];
    rail.forEach((a, i) => {
      const b = rail[(i + 1) % rail.length]!;
      if (startAt < 0 && pointToSegmentDistance(first, a, b) < 1e-3) startAt = arc + dist(a, first);
      if (endAt < 0 && pointToSegmentDistance(last, a, b) < 1e-3) endAt = arc + dist(a, last);
      for (let k = 1; k < bridge.length; k++) {
        const hit = segmentSegmentIntersection(a, b, bridge[k - 1]!, bridge[k]!);
        if (hit) crossedAt.push(arc + dist(a, hit));
      }
      arc += dist(a, b);
    });
    const runsAlongRail = startAt >= 0 && endAt >= 0;
    if (runsAlongRail) {
      const span = (endAt - startAt + arc) % arc;
      events.push({ at: (startAt + span / 2) % arc, parity: "over" });
      const under = crossedAt.find((at) => (at - startAt + arc + 0.01) % arc > span + 0.02);
      if (under !== undefined) events.push({ at: under, parity: "under" });
    } else if (crossedAt.length > 0) {
      events.push({ at: crossedAt[0]!, parity: "under" });
    }
  }
  return events.sort((a, b) => a.at - b.at).map((e) => e.parity);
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

  test("interlaced ribbons emit 2 closed rails per strand and 4 two-pass rail bridges per crossing", () => {
    const geometry = gridGeometry();
    const svg = exportToSvg(geometry, {
      backgroundColor: "#fafafa",
      style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#aa0000", "1": "#00aa00" } }),
      ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
    });

    // 2 strands -> 2 closed ribbon-rail paths each; railWidth = 10 * (1 - 0.4) * 0.5 = 3
    for (const [strandId, color] of [
      ["strand-0", "#aa0000"],
      ["strand-1", "#00aa00"],
    ] as const) {
      const rails = strandGroup(svg, strandId);
      expect(rails).toHaveLength(2);
      for (const rail of rails) {
        expect(attr(rail, "class")).toBe("ribbon-rail");
        expect(attr(rail, "stroke")).toBe(color);
        expect(attr(rail, "stroke-width")).toBe("3");
        expect(attr(rail, "stroke-linecap")).toBe("round");
        expect(attr(rail, "d")).toMatch(/^M .* Z$/);
      }
      expect(attr(rails[0]!, "d")).not.toBe(attr(rails[1]!, "d"));
    }

    // 4 base crossings -> 16 rail bridges; effectiveGap = min(3, 4 * 0.45) = 1.8 -> haloWidth = 3 + 2 * 1.8 = 6.6
    const halos = pathsOfClass(svg, "bridge-halo");
    const bridgeRails = pathsOfClass(svg, "bridge-rail");
    expect(halos).toHaveLength(16);
    expect(bridgeRails).toHaveLength(16);
    for (const halo of halos) {
      expect(attr(halo, "stroke")).toBe("#fafafa");
      expect(attr(halo, "stroke-width")).toBe("6.6");
      expect(attr(halo, "stroke-linecap")).toBe("butt");
    }
    for (const br of bridgeRails) {
      expect(attr(br, "stroke-width")).toBe("3");
      expect(attr(br, "stroke-linecap")).toBe("butt");
      expect(["#aa0000", "#00aa00"]).toContain(attr(br, "stroke"));
    }
    expect(svg.lastIndexOf('class="bridge-halo"')).toBeLessThan(svg.indexOf('class="bridge-rail"'));

    const transparent = exportToSvg(geometry, {
      ribbonStroke: { ribbonStyle: "interlaced", doubleGapRatio: 0.4 },
    });
    for (const halo of pathsOfClass(transparent, "bridge-halo")) {
      expect(attr(halo, "stroke")).toBe("#ffffff");
    }
  });

  test("every painted interlaced rail alternates over and under on grid, polar and prime knots", () => {
    const meshes = [
      generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300 }),
      generatePolarRingMesh({ rings: 2, sectors: 7 }),
      generatePrimeKnotMesh({ knot: "6_2", size: 400 }),
    ];
    for (const mesh of meshes) {
      const geometry = buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth: 12, crossingGap: 3 });
      const svg = exportToSvg(geometry, { ribbonStroke: { ribbonStyle: "interlaced" } });
      const bridges = pathsOfClass(svg, "bridge-rail").map(polylineOf);
      let met = 0;
      for (const rail of pathsOfClass(svg, "ribbon-rail").map(polylineOf)) {
        const weave = paintedWeave(rail, bridges);
        met += weave.length;
        weave.forEach((parity, i) => expect(parity).not.toBe(weave[(i + 1) % weave.length]!));
      }
      expect(met).toBe(8 * geometry.bridges.length);
    }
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
    for (const ribbonStyle of ["outlined", "interlaced"] as const) {
      const svg = exportToSvg(gridGeometry(), { ribbonStroke: { ribbonStyle, cornerJoin: "miter" } });
      const paths = svg.match(/<path[^>]*\/>/g)!;
      expect(paths.length).toBeGreaterThan(0);
      for (const p of paths) {
        expect(attr(p, "stroke-linejoin")).toBe("miter");
        expect(attr(p, "stroke-miterlimit")).toBe("3.864");
      }
    }
  });
});

describe("exportToSvg — joins that SVG renderers lack", () => {
  /** Corners of a pike are sharp enough to pass the miter limit. */
  function pikeGeometry() {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    return buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth: 18, cornerStyle: "pinched", vertexCornerStyle: "pike" });
  }

  test("miter-clip and arcs corners are drawn as filled outlines inside the viewBox", () => {
    for (const cornerJoin of ["miter-clip", "arcs"] as const) {
      for (const ribbonStyle of ["solid", "outlined", "double", "interlaced"] as const) {
        const svg = exportToSvg(pikeGeometry(), { ribbonStroke: { ribbonStyle, cornerJoin } });
        expect(svg).not.toMatch(/stroke-linejoin="(miter-clip|arcs)"|NaN|Infinity/);
        const filled = strandGroup(svg, "strand-0").filter((p) => attr(p, "fill") !== "none");
        expect(filled.length).toBeGreaterThan(0);
        const [x, y, width, height] = svg.match(/viewBox="([^"]+)"/)![1]!.split(" ").map(Number) as [number, number, number, number];
        const numbers = filled.flatMap((p) => attr(p, "d").match(/-?[\d.]+(e-?\d+)?/g)!.map(Number));
        const xs = numbers.filter((_, i) => i % 2 === 0);
        const ys = numbers.filter((_, i) => i % 2 === 1);
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(x - 1e-6);
        expect(Math.max(...xs)).toBeLessThanOrEqual(x + width + 1e-6);
        expect(Math.min(...ys)).toBeGreaterThanOrEqual(y - 1e-6);
        expect(Math.max(...ys)).toBeLessThanOrEqual(y + height + 1e-6);
      }
    }
  });

  test("a knot without corners stays plain strokes", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 });
    const geometry = buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth: 10 });
    const svg = exportToSvg(geometry, { ribbonStroke: { cornerJoin: "arcs" } });
    for (const p of svg.match(/<path[^>]*\/>/g)!) {
      expect(attr(p, "fill")).toBe("none");
      expect(attr(p, "stroke-linejoin")).toBe("miter");
    }
  });

  test("the miter limit reaches every path, and the viewBox makes room for the longer tips", () => {
    const widthAt = (miterLimit: number): number => {
      const svg = exportToSvg(pikeGeometry(), { ribbonStroke: { cornerJoin: "miter", miterLimit } });
      for (const p of strandGroup(svg, "strand-0")) expect(attr(p, "stroke-miterlimit")).toBe(String(miterLimit));
      return Number(svg.match(/ width="([^"]+)"/)![1]);
    };
    expect(widthAt(6)).toBeGreaterThan(widthAt(2.5) + 10);
  });

  test("bevel is an SVG join of its own", () => {
    const svg = exportToSvg(pikeGeometry(), { ribbonStroke: { cornerJoin: "bevel" } });
    expect(attr(strandGroup(svg, "strand-0")[0]!, "stroke-linejoin")).toBe("bevel");
    expect(svg).not.toContain("stroke-miterlimit");
  });
});

describe("exportToSvg — open strands and endCap", () => {
  test("open strands omit Z, use butt/round linecaps per endCap, and border flat outlined ends", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 2, width: 200, height: 100 });
    const cutEdge = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(cutEdge.id, true);
    const geometry = buildKnotGeometry(mesh, solveKnot(mesh), { ribbonWidth: 10, crossingGap: 3 });

    for (const endCap of ["flat", "round", "square"] as const) {
      const expectedCap = endCap === "flat" ? "butt" : endCap;
      for (const ribbonStyle of ["solid", "outlined", "double", "interlaced"] as const) {
        const svg = exportToSvg(geometry, { ribbonStroke: { ribbonStyle, endCap, outlineWidth: 1.5 } });
        const strandGroupXml = svg.slice(svg.indexOf('<g class="strands">'), svg.indexOf('<g class="bridges">'));
        const strandPaths = strandGroupXml.match(/<path[^>]*\/>/g)!;
        expect(strandPaths.length).toBeGreaterThan(0);
        for (const p of strandPaths) {
          expect(attr(p, "d")).not.toContain("Z");
          expect(attr(p, "stroke-linecap")).toBe(expectedCap);
        }
        if (ribbonStyle === "outlined" && endCap === "flat") {
          const outlineD = attr(pathsOfClass(strandGroupXml, "ribbon-outline")[0]!, "d");
          const fillD = attr(pathsOfClass(strandGroupXml, "ribbon-fill")[0]!, "d");
          expect(fillD).not.toBe(outlineD);
        }
      }
    }
  });
});
