import { resolveRibbonParams } from "../curves/index.ts";
import { buildInterlacedRailGeometry } from "../ribbon/index.ts";
import type { KnotGeometry } from "../ribbon/index.ts";
import { buildBaseplateMesh } from "./baseplate.ts";
import { sweepInterlacedRailMeshes } from "./interlacedSweep.ts";
import { getMeshQualityConfig, resolveExtrusion3dOptions } from "./params.ts";
import { mergeBounds3d, resolveStrandZTargets, sweepStrandMeshes } from "./sweep.ts";
import type { BoundingBox3d, Extrusion3dOptions, KnotMesh3d, StrandMesh3d } from "./types.ts";

/** Build watertight 3D swept triangle shells and optional baseplate for `geometry`. */
export function buildKnotMesh3d(
  geometry: KnotGeometry,
  options?: Extrusion3dOptions,
): KnotMesh3d {
  const resolved = resolveExtrusion3dOptions(options);
  const params = resolveRibbonParams(geometry.params);
  const nonEmptyStrands = geometry.strands.filter((s) => s.segments.length > 0);
  if (nonEmptyStrands.length === 0) {
    return {
      options: resolved,
      strands: [],
      baseplate: null,
      bounds: null,
    };
  }

  const qualityCfg = getMeshQualityConfig(resolved.quality);
  const radialSegments =
    resolved.profile === "dome" ? qualityCfg.domeSegments : qualityCfg.tubeSegments;
  const railConfigs =
    resolved.ribbonStroke.ribbonStyle === "double"
      ? (() => {
          const g = resolved.ribbonStroke.doubleGapRatio;
          const halfWidth = params.ribbonWidth * (1 - g) * 0.25;
          const offset = params.ribbonWidth * (1 + g) * 0.25;
          return [
            { halfWidth, uOffset: -offset },
            { halfWidth, uOffset: offset },
          ];
        })()
      : [{ halfWidth: params.ribbonWidth * 0.5, uOffset: 0 }];

  const interlacedShells =
    resolved.ribbonStroke.ribbonStyle === "interlaced"
      ? sweepInterlacedRailMeshes(
          buildInterlacedRailGeometry(geometry, {
            doubleGapRatio: resolved.ribbonStroke.doubleGapRatio,
            cornerJoin: resolved.ribbonStroke.cornerJoin,
            miterLimit: resolved.ribbonStroke.miterLimit,
            topology: options?.topology,
          }),
          resolved.thickness,
          resolved.weaveHeight,
          resolved.profile,
          radialSegments,
          qualityCfg,
          resolved.ribbonStroke.endCap,
        )
      : null;
  const zTargetsByStrand =
    interlacedShells === null
      ? resolveStrandZTargets(geometry, options?.topology, resolved.weaveHeight)
      : null;

  const strands: StrandMesh3d[] = [];
  let knotBounds: BoundingBox3d | null = null;

  for (let i = 0; i < geometry.strands.length; i++) {
    const strand = geometry.strands[i]!;
    if (strand.segments.length === 0) {
      continue;
    }
    const shells =
      interlacedShells?.get(strand.strandId) ??
      sweepStrandMeshes(
        strand,
        zTargetsByStrand!.get(strand.strandId)!,
        params.ribbonWidth,
        resolved.thickness,
        resolved.profile,
        radialSegments,
        qualityCfg,
        railConfigs,
        params.strandStyle === "straight",
        resolved.ribbonStroke.endCap,
      );
    for (const shell of shells) {
      knotBounds = mergeBounds3d(knotBounds, shell.bounds);
    }
    strands.push({
      strandId: strand.strandId,
      strandIndex: i,
      shells,
    });
  }

  const baseplate = buildBaseplateMesh(geometry, strands, knotBounds, resolved);
  const totalBounds = mergeBounds3d(knotBounds, baseplate?.bounds ?? null);

  return {
    options: resolved,
    strands,
    baseplate,
    bounds: totalBounds,
  };
}
