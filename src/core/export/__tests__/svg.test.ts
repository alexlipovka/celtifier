import { describe, expect, test } from "bun:test";
import { buildKnotGeometry } from "../../ribbon/index.ts";
import { generateMatrixMesh } from "../../generators/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { cubicBezierBounds } from "../../math/index.ts";
import { resolveProjectStyle } from "../../style/index.ts";
import { exportToSvg } from "../index.ts";

describe("exportToSvg", () => {
  test("emits standalone SVG XML with tight viewBox and grouped closed strand path for 1x1 square", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 100, height: 100, margin: 0 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 10,
      crossingGap: 4,
    });

    const svg = exportToSvg(geometry, { padding: 6 });

    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('<g class="strands">');
    expect(svg).toContain('<g id="strand-0">');
    expect(svg).toContain('<g class="bridges">');

    // Tight viewBox must equal Bezier bounds expanded by padding + ribbonWidth/2 + crossingGap
    const allSegments = geometry.strands.flatMap((s) => s.segments);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const seg of allSegments) {
      const b = cubicBezierBounds(seg);
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    const margin = 6 + 10 / 2 + 4;
    const vbMatch = svg.match(/viewBox="([^"]+)"/);
    expect(vbMatch).not.toBeNull();
    const vbParts = vbMatch![1]!.split(/\s+/).map(Number);
    expect(vbParts).toHaveLength(4);
    expect(vbParts[0]).toBeCloseTo(minX - margin, 6);
    expect(vbParts[1]).toBeCloseTo(minY - margin, 6);
    expect(vbParts[2]).toBeCloseTo(maxX - minX + 2 * margin, 6);
    expect(vbParts[3]).toBeCloseTo(maxY - minY + 2 * margin, 6);

    // Closed cubic Bezier path inside strand-0, no editor chrome
    expect(svg).toMatch(/<g id="strand-0">\s*<path[^>]*d="M [^"]* C [^"]* Z"/);
    expect(svg).not.toContain("grid");
    expect(svg).not.toContain("cursor");
    expect(svg).not.toContain("selection");
  });

  test("emits per-strand colors and two-pass crossing bridges with halo and butt linecap", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 120, height: 120, margin: 0 });
    const topology = solveKnot(mesh);
    const geometry = buildKnotGeometry(mesh, topology, {
      ribbonWidth: 8,
      crossingGap: 3,
    });

    // 2x2 unbroken grid => gcd(2,2) = 2 strands, 4 interior crossings
    expect(topology.loopCount).toBe(2);
    expect(geometry.bridges).toHaveLength(4);

    const svg = exportToSvg(geometry, {
      backgroundColor: "#0f172a",
      style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#38bdf8", "1": "#f472b6" } }),
    });

    expect(svg).toContain('<rect ');
    expect(svg).toContain('fill="#0f172a"');
    expect(svg).toContain('<g id="strand-0">');
    expect(svg).toContain('<g id="strand-1">');
    expect(svg).toContain('stroke="#38bdf8"');
    expect(svg).toContain('stroke="#f472b6"');

    // Halos: stroke-width = 8 + 2*3 = 14, stroke-linecap="butt", stroke="#0f172a"
    const haloMatches = svg.match(/class="bridge-halo"[^>]*\/>/g) ?? [];
    expect(haloMatches).toHaveLength(4);
    for (const halo of haloMatches) {
      expect(halo).toContain('stroke="#0f172a"');
      expect(halo).toContain('stroke-width="14"');
      expect(halo).toContain('stroke-linecap="butt"');
    }

    // Bridge strokes: stroke-width = 8
    const strokeMatches = svg.match(/class="bridge-stroke"[^>]*\/>/g) ?? [];
    expect(strokeMatches).toHaveLength(4);
    for (const stroke of strokeMatches) {
      expect(stroke).toContain('stroke-width="8"');
    }

    // All halos appear before bridge strokes so halos never clip adjacent bridge strokes
    const lastHaloIdx = svg.lastIndexOf('class="bridge-halo"');
    const firstStrokeIdx = svg.indexOf('class="bridge-stroke"');
    expect(lastHaloIdx).toBeLessThan(firstStrokeIdx);
  });

  test("escapes XML attribute values and handles empty geometry and invalid options", () => {
    const emptyMesh = generateMatrixMesh({ rows: 1, cols: 1 });
    for (const f of [...emptyMesh.getFaces()]) {
      emptyMesh.deleteFace(f.id);
    }
    const emptyTopo = solveKnot(emptyMesh);
    const emptyGeom = buildKnotGeometry(emptyMesh, emptyTopo);

    const emptySvg = exportToSvg(emptyGeom, {
      strokeColor: 'red" onclick="alert(1)',
      backgroundColor: "a&b<c>",
      padding: 5,
    });
    expect(emptySvg).toContain('viewBox="0 0 10 10"');
    expect(emptySvg).toContain('fill="a&amp;b&lt;c&gt;"');
    expect(emptySvg).not.toContain('onclick="alert(1)"');

    expect(() => exportToSvg(emptyGeom, { padding: -1 })).toThrow();
    expect(() => exportToSvg(emptyGeom, { padding: Number.NaN })).toThrow();
  });
});
