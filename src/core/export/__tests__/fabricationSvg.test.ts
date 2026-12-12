import { describe, expect, test } from "bun:test";
import { buildKnotFabricationOutlines } from "../../fabrication/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { exportToFabricationSvg as exportFromCoreIndex } from "../../index.ts";
import { solveKnot } from "../../knot/index.ts";
import { add, normalize, pointInPolygon, scale, sub } from "../../math/index.ts";
import type { Vec2 } from "../../math/index.ts";
import { buildInterlacedRailGeometry, buildKnotGeometry } from "../../ribbon/index.ts";
import { getPaletteColors, resolveProjectStyle } from "../../style/index.ts";
import { exportToFabricationSvg } from "../index.ts";

function buildSquareGeometry() {
  const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100, margin: 0 });
  const topology = solveKnot(mesh);
  return {
    topology,
    geometry: buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 4 }),
  };
}

function buildGridGeometry() {
  const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 160, height: 80, margin: 0 });
  const topology = solveKnot(mesh);
  return {
    topology,
    geometry: buildKnotGeometry(mesh, topology, { ribbonWidth: 10, crossingGap: 3 }),
  };
}

function strandGroupPaths(svg: string, groupId: string): string[] {
  const match = svg.match(new RegExp(`<g id="${groupId}">([\\s\\S]*?)</g>`));
  expect(match).not.toBeNull();
  return match![1]!.match(/<path[^>]*\/>/g) ?? [];
}

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  expect(m).not.toBeNull();
  return m![1]!;
}

function parseLoop(d: string): Vec2[] {
  return [...d.matchAll(/[ML] (\S+) (\S+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
}

function loopSegmentSignatureCount(d: string): Map<string, number> {
  // Parse M x y L x y ... Z into undirected edge signatures to verify zero duplicate seams.
  const tokens = d.replaceAll("Z", "").trim().split(/\s+/);
  const pts: string[] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    pts.push(`${tokens[i + 1]},${tokens[i + 2]}`);
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

describe("exportToFabricationSvg — basic output & empty geometry", () => {
  test("is exported from src/core/index.ts and emits standalone hairline SVG", () => {
    expect(exportFromCoreIndex).toBe(exportToFabricationSvg);
    const { geometry, topology } = buildSquareGeometry();
    const expectedFab = buildKnotFabricationOutlines(geometry, { topology });
    const svg = exportToFabricationSvg(geometry, { topology });

    expect(svg).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('<g class="strands">');
    expect(svg).toContain('<g id="strand-0">');

    const paths = svg.match(/<path[^>]*\/>/g) ?? [];
    expect(paths.length).toBe(expectedFab.strands[0]!.hairlineLoops.length);
    for (const p of paths) {
      expect(p).toContain('fill="none"');
      expect(p).toContain('d="M ');
      expect(p).toContain(' Z"');
    }

    const vbMatch = svg.match(/viewBox="([^"]+)"/);
    expect(vbMatch).not.toBeNull();
    const vbParts = vbMatch![1]!.split(/\s+/).map(Number);
    const b = expectedFab.bounds!;
    expect(vbParts[0]).toBeCloseTo(b.minX, 6);
    expect(vbParts[1]).toBeCloseTo(b.minY, 6);
    expect(vbParts[2]).toBeCloseTo(b.maxX - b.minX, 6);
    expect(vbParts[3]).toBeCloseTo(b.maxY - b.minY, 6);
  });

  test("handles empty geometry cleanly", () => {
    const emptyMesh = generateMatrixMesh({ rows: 1, cols: 1 });
    for (const f of [...emptyMesh.getFaces()]) {
      emptyMesh.deleteFace(f.id);
    }
    const emptyTopo = solveKnot(emptyMesh);
    const emptyGeom = buildKnotGeometry(emptyMesh, emptyTopo);

    const svg = exportToFabricationSvg(emptyGeom, { padding: 5 });
    expect(svg).toContain('viewBox="0 0 10 10"');
    expect(svg).toContain('width="10"');
    expect(svg).toContain('height="10"');
    expect(svg).not.toContain("<path ");
  });
});

describe("exportToFabricationSvg — physical units, sizing & validation", () => {
  test("exports physical mm and in dimensions while preserving exact knot-unit viewBox", () => {
    const { geometry, topology } = buildGridGeometry();
    const expectedFab = buildKnotFabricationOutlines(geometry, { topology });
    const b = expectedFab.bounds!;
    const padding = 10;
    const vbWidth = b.maxX - b.minX + 2 * padding;
    const vbHeight = b.maxY - b.minY + 2 * padding;

    const mmSvg = exportToFabricationSvg(geometry, {
      topology,
      padding,
      unit: "mm",
      targetWidth: 200,
    });

    const vbParts = mmSvg.match(/viewBox="([^"]+)"/)![1]!.split(/\s+/).map(Number);
    expect(vbParts[2]).toBeCloseTo(vbWidth, 6);
    expect(vbParts[3]).toBeCloseTo(vbHeight, 6);

    const widthAttr = mmSvg.match(/width="([^"]+)"/)![1]!;
    const heightAttr = mmSvg.match(/height="([^"]+)"/)![1]!;
    expect(widthAttr).toBe("200mm");
    expect(heightAttr.endsWith("mm")).toBe(true);
    const numericHeight = Number.parseFloat(heightAttr);
    expect(numericHeight).toBeCloseTo(200 * (vbHeight / vbWidth), 5);

    const inSvg = exportToFabricationSvg(geometry, {
      topology,
      unit: "in",
      targetWidth: 4,
    });
    expect(inSvg).toContain('width="4in"');
    expect(inSvg).toMatch(/height="[0-9.]+in"/);
  });

  test("escapes XML attributes and validates invalid options", () => {
    const { geometry, topology } = buildSquareGeometry();
    const svg = exportToFabricationSvg(geometry, {
      topology,
      strokeColor: 'red" onclick="alert(1)',
      backgroundColor: "a&b<c>",
    });
    expect(svg).toContain('fill="a&amp;b&lt;c&gt;"');
    expect(svg).not.toContain('onclick="alert(1)"');

    expect(() => exportToFabricationSvg(geometry, { padding: -1 })).toThrow();
    expect(() => exportToFabricationSvg(geometry, { padding: Number.NaN })).toThrow();
    expect(() => exportToFabricationSvg(geometry, { targetWidth: 0 })).toThrow();
    expect(() => exportToFabricationSvg(geometry, { targetWidth: -5 })).toThrow();
    expect(() => exportToFabricationSvg(geometry, { unit: "cm" as "mm" })).toThrow();
    expect(() => exportToFabricationSvg(geometry, { ribbonStroke: { doubleGapRatio: 2 } })).toThrow();
  });
});

