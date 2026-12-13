import { applyImageGenerator, getImagePlacement } from "../editor/index.ts";
import type { DocumentData, ProjectData } from "../core/index.ts";
import type { EditorContext, ImageGeneratorOptions, ReferenceImage } from "../editor/index.ts";
import type { LiveEditScheduler } from "./liveEdit.ts";

export interface ImageLiveUpdater {
  /** Build the mesh now as one undo step, together with the layer change `prepare`. Returns whether it succeeded. */
  generate(image: ReferenceImage, options: ImageGeneratorOptions, prepare?: (document: DocumentData) => DocumentData): boolean;
  /** Follow a changed option, if the open project came from `image`. */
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
    const { ok } = applyImageGenerator(ctx, image, options, { live: dragging, draft, prepare });
    failedOn = ok ? null : ctx.doc.getState().project;
    return ok;
  };

  const endDrag = (): void => {
    if (!dragging) {
      return;
    }
    cancelFrame?.();
    cancelFrame = null;
    if (latest !== null) {
      apply(latest.image, latest.options, false);
      latest = null;
    }
    dragging = false;
    ctx.doc.getState().commitTransaction();
  };

  return {
    generate: (image, options, prepare) => {
      endDrag();
      return apply(image, options, false, prepare);
    },
    update(image, options) {
      const { project } = ctx.doc.getState();
      if (getImagePlacement(project)?.imageId !== image.id && project !== failedOn) {
        return;
      }
      if (!dragging) {
        apply(image, options, false);
        return;
      }
      latest = { image, options };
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
