import { DEFAULT_RIBBON_STROKE_STYLE, resolveRibbonStrokeStyle } from "../style/index.ts";
import type {
  BaseplateMode,
  Extrusion3dOptions,
  ExtrusionProfile,
  MeshQuality,
  ResolvedExtrusion3dOptions,
} from "./types.ts";

export interface MeshQualityConfig {
  readonly chordRatio: number;
  readonly minSamplesPerSpan: number;
  readonly domeSegments: number;
  readonly tubeSegments: number;
  readonly circleBaseplateSegments: number;
  readonly cornerTurnSteps: number;
}

const QUALITY_CONFIGS: Readonly<Record<MeshQuality, MeshQualityConfig>> = {
  draft: {
    chordRatio: 0.035,
    minSamplesPerSpan: 4,
    domeSegments: 8,
    tubeSegments: 10,
    circleBaseplateSegments: 32,
    cornerTurnSteps: 4,
  },
  standard: {
    chordRatio: 0.012,
    minSamplesPerSpan: 8,
    domeSegments: 14,
    tubeSegments: 16,
    circleBaseplateSegments: 64,
    cornerTurnSteps: 6,
  },
  fine: {
    chordRatio: 0.004,
    minSamplesPerSpan: 12,
    domeSegments: 24,
    tubeSegments: 24,
    circleBaseplateSegments: 128,
    cornerTurnSteps: 10,
  },
};

export function getMeshQualityConfig(quality: MeshQuality): MeshQualityConfig {
  return QUALITY_CONFIGS[quality];
}

export const EXTRUSION_PROFILES: readonly ExtrusionProfile[] = ["flat", "beveled", "dome", "tube"];
export const BASEPLATE_MODES: readonly BaseplateMode[] = ["none", "silhouette", "rectangle", "circle"];
export const MESH_QUALITIES: readonly MeshQuality[] = ["draft", "standard", "fine"];

const VALID_PROFILES: ReadonlySet<ExtrusionProfile> = new Set(EXTRUSION_PROFILES);
const VALID_BASEPLATES: ReadonlySet<BaseplateMode> = new Set(BASEPLATE_MODES);
const VALID_QUALITIES: ReadonlySet<MeshQuality> = new Set(MESH_QUALITIES);

export const DEFAULT_EXTRUSION_3D_OPTIONS: ResolvedExtrusion3dOptions = {
  profile: "dome",
  thickness: 6,
  weaveHeight: 5,
  baseplate: "none",
  baseplateThickness: 4,
  baseplateMargin: 8,
  quality: "standard",
  ribbonStroke: DEFAULT_RIBBON_STROKE_STYLE,
};

export function isExtrusionProfile(value: unknown): value is ExtrusionProfile {
  return typeof value === "string" && VALID_PROFILES.has(value as ExtrusionProfile);
}

export function isBaseplateMode(value: unknown): value is BaseplateMode {
  return typeof value === "string" && VALID_BASEPLATES.has(value as BaseplateMode);
}

export function isMeshQuality(value: unknown): value is MeshQuality {
  return typeof value === "string" && VALID_QUALITIES.has(value as MeshQuality);
}

function assertPositiveFinite(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a finite number > 0, received ${String(value)}`);
  }
}

function assertNonNegativeFinite(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number >= 0, received ${String(value)}`);
  }
}

/** Merge partial 3D extrusion options with defaults and validate all fields. */
export function resolveExtrusion3dOptions(
  options?: Extrusion3dOptions,
): ResolvedExtrusion3dOptions {
  const profile = options?.profile ?? DEFAULT_EXTRUSION_3D_OPTIONS.profile;
  if (!isExtrusionProfile(profile)) {
    throw new Error(
      `profile must be "flat", "beveled", "dome", or "tube", received ${String(profile)}`,
    );
  }

  const baseplate = options?.baseplate ?? DEFAULT_EXTRUSION_3D_OPTIONS.baseplate;
  if (!isBaseplateMode(baseplate)) {
    throw new Error(
      `baseplate must be "none", "silhouette", "rectangle", or "circle", received ${String(baseplate)}`,
    );
  }

  const quality = options?.quality ?? DEFAULT_EXTRUSION_3D_OPTIONS.quality;
  if (!isMeshQuality(quality)) {
    throw new Error(`quality must be "draft", "standard", or "fine", received ${String(quality)}`);
  }

  const thickness = options?.thickness ?? DEFAULT_EXTRUSION_3D_OPTIONS.thickness;
  assertPositiveFinite(thickness, "thickness");

  const weaveHeight = options?.weaveHeight ?? DEFAULT_EXTRUSION_3D_OPTIONS.weaveHeight;
  assertNonNegativeFinite(weaveHeight, "weaveHeight");

  const baseplateThickness =
    options?.baseplateThickness ?? DEFAULT_EXTRUSION_3D_OPTIONS.baseplateThickness;
  assertPositiveFinite(baseplateThickness, "baseplateThickness");

  const baseplateMargin = options?.baseplateMargin ?? DEFAULT_EXTRUSION_3D_OPTIONS.baseplateMargin;
  assertNonNegativeFinite(baseplateMargin, "baseplateMargin");

  return {
    profile,
    thickness,
    weaveHeight,
    baseplate,
    baseplateThickness,
    baseplateMargin,
    quality,
    ribbonStroke: resolveRibbonStrokeStyle(options?.ribbonStroke),
  };
}
