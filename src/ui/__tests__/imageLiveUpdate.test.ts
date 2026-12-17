import { describe, expect, test } from "bun:test";
import { DEFAULT_IMAGE_GENERATOR_OPTIONS, applyGenerator, createEditorContext } from "../../editor/index.ts";
import type { ImageGeneratorOptions, ReferenceImage, ZoneGenerator, ZoneGeneratorResult } from "../../editor/index.ts";
import { createImageLiveUpdater } from "../imageLiveUpdate.ts";

const OPTIONS: ImageGeneratorOptions = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings", detail: 10 };

function flatImage(darkness: number, id = "image-1"): ReferenceImage {
  const raster = {
    width: 10,
    height: 10,
    darkness: new Float32Array(100).fill(darkness),
    alpha: new Float32Array(100).fill(1),
  };
  return { id, name: "flat.png", width: 10, height: 10, raster };
}

function setup() {
  const ctx = createEditorContext();
  const frames: (() => void)[] = [];
  const updater = createImageLiveUpdater(ctx, {
    schedule: (fn) => {
      frames.push(fn);
      return () => void frames.splice(frames.indexOf(fn), 1);
    },
  });
  return {
    ctx,
    updater,
    frames,
    paint: () => frames.splice(0).forEach((fn) => fn()),
    steps: () => ctx.doc.temporal.getState().pastStates.length,
    faces: () => ctx.doc.getState().project.faces.length,
  };
}

describe("image live updater", () => {
  test("a drag repaints at most once per frame and records one undo step", () => {
    const { ctx, updater, frames, paint, steps, faces } = setup();
    const image = flatImage(1);
    expect(updater.generate(image, OPTIONS)).toBe(true);
    expect([faces(), steps()]).toEqual([100, 1]);

    updater.beginDrag();
    updater.update(image, { ...OPTIONS, detail: 11 });
    updater.update(image, { ...OPTIONS, detail: 12 });
    expect(frames).toHaveLength(1);
    expect(faces()).toBe(100);
    paint();
    expect(faces()).toBe(144);

    updater.update(image, { ...OPTIONS, detail: 13 });
    updater.endDrag();
    expect(frames).toHaveLength(0);
    expect([faces(), steps()]).toEqual([169, 2]);
    expect(ctx.doc.getState().inTransaction).toBe(false);

    ctx.doc.getState().undo();
    expect(faces()).toBe(100);
  });

  test("a drag that changes nothing records no undo step", () => {
    const { updater, steps } = setup();
    updater.generate(flatImage(1), OPTIONS);
    updater.beginDrag();
    updater.endDrag();
    expect(steps()).toBe(1);
  });

  test("changes outside a drag apply at once", () => {
    const { updater, steps, faces } = setup();
    updater.generate(flatImage(1), OPTIONS);
    updater.update(flatImage(1), { ...OPTIONS, detail: 12 });
    expect([faces(), steps()]).toEqual([144, 2]);
  });

  test("leaves a project that did not come from the image alone", () => {
    const { ctx, updater } = setup();
    updater.generate(flatImage(1), OPTIONS);
    applyGenerator(ctx, "matrix", { rows: 2, cols: 2 });
    const { project } = ctx.doc.getState();
    updater.update(flatImage(1), { ...OPTIONS, detail: 12 });
    expect(ctx.doc.getState().project).toBe(project);
  });

  test("controls can rescue an image that was too light at first", () => {
    const { ctx, updater, faces } = setup();
    const blank = flatImage(0);
    expect(updater.generate(blank, OPTIONS)).toBe(false);
    expect(ctx.ui.getState().warningMessage).toContain("too light");
    updater.update(blank, { ...OPTIONS, invert: true });
    expect(faces()).toBe(100);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });
});

describe("image live updater with zones", () => {
  const ZONES: ImageGeneratorOptions = { ...OPTIONS, style: "zones", detail: 32 };

  /** Records the weaves that were asked for; each ends when told to. */
  function setupZones() {
    const ctx = createEditorContext();
    const weaves: { readonly steps: number; finish(result: ZoneGeneratorResult): Promise<void> }[] = [];
    let cancels = 0;
    const zones: ZoneGenerator = {
      plan: () => Promise.reject(new Error("not used")),
      prepare: () => Promise.reject(new Error("not used")),
      cancel: () => void cancels++,
      apply: (image, options) => {
        ctx.transient.getState().setWeavingImageId(image.id);
        return new Promise((resolve) =>
          weaves.push({
            steps: options.zones.steps,
            finish: (result) => {
              ctx.transient.getState().setWeavingImageId(null);
              resolve(result);
              return Bun.sleep(0);
            },
          }),
        );
      },
    };
    const updater = createImageLiveUpdater(ctx, undefined, zones);
    return {
      ctx,
      updater,
      weaves: () => weaves.map((w) => w.steps),
      finishLast: (result: ZoneGeneratorResult) => weaves.at(-1)!.finish(result),
      cancels: () => cancels,
    };
  }
  const withSteps = (steps: number): ImageGeneratorOptions => ({ ...ZONES, zones: { ...ZONES.zones, steps } });

  test("a drag weaves once, when it ends", () => {
    const { ctx, updater, weaves } = setupZones();
    updater.generate(flatImage(1), OPTIONS);
    updater.beginDrag();
    updater.update(flatImage(1), withSteps(4));
    updater.update(flatImage(1), withSteps(5));
    expect(weaves()).toEqual([]);
    updater.endDrag();
    expect(weaves()).toEqual([5]);
    expect(ctx.doc.getState().inTransaction).toBe(false);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(1);
  });

  test("controls work on a first weave that is still running, also when a drag stops it", () => {
    const { updater, weaves, cancels } = setupZones();
    void updater.generate(flatImage(1), withSteps(3));
    updater.update(flatImage(1), withSteps(4));
    expect(weaves()).toEqual([3, 4]);
    updater.beginDrag();
    updater.update(flatImage(1), withSteps(5));
    expect(cancels()).toBe(1);
    updater.endDrag();
    expect(weaves()).toEqual([3, 4, 5]);
  });

  test("controls can rescue a picture that could not be woven, but not one that was given up", async () => {
    const { updater, weaves, finishLast } = setupZones();
    const failed = updater.generate(flatImage(1), withSteps(3));
    await finishLast({ ok: false, error: "too narrow" });
    expect(await failed).toBe(false);
    updater.update(flatImage(1), withSteps(2));
    expect(weaves()).toEqual([3, 2]);

    const other = setupZones();
    void other.updater.generate(flatImage(1), withSteps(3));
    await other.finishLast({ ok: false, cancelled: true });
    other.updater.update(flatImage(1), withSteps(2));
    expect(other.weaves()).toEqual([3]);
  });

  test("another style stops a running weave", () => {
    const { ctx, updater, cancels } = setupZones();
    void updater.generate(flatImage(1), ZONES);
    updater.update(flatImage(1), OPTIONS);
    expect(cancels()).toBe(1);
    expect(ctx.doc.getState().project.faces).toHaveLength(100);
  });

  test("the layer of a new picture is there while its zones are woven", () => {
    const { ctx, updater } = setupZones();
    const { document } = ctx.doc.getState();
    void updater.generate(flatImage(1), ZONES, (before) => ({ ...before, background: "#123456" }) as typeof before);
    expect(ctx.doc.getState().document).not.toBe(document);
  });
});
