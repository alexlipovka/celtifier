import { applyImageGenerator, getImagePlacement, getZoneGenerator } from "../editor/index.ts";
import type { DocumentData, ProjectData } from "../core/index.ts";
import type { EditorContext, ImageGeneratorOptions, ReferenceImage, ZoneGenerator } from "../editor/index.ts";
import type { LiveEditScheduler } from "./liveEdit.ts";

export interface ImageLiveUpdater {
  /**
   * Build the mesh as one undo step, together with the layer change `prepare`. Returns whether it succeeded, for the
   * `zones` style once it is woven; there `prepare` is a step of its own, so the picture shows while it is.
   */
  generate(
    image: ReferenceImage,
    options: ImageGeneratorOptions,
    prepare?: (document: DocumentData) => DocumentData,
  ): boolean | Promise<boolean>;
  /** Follow a changed option, if the open project came from `image` or is about to. Zones wait for a drag to end. */
  update(image: ReferenceImage, options: ImageGeneratorOptions): void;
  /** Group the updates until `endDrag` into one undo step. */
  beginDrag(): void;
  endDrag(): void;
  isDragging(): boolean;
}

/** Runs once per painted frame, so updates never queue up behind a slow mesh. */
export const frameScheduler: LiveEditScheduler = {
  schedule: (fn) => {
    const handle = requestAnimationFrame(fn);
    return () => cancelAnimationFrame(handle);
  },
};

export function createImageLiveUpdater(
  ctx: EditorContext,
  scheduler: LiveEditScheduler = frameScheduler,
  zones: ZoneGenerator = getZoneGenerator(ctx),
): ImageLiveUpdater {
  let dragging = false;
  let latest: { readonly image: ReferenceImage; readonly options: ImageGeneratorOptions } | null = null;
  let cancelFrame: (() => void) | null = null;
  /** Project open when an image last failed, so the controls can still rescue it (e.g. Invert). */
  let failedOn: ProjectData | null = null;

  const apply = (
    image: ReferenceImage,
    options: ImageGeneratorOptions,
    draft: boolean,
    prepare?: (document: DocumentData) => DocumentData,
  ): boolean => {
    zones.cancel();
    const { ok } = applyImageGenerator(ctx, image, options, { live: dragging, draft, prepare });
    failedOn = ok ? null : ctx.doc.getState().project;
    return ok;
  };

  const weave = async (image: ReferenceImage, options: ImageGeneratorOptions): Promise<boolean> => {
    const result = await zones.apply(image, options);
    if (!("cancelled" in result)) {
      failedOn = result.ok ? null : ctx.doc.getState().project;
    }
    return result.ok;
  };

  const endDrag = (): void => {
    if (!dragging) {
      return;
    }
    cancelFrame?.();
    cancelFrame = null;
    const last = latest;
    latest = null;
    if (last !== null && last.options.style !== "zones") {
      apply(last.image, last.options, false);
    }
    dragging = false;
    ctx.doc.getState().commitTransaction();
    if (last?.options.style === "zones") {
      void weave(last.image, last.options);
    }
  };

  const follows = (image: ReferenceImage): boolean => {
    const { project } = ctx.doc.getState();
    return (
      getImagePlacement(project)?.imageId === image.id ||
      project === failedOn ||
      ctx.transient.getState().weavingImageId === image.id ||
      latest?.image.id === image.id
    );
  };

  return {
    generate: (image, options, prepare) => {
      endDrag();
      if (options.style !== "zones") {
        return apply(image, options, false, prepare);
      }
      if (prepare) {
        const doc = ctx.doc.getState();
        doc.setDocument(prepare(doc.document));
      }
      return weave(image, options);
    },
    update(image, options) {
      if (!follows(image)) {
        return;
      }
      if (!dragging) {
        if (options.style === "zones") {
          void weave(image, options);
        } else {
          apply(image, options, false);
        }
        return;
      }
      latest = { image, options };
      if (options.style === "zones") {
        zones.cancel();
        return;
      }
      cancelFrame ??= scheduler.schedule(() => {
        cancelFrame = null;
        if (latest !== null) {
          apply(latest.image, latest.options, true);
        }
      });
    },
    beginDrag() {
      endDrag();
      ctx.doc.getState().beginTransaction();
      dragging = true;
    },
    endDrag,
    isDragging: () => dragging,
  };
}
