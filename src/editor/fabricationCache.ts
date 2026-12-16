import { buildKnotFabricationOutlines, resolveFabricationOptions } from "../core/index.ts";
import type {
  FabricationOptions,
  KnotFabricationResult,
  KnotGeometry,
  ResolvedFabricationOptions,
} from "../core/index.ts";
import type { DerivedKnotState } from "./pipeline.ts";

export type FabricationCacheOptions = Pick<
  FabricationOptions,
  "chordTolerance" | "cornerJoin" | "miterLimit" | "mergeSilhouette"
>;

export type FabricationOutlineBuilder = (
  geometry: KnotGeometry,
  options?: FabricationOptions,
) => KnotFabricationResult;

function sameFabricationOptions(a: ResolvedFabricationOptions, b: ResolvedFabricationOptions): boolean {
  return (
    a.chordTolerance === b.chordTolerance &&
    a.cornerJoin === b.cornerJoin &&
    a.miterLimit === b.miterLimit &&
    a.mergeSilhouette === b.mergeSilhouette &&
    a.ribbonStroke.endCap === b.ribbonStroke.endCap &&
    a.ribbonStroke.ribbonStyle === b.ribbonStroke.ribbonStyle &&
    a.ribbonStroke.outlineWidth === b.ribbonStroke.outlineWidth &&
    a.ribbonStroke.doubleGapRatio === b.ribbonStroke.doubleGapRatio
  );
}

/**
 * Lazy fabrication outline cache keyed by `DerivedKnotState.geometryVersion`, `ribbonStroke`
 * geometry fields, and fabrication options. Pays zero cost when not queried.
 */
export class FabricationOutlineCache {
  private readonly builder: FabricationOutlineBuilder;
  private cached: {
    readonly geometryVersion: number;
    readonly options: ResolvedFabricationOptions;
    readonly result: KnotFabricationResult;
  } | null = null;

  constructor(builder: FabricationOutlineBuilder = buildKnotFabricationOutlines) {
    this.builder = builder;
  }

  getOutlines(derived: DerivedKnotState, options?: FabricationCacheOptions): KnotFabricationResult {
    const resolved = resolveFabricationOptions({
      ...options,
      ribbonStroke: derived.project.ribbonStroke,
    });
    const prev = this.cached;
    if (
      prev !== null &&
      prev.geometryVersion === derived.geometryVersion &&
      sameFabricationOptions(prev.options, resolved)
    ) {
      return prev.result;
    }

    const result = this.builder(derived.geometry, {
      ...resolved,
      topology: derived.topology,
    });
    this.cached = {
      geometryVersion: derived.geometryVersion,
      options: resolved,
      result,
    };
    return result;
  }

  clear(): void {
    this.cached = null;
  }
}
