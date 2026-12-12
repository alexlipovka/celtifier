import { describe, expect, test } from "bun:test";
import { DEFAULT_IMAGE_GENERATOR_OPTIONS, applyGenerator, createEditorContext } from "../../editor/index.ts";
import type { ImageGeneratorOptions, ReferenceImage } from "../../editor/index.ts";
import { createImageLiveUpdater } from "../imageLiveUpdate.ts";

const OPTIONS: ImageGeneratorOptions = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings", detail: 10 };

function flatImage(darkness: number, id = "image-1"): ReferenceImage {
  const raster = {
    width: 10,
    height: 10,
    darkness: new Float32Array(100).fill(darkness),
    alpha: new Float32Array(100).fill(1),
  };
  return { id, name: "flat.png", width: 10, height: 10, raster, picture: {} as CanvasImageSource };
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