describe("exportToFabricationSvg — ribbon styles, appearance, joins & silhouette merge", () => {
  test("filled mode emits per-strand palette colors and overrides with solid closed contours", () => {
    const { geometry, topology } = buildGridGeometry();
    const style = resolveProjectStyle({
      colorMode: "palette",
      paletteId: "nordic",
      strandColors: { "1": "#ff00aa" },
    });
    const nordic = getPaletteColors("nordic", "dark");

    const svg = exportToFabricationSvg(geometry, {
      topology,
      appearance: "filled",
      style,
      theme: "dark",
      backgroundColor: "#0f172a",
    });

    expect(svg).toContain('<rect ');
    expect(svg).toContain('fill="#0f172a"');
    const s0Paths = strandGroupPaths(svg, "strand-0");
    const s1Paths = strandGroupPaths(svg, "strand-1");
    expect(s0Paths.length).toBeGreaterThan(0);
    expect(s1Paths.length).toBeGreaterThan(0);
    for (const p of s0Paths) {
      expect(attr(p, "fill")).toBe(nordic[0]!);
      expect(attr(p, "stroke")).toBe("none");
      expect(attr(p, "fill-rule")).toBe("evenodd");
    }
    for (const p of s1Paths) {
      expect(attr(p, "fill")).toBe("#ff00aa");
    }
  });

  test("outlined mode emits non-duplicated seams in hairline and non-overlapping outline + fill in filled", () => {
    const { geometry, topology } = buildSquareGeometry();
    const hairline = exportToFabricationSvg(geometry, {
      topology,
      appearance: "hairline",
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 2 },
    });
    const hairlinePaths = strandGroupPaths(hairline, "strand-0");
    // 1x1 square outlined loop has outer boundary (outer + inner hole) + inner boundary (outer + inner hole) = 4 loops
    expect(hairlinePaths.length).toBe(4);
    const globalEdgeCounts = new Map<string, number>();
    for (const p of hairlinePaths) {
      const counts = loopSegmentSignatureCount(attr(p, "d"));
      for (const [k, c] of counts) {
        globalEdgeCounts.set(k, (globalEdgeCounts.get(k) ?? 0) + c);
      }
    }
    for (const count of globalEdgeCounts.values()) {
      expect(count).toBe(1);
    }

    const filled = exportToFabricationSvg(geometry, {
      topology,
      appearance: "filled",
      style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#22c55e" } }),
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 2, outlineColor: "#111827" },
    });
    const filledPaths = strandGroupPaths(filled, "strand-0");
    const outlinePaths = filledPaths.filter((p) => attr(p, "class") === "contour-outline");
    const fillPaths = filledPaths.filter((p) => attr(p, "class") === "contour-fill");
    expect(outlinePaths.length).toBeGreaterThan(0);
    expect(fillPaths.length).toBeGreaterThan(0);
    expect(attr(outlinePaths[0]!, "fill")).toBe("#111827");
    expect(attr(fillPaths[0]!, "fill")).toBe("#22c55e");

    // When strandColor === outlineColor in single mode, fill is omitted because outline ring is already hollow
    const singleHollow = exportToFabricationSvg(geometry, {
      topology,
      appearance: "filled",
      strokeColor: "#111827",
      ribbonStroke: { ribbonStyle: "outlined", outlineWidth: 2 },
    });
    const singlePaths = strandGroupPaths(singleHollow, "strand-0");
    expect(singlePaths.some((p) => attr(p, "class") === "contour-fill")).toBe(false);
    expect(singlePaths.some((p) => attr(p, "class") === "contour-outline")).toBe(true);
  });

  test("double ribbon style emits rails in both hairline and filled modes", () => {
    const { geometry, topology } = buildGridGeometry();
    const filled = exportToFabricationSvg(geometry, {
      topology,
      appearance: "filled",
      ribbonStroke: { ribbonStyle: "double", doubleGapRatio: 0.3 },
    });
    const s0Paths = strandGroupPaths(filled, "strand-0");
    expect(s0Paths.length).toBeGreaterThan(0);
    for (const p of s0Paths) {
      expect(attr(p, "class")).toBe("contour-rails");
    }
  });

  test("interlaced rail cuts reach both hairline and filled SVG paths", () => {
    const { topology, geometry } = buildGridGeometry();
    const ribbonStroke = { ribbonStyle: "interlaced", doubleGapRatio: 0.4 } as const;
    const { metrics, rails } = buildInterlacedRailGeometry(geometry, { ...ribbonStroke, topology });

    for (const [appearance, className] of [
      ["hairline", "hairline-cut"],
      ["filled", "contour-rails"],
    ] as const) {
      const svg = exportToFabricationSvg(geometry, { appearance, ribbonStroke, topology });
      const loops = geometry.strands.flatMap((strand) =>
        strandGroupPaths(svg, strand.strandId).map((tag) => {
          expect(attr(tag, "class")).toBe(className);
          return parseLoop(attr(tag, "d"));
        }),
      );
      // Four base crossings, each a 2x2 weave with one cut per sub-crossing.
      expect(loops.length).toBe(16);

      const beside = metrics.railHalfWidth + 0.5 * metrics.effectiveGap;
      for (const rail of rails) {
        for (const crossing of rail.subCrossings) {
          const i = rail.arcLengths.findLastIndex((s) => s <= crossing.arcLen);
          const a = rail.points[i]!;
          const b = rail.points[(i + 1) % rail.points.length]!;
          const step = scale(normalize(sub(b, a)), beside / crossing.sinCross);
          for (const pt of [add(crossing.point, step), sub(crossing.point, step)]) {
            expect(loops.some((loop) => pointInPolygon(pt, loop))).toBe(crossing.parity === "over");
          }
        }
      }
    }
  });

  test("mergeSilhouette produces a single silhouette group and cornerJoin miter propagates", () => {
    const { geometry, topology } = buildGridGeometry();
    const merged = exportToFabricationSvg(geometry, {
      topology,
      appearance: "hairline",
      cornerJoin: "miter",
      mergeSilhouette: true,
    });
    expect(merged).toContain('<g id="silhouette">');
    expect(merged).not.toContain('<g id="strand-0">');
    expect(merged).not.toContain('<g id="strand-1">');
    expect(merged).toContain('stroke-linejoin="miter"');
  });
});
