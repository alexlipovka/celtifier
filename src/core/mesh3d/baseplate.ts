import { buildKnotSilhouettePolygons } from "../fabrication/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import { getMeshQualityConfig } from "./params.ts";
import { computeBounds3d } from "./sweep.ts";
import { extrudePolygonsWithHolesToPrism } from "./triangulate.ts";
import type {
  BoundingBox3d,
  ResolvedExtrusion3dOptions,
  StrandMesh3d,
  TriangleMesh,
} from "./types.ts";

function buildRectangleBaseplate(
  bounds: BoundingBox3d,
  margin: number,
  zBottom: number,
  zTop: number,
): TriangleMesh {
  const x0 = bounds.minX - margin;
  const x1 = bounds.maxX + margin;
  const y0 = bounds.minY - margin;
  const y1 = bounds.maxY + margin;

  // 0..3 top (CCW), 4..7 bottom
  const positions = new Float32Array([
    x0, y0, zTop,
    x1, y0, zTop,
    x1, y1, zTop,
    x0, y1, zTop,
    x0, y0, zBottom,
    x1, y0, zBottom,
    x1, y1, zBottom,
    x0, y1, zBottom,
  ]);

  const indices = new Uint32Array([
    // Top (+Z)
    0, 1, 2, 0, 2, 3,
    // Bottom (-Z)
    4, 6, 5, 4, 7, 6,
    // Sides
    1, 0, 4, 1, 4, 5,
    2, 1, 5, 2, 5, 6,
    3, 2, 6, 3, 6, 7,
    0, 3, 7, 0, 7, 4,
  ]);

  return {
    positions,
    indices,
    bounds: computeBounds3d(positions),
  };
}

function buildCircleBaseplate(
  strands: readonly StrandMesh3d[],
  bounds: BoundingBox3d,
  margin: number,
  zBottom: number,
  zTop: number,
  segments: number,
): TriangleMesh {
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  let maxRSq = 0;
  for (const strand of strands) {
    for (const shell of strand.shells) {
      const pos = shell.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i]! - cx;
        const dy = pos[i + 1]! - cy;
        const rSq = dx * dx + dy * dy;
        if (rSq > maxRSq) {
          maxRSq = rSq;
        }
      }
    }
  }
  const radius = Math.sqrt(maxRSq) + margin;
  const n = Math.max(12, segments);

  // Vertex layout: 0 = topCenter, 1..n = topRing, n+1 = botCenter, n+2..2n+1 = botRing
  const positions = new Float32Array((2 * n + 2) * 3);
  positions[0] = cx;
  positions[1] = cy;
  positions[2] = zTop;

  const botCenterIdx = n + 1;
  positions[botCenterIdx * 3] = cx;
  positions[botCenterIdx * 3 + 1] = cy;
  positions[botCenterIdx * 3 + 2] = zBottom;

  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    const x = cx + radius * Math.cos(theta);
    const y = cy + radius * Math.sin(theta);
    const topI = (1 + i) * 3;
    const botI = (botCenterIdx + 1 + i) * 3;
    positions[topI] = x;
    positions[topI + 1] = y;
    positions[topI + 2] = zTop;
    positions[botI] = x;
    positions[botI + 1] = y;
    positions[botI + 2] = zBottom;
  }

  const indices = new Uint32Array(n * 4 * 3);
  let out = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const tA = 1 + i;
    const tB = 1 + next;
    const bA = botCenterIdx + 1 + i;
    const bB = botCenterIdx + 1 + next;

    // Top fan (+Z)
    indices[out++] = 0;
    indices[out++] = tA;
    indices[out++] = tB;

    // Bottom fan (-Z)
    indices[out++] = botCenterIdx;
    indices[out++] = bB;
    indices[out++] = bA;

    // Side wall
    indices[out++] = tB;
    indices[out++] = tA;
    indices[out++] = bA;

    indices[out++] = tB;
    indices[out++] = bA;
    indices[out++] = bB;
  }

  return {
    positions,
    indices,
    bounds: computeBounds3d(positions),
  };
}

/** Build the optional closed 2-manifold baseplate aligned flush beneath `knotBounds.minZ`. */
export function buildBaseplateMesh(
  geometry: KnotGeometry,
  strands: readonly StrandMesh3d[],
  knotBounds: BoundingBox3d | null,
  options: ResolvedExtrusion3dOptions,
): TriangleMesh | null {
  if (options.baseplate === "none" || !knotBounds || strands.length === 0) {
    return null;
  }

  const zTop = knotBounds.minZ;
  const zBottom = zTop - options.baseplateThickness;

  if (options.baseplate === "rectangle") {
    return buildRectangleBaseplate(knotBounds, options.baseplateMargin, zBottom, zTop);
  }

  const qualityCfg = getMeshQualityConfig(options.quality);
  if (options.baseplate === "circle") {
    return buildCircleBaseplate(
      strands,
      knotBounds,
      options.baseplateMargin,
      zBottom,
      zTop,
      qualityCfg.circleBaseplateSegments,
    );
  }

  // "silhouette" — reuse Clipper2 union + margin polygons from src/core/fabrication/
  const chordTol = Math.max(1e-5, geometry.params.ribbonWidth * qualityCfg.chordRatio);
  const polygons = buildKnotSilhouettePolygons(geometry, options.baseplateMargin, {
    chordTolerance: chordTol,
    cornerJoin: options.ribbonStroke.cornerJoin,
    ribbonStroke: options.ribbonStroke,
  });
  return extrudePolygonsWithHolesToPrism(polygons, zBottom, zTop);
}
