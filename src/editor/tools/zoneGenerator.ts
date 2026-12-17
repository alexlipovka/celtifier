import { MAX_ZONE_DETAIL, findLayer, getEditedKnotLayer } from "../../core/index.ts";
import type { DocumentData, ImageLayer, ProjectData, ZoneMeshOptions, ZonePicture, ZoneTone } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import type { ReferenceImage } from "../referenceImage.ts";
import type { ZonePlan } from "../zones/zoneTasks.ts";
import { createZoneWeaver } from "../zones/zoneWeaver.ts";
import type { ZoneWeaver } from "../zones/zoneWeaver.ts";
import { commitImageMesh } from "./generators.ts";
import type { ApplyGeneratorResult, ImageGeneratorOptions } from "./generators.ts";

/** "cancelled" when something newer took over, which is not worth a warning. */
export type ZoneGeneratorResult = ApplyGeneratorResult | { readonly ok: false; readonly cancelled: true };

export interface ZoneGenerator {
  /**
   * Weave the zones of `image` in the background, then commit them as one undo step. Only the latest call gets to
   * commit, and only if its knot was not edited and its image is still there.
   */
  apply(image: ReferenceImage, options: ImageGeneratorOptions): Promise<ZoneGeneratorResult>;
  /** Split `image` into zones without weaving them. */
  plan(image: ReferenceImage, options: ImageGeneratorOptions): Promise<ZonePlan>;
  /** The scaled picture that the zones of `image` are found in. */
  prepare(image: ReferenceImage, options: ImageGeneratorOptions): Promise<ZonePicture>;
  cancel(): void;
}

const CANCELLED: ZoneGeneratorResult = { ok: false, cancelled: true };

function withDetailInRange(options: ImageGeneratorOptions): ImageGeneratorOptions {
  return { ...options, detail: Math.min(options.detail, MAX_ZONE_DETAIL) };
}

/** What the zones of an image are found and woven with. */
export function getZoneMeshOptions(options: ImageGeneratorOptions): ZoneMeshOptions & { readonly detail: number } {
  const { detail, brightness, contrast, invert, background, zones } = withDetailInRange(options);
  return { ...zones, detail, brightness, contrast, invert, background };
}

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

export function createZoneGenerator(ctx: EditorContext, weaver: ZoneWeaver = getZoneWeaver(ctx)): ZoneGenerator {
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

  const apply: ZoneGenerator["apply"] = async (image, requested) => {
    running?.abort();
    const controller = new AbortController();
    running = controller;
    ctx.transient.getState().setWeavingImageId(image.id);
    const options = withDetailInRange(requested);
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
      const woven = await weaver.weave(image.raster, getZoneMeshOptions(options), signal);
      await waitForDragEnd(signal);
      // Ending a drag can start a newer weave before this one gets its turn.
      signal.throwIfAborted();
      unsubscribe();

      const layer = findImageLayer(ctx.doc.getState().document, image.id);
      const wasResized = layer !== null && startLayer !== null && layer.width !== startLayer.width;
      let unfilled: readonly ZoneTone[] = [];
      const result = commitImageMesh(ctx, {
        image: layer === null ? image : { ...image, ...pickPlacement(layer) },
        options: wasResized ? { ...options, size: Math.max(layer.width, layer.height) } : options,
        layerId: knot.id,
        build: (world) => {
          const assembly = woven.assemble(world);
          unfilled = assembly.unfilled;
          return assembly.mesh;
        },
      });
      if (result.ok && unfilled.length > 0) {
        ctx.ui.getState().setWarningMessage(
          `The fill does not fit into the ${unfilled.join(" and ")} zones; try fewer steps or more detail`,
        );
      }
      return result;
    } catch (err) {
      return signal.aborted ? CANCELLED : fail(ctx, err);
    } finally {
      unsubscribe();
      if (running === controller) {
        running = null;
        ctx.transient.getState().setWeavingImageId(null);
      }
    }
  };

  return {
    apply,
    plan: (image, options) => weaver.plan(image.raster, getZoneMeshOptions(options)),
    prepare: (image, options) => weaver.prepare(image.raster, getZoneMeshOptions(options).detail),
    cancel: () => running?.abort(),
  };
}

const weavers = new WeakMap<EditorContext, ZoneWeaver>();

/** The zone weaver of `ctx`, shared so that pictures and drawn zones use the same workers. */
export function getZoneWeaver(ctx: EditorContext): ZoneWeaver {
  let weaver = weavers.get(ctx);
  if (!weaver) {
    weaver = createZoneWeaver();
    weavers.set(ctx, weaver);
  }
  return weaver;
}

const generators = new WeakMap<EditorContext, ZoneGenerator>();

/** The zone generator of `ctx`, kept apart from the panel so that a weave goes on while the panel is closed. */
export function getZoneGenerator(ctx: EditorContext): ZoneGenerator {
  let generator = generators.get(ctx);
  if (!generator) {
    generator = createZoneGenerator(ctx);
    generators.set(ctx, generator);
  }
  return generator;
}
