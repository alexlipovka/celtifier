import type { ProjectData } from "../export/index.ts";

export const DOCUMENT_SCHEMA_VERSION = 3 as const;

interface LayerBase {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  /** 0 (invisible) to 1 (opaque). */
  readonly opacity: number;
}

/** One independent knot. Its strands never weave with those of another layer. */
export interface KnotLayer extends LayerBase {
  readonly kind: "knot";
  readonly project: ProjectData;
}

/** A picture to trace over. `x`, `y` is its centre in world units and `rotation` is in radians. */
export interface ImageLayer extends LayerBase {
  readonly kind: "image";
  readonly assetId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
}

export type Layer = KnotLayer | ImageLayer;

/** Layers are listed bottom to top. There is always at least one knot layer. */
export interface DocumentData {
  readonly version: typeof DOCUMENT_SCHEMA_VERSION;
  readonly layers: readonly Layer[];
  readonly activeLayerId: string;
}

/** The encoded picture of an image layer, as stored in a saved file. */
export interface DocumentAsset {
  readonly name: string;
  readonly dataUrl: string;
}

export type DocumentAssets = Readonly<Record<string, DocumentAsset>>;
