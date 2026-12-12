import { describe, expect, test } from "bun:test";
import {
  buildKnotFabricationOutlines,
  buildKnotGeometry,
  buildKnotMesh3d,
  exportToSvg,
  generateMatrixMesh,
  getStrandPasses,
  setPassWidthScale,
  solveKnot,
} from "../index.ts";
import type { CornerStyle, ExtrusionProfile, RibbonStyle, TriangleMesh } from "../index.ts";
import { assertStrictClosedManifold, assertValidFabricationPolygons, polygonPairOverlapArea } from "./e2eAssertions.ts";
import { BODY_SCALES, LEG_SCALES, bodyOverLegKnot } from "./referenceKnots.ts";

const RIBBON_STYLES: readonly RibbonStyle[] = ["solid", "outlined", "double", "interlaced"];
const WIDTH = 14;

/** Every pass painted with a scale that jumps between the extremes from one to the next. */
function unevenKnot(cornerStyle: CornerStyle, strandStyle: "curved" | "straight") {
  const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 });
  const topology = solveKnot(mesh);
  const scales = [0.25, 2, 1, 1.6, 0.5, 2.2, 0.8];
  let i = 0;
  for (const strand of topology.strands) {
    for (const pass of getStrandPasses(mesh, strand)) {
      setPassWidthScale(mesh, pass, scales[i++ % scales.length]!);
    }
  }
  const ribbon = { ribbonWidth: 12, crossingGap: 2, cornerStyle, strandStyle };
  return { mesh, topology, geometry: buildKnotGeometry(mesh, topology, ribbon) };
}

function assertWatertight({ positions, indices }: TriangleMesh): void {
  expect(positions.every(Number.isFinite)).toBe(true);
  const edges = new Set<string>();
  for (let t = 0; t < indices.length; t += 3) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
      edges.add(`${indices[t + a]}:${indices[t + b]}`);
    }
  }
  expect(edges.size).toBe(indices.length);
  expect([...edges].every((edge) => edges.has(edge.split(":").reverse().join(":")))).toBe(true);
}

describe("a thick body over a thin leg (Kaplan & Cohen, Fig. 16)", () => {
  test("SVG: only the strands that change width are filled, all others keep their stroke", () => {
    const { geometry } = bodyOverLegKnot();
    const svg = exportToSvg(geometry);
    const groups = svg.split("<g id=").slice(1).map((group) => group.split("</g>")[0]!);
    const filled = groups.map((group) => group.includes('fill-rule="nonzero"'));
    geometry.strands.forEach((strand, i) => {
      expect(filled[i]).toBe(strand.segments.some((s) => s.taper !== undefined));
    });
    expect(filled.filter(Boolean)).toHaveLength(2);
  });

  for (const strandStyle of ["curved", "straight"] as const) {
    for (const ribbonStyle of RIBBON_STYLES) {
      test(`${strandStyle} ${ribbonStyle}: cut pieces are clean and never overlap`, () => {
        const { geometry, topology } = bodyOverLegKnot({ strandStyle });
        const { strands } = buildKnotFabricationOutlines(geometry, { topology, ribbonStroke: { ribbonStyle } });
        const pieces = strands.map((s) => s.layers.flatMap((l) => l.polygons));
        pieces.forEach(assertValidFabricationPolygons);
        for (let a = 0; a < pieces.length; a++) {
          for (let b = a + 1; b < pieces.length; b++) {
            expect(polygonPairOverlapArea(pieces[a]!, pieces[b]!)).toBeLessThan(1e-3);
          }
        }
      });
    }

    test(`${strandStyle} 3D: the body is four times as wide as the leg where they cross, and both are as thick`, () => {
      const { geometry, topology, crossing } = bodyOverLegKnot({ strandStyle });
      const mesh3d = buildKnotMesh3d(geometry, { topology, profile: "flat", thickness: 4, weaveHeight: 3 });
      const sectionAtCrossing = (strandId: string): { width: number; thickness: number } => {
        const { positions } = mesh3d.strands.find((s) => s.strandId === strandId)!.shells[0]!;
        const { x, y } = crossing.midpoint;
        const along = strandId === crossing.overStrandId ? [1, -1] : [1, 1];
        let [left, right, low, high] = [Infinity, -Infinity, Infinity, -Infinity];
        for (let i = 0; i < positions.length; i += 3) {
          const [dx, dy] = [positions[i]! - x, positions[i + 1]! - y];
          const [s, across] = [(dx * along[0]! + dy * along[1]!) * Math.SQRT1_2, (dx * along[1]! - dy * along[0]!) * Math.SQRT1_2];
          if (Math.abs(s) > 0.5 || Math.abs(across) > 30) continue;
          [left, right] = [Math.min(left, across), Math.max(right, across)];
          [low, high] = [Math.min(low, positions[i + 2]!), Math.max(high, positions[i + 2]!)];
        }
        return { width: right - left, thickness: high - low };
      };
      const body = sectionAtCrossing(crossing.overStrandId);
      const leg = sectionAtCrossing(crossing.underStrandId);
      expect(body.width).toBeCloseTo(BODY_SCALES[0] * WIDTH, 1);
      expect(leg.width).toBeCloseTo(LEG_SCALES[0] * WIDTH, 1);
      expect(body.thickness).toBeCloseTo(4, 1);
      expect(leg.thickness).toBeCloseTo(4, 1);
    });
  }
});

describe("strands whose width changes at every pass", () => {
  for (const strandStyle of ["curved", "straight"] as const) {
    for (const cornerStyle of ["round", "sharp", "pike", "pinched", "arc"] as const) {
      test(`${strandStyle} ${cornerStyle}: fabrication and 3D stay valid in every ribbon style`, () => {
        const { geometry, topology } = unevenKnot(cornerStyle, strandStyle);
        const profiles: readonly ExtrusionProfile[] = ["flat", "dome", "tube", "beveled"];
        RIBBON_STYLES.forEach((ribbonStyle, i) => {
          const ribbonStroke = { ribbonStyle, outlineWidth: 1 };
          expect(exportToSvg(geometry, { ribbonStroke })).not.toContain("NaN");
          const { strands } = buildKnotFabricationOutlines(geometry, { topology, ribbonStroke });
          for (const { layers } of strands) {
            assertValidFabricationPolygons(layers.flatMap((l) => l.polygons));
          }
          const { strands: solids, baseplate } = buildKnotMesh3d(geometry, {
            topology,
            profile: profiles[i]!,
            baseplate: "silhouette",
            ribbonStroke,
            quality: "draft",
          });
          // Rails narrow to a point inside tight cusps, at any width, where their triangles have no area.
          for (const { shells } of solids) shells.forEach(ribbonStyle === "interlaced" ? assertWatertight : assertStrictClosedManifold);
          assertStrictClosedManifold(baseplate!);
        });
      });
    }
  }
});
