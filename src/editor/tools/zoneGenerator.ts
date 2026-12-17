import { findLayer, getEditedKnotLayer } from "../../core/index.ts";
import type { DocumentData, ImageLayer, ProjectData, ZoneMeshOptions } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import type { ReferenceImage } from "../referenceImage.ts";
import { createZoneWeaver } from "../zones/zoneWeaver.ts";
import type { ZoneWeaver } from "../zones/zoneWeaver.ts";
import { commitImageMesh } from "./generators.ts";
import type { ApplyGeneratorResult } from "./generators.ts";

export interface ZoneGeneratorOptions extends Required<Omit<ZoneMeshOptions, "width" | "height">> {
  readonly style: "zones";
  /** World length of the image's longer side. */
  readonly size: number;
}

/** "cancelled" when something newer took over, which is not worth a warning. */
export type ZoneGeneratorResult = ApplyGeneratorResult | { readonly ok: false; readonly cancelled: true };

export interface ZoneGenerator {
  /**
   * Weave the zones of `image` in the background, then commit them as one undo step, together with the layer change
   * `prepare`. Only the latest call gets to commit, and only if its knot was not edited and its image is still there.
   */
  apply(
    image: ReferenceImage,
    options: ZoneGeneratorOptions,
    prepare?: (document: DocumentData) => DocumentData,
  ): Promise<ZoneGeneratorResult>;
  cancel(): void;
}

const CANCELLED: ZoneGeneratorResult = { ok: false, cancelled: true };

/** Whether `a` and `b` differ at most in what a new mesh keeps: the look of the ribbon. */
function isSameKnot(a: ProjectData, b: ProjectData): boolean {
  const { ribbon, ribbonStroke, style } = a;
  const restyled: ProjectData = { ...b, ribbon, ribbonStroke, style };
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ProjectData>;
  return [...keys].every((key) => a[key] === restyled[key]);
}

function findImageLayer(document: DocumentData, id: string): ImageLayer | null {
  const layer = findLayer(document, id);
  return layer?.kind === "image" ? layer : null;
}

function pickPlacement({ x, y, width, height, rotation }: ImageLayer) {
  return { x, y, width, height, rotation };
}

export function createZoneGenerator(ctx: EditorContext, weaver: ZoneWeaver = createZoneWeaver()): ZoneGenerator {
  let running: AbortController | null = null;

  /** Resolves once no drag is open, as committing would throw its changes away. */
  const waitForDragEnd = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const check = (): void => {
        if (signal.aborted || !ctx.doc.getState().inTransaction) {
          unsubscribe();
          signal.removeEventListener("abort", check);
          if (signal.aborted) {
            reject(signal.reason);
          } else {
            resolve();
          }
        }
      };
      const unsubscribe = ctx.doc.subscribe(check);
      signal.addEventListener("abort", check);
      check();
    });

  const apply: ZoneGenerator["apply"] = async (image, options, prepare) => {
    running?.abort();
    const controller = new AbortController();
    running = controller;
    const { signal } = controller;

    const { document } = ctx.doc.getState();
    const knot = getEditedKnotLayer(document);
    const startLayer = findImageLayer(document, image.id);
    const unsubscribe = ctx.doc.subscribe(({ document: next }) => {
      const layer = findLayer(next, knot.id);
      const hasKnot = layer?.kind === "knot" && isSameKnot(layer.project, knot.project);
      const hasImage = startLayer === null || findImageLayer(next, image.id)?.assetId === startLayer.assetId;
      if (!hasKnot || !hasImage) {
        controller.abort();
      }
    });
    try {
      const woven = await weaver.weave(image.raster, options, signal);
      await waitForDragEnd(signal);
      unsubscribe();

      const layer = findImageLayer(ctx.doc.getState().document, image.id);
      const wasResized = layer !== null && startLayer !== null && layer.width !== startLayer.width;
      return commitImageMesh(ctx, {
        image: layer === null ? image : { ...image, ...pickPlacement(layer) },
        options: wasResized ? { ...options, size: Math.max(layer.width, layer.height) } : options,
        layerId: knot.id,
        prepare,
        build: woven.toMesh,
      });
    } catch (err) {
      return signal.aborted ? CANCELLED : fail(ctx, err);
    } finally {
      unsubscribe();
      if (running === controller) {
        running = null;
      }
    }
  };

  return { apply, cancel: () => running?.abort() };
}
