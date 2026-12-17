import { describe, expect, test } from "bun:test";
import {
  addLayerBelow,
  createDocument,
  createImageLayer,
  findLayer,
  generateMatrixMesh,
  withActiveLayer,
  withImageTransform,
} from "../../../core/index.ts";
import type { DocumentData, ImageLayer, ZoneTone } from "../../../core/index.ts";
import {
  DEFAULT_IMAGE_GENERATOR_OPTIONS,
  addKnotLayer,
  createEditorContext,
  createInitialProject,
  createZoneGenerator,
  getAppliedImageOptions,
  getImagePlacement,
} from "../../index.ts";
import type { ImageGeneratorOptions, ReferenceImage, WovenZones, ZoneWeaver } from "../../index.ts";

const OPTIONS: ImageGeneratorOptions = {
  ...DEFAULT_IMAGE_GENERATOR_OPTIONS,
  style: "zones",
  detail: 32,
  size: 400,
};

const raster = { width: 4, height: 3, darkness: new Float32Array(12), alpha: new Float32Array(12) };

/** A weaver that finishes when told to, with a grid of `cols` x 1 over the whole picture. */
function setup() {
  const ctx = createEditorContext();
  const weaves: { readonly signal: AbortSignal; finish(cols: number, unfilled?: readonly ZoneTone[]): Promise<void>; fail(message: string): Promise<void> }[] = [];
  const weaver: ZoneWeaver = {
    plan: () => Promise.reject(new Error("not used")),
    prepare: () => Promise.reject(new Error("not used")),
    weaveJobs: () => Promise.reject(new Error("not used")),
    weave: (_image, _options, signal) =>
      new Promise((resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason));
        weaves.push({
          signal: signal!,
          finish: (cols, unfilled = []) => {
            const assemble: WovenZones["assemble"] = ({ width, height }) => ({
              mesh: generateMatrixMesh({ rows: 1, cols, width, height, origin: { x: -width / 2, y: -height / 2 } }),
              unfilled,
            });
            resolve({ assemble } as WovenZones);
            return Bun.sleep(0);
          },
          fail: (message) => {
            reject(new Error(message));
            return Bun.sleep(0);
          },
        });
      }),
  };

  const start = ctx.doc.getState().document;
  const layer = createImageLayer({ assetId: "a", x: 0, y: 0, width: 400, height: 300 }, start, "pic");
  const withLayer = (document: DocumentData): DocumentData =>
    withActiveLayer(addLayerBelow(document, layer, start.activeLayerId), start.activeLayerId);
  const image: ReferenceImage = { id: layer.id, name: "pic", width: 400, height: 300, raster, x: 0, y: 0, rotation: 0 };
  const doc = () => ctx.doc.getState();
  return {
    ctx,
    doc,
    weaves,
    image,
    layer,
    knotId: start.activeLayerId,
    generator: createZoneGenerator(ctx, weaver),
    addImage: () => doc().setDocument(withLayer(doc().document)),
    imageLayer: () => findLayer(doc().document, layer.id) as ImageLayer,
    faces: () => doc().project.faces.length,
    steps: () => ctx.doc.temporal.getState().pastStates.length,
    setImage: (transform: Parameters<typeof withImageTransform>[2]) =>
      doc().setDocument(withImageTransform(doc().document, layer.id, transform)),
  };
}

const CANCELLED = { ok: false, cancelled: true } as const;

describe("zone generator", () => {
  test("commits a finished weave as one undo step, with the options it was made with", async () => {
    const { ctx, generator, image, addImage, weaves, doc, faces, steps, imageLayer } = setup();
    addImage();
    const before = doc().document;
    const options = { ...OPTIONS, size: 800, zones: { ...OPTIONS.zones, steps: 4 } };
    const done = generator.apply(image, options);
    expect(doc().document).toBe(before);
    expect(ctx.transient.getState().weavingImageId).toBe(image.id);
    await weaves[0]!.finish(5);
    expect(await done).toEqual({ ok: true });
    expect(ctx.transient.getState().weavingImageId).toBeNull();
    expect([faces(), steps()]).toEqual([5, 2]);
    expect(imageLayer()).toMatchObject({ width: 800, height: 600 });
    expect(getImagePlacement(doc().project)).toEqual({ imageId: image.id, width: 800, height: 600 });
    expect(getAppliedImageOptions(doc().project, image)).toEqual(options);
    expect(doc().project.ribbon.ribbonWidth).toBeCloseTo((0.21 * 800) / 32, 6);

    doc().undo();
    expect(doc().document.layers).toEqual(before.layers);
  });

  test("a newer request replaces the running one", async () => {
    const { generator, image, addImage, weaves, faces, steps } = setup();
    addImage();
    const first = generator.apply(image, OPTIONS);
    const second = generator.apply(image, OPTIONS);
    expect(await first).toEqual(CANCELLED);
    await weaves[1]!.finish(7);
    expect(await second).toEqual({ ok: true });
    expect([faces(), steps()]).toEqual([7, 2]);
  });

  test("follows the image layer to where it is when the weave is done", async () => {
    const { generator, image, addImage, setImage, weaves, doc, imageLayer } = setup();
    addImage();
    const done = generator.apply(image, OPTIONS);
    setImage({ x: 1000, y: 50, width: 200, height: 150, rotation: Math.PI / 2 });
    await weaves[0]!.finish(2);
    expect(await done).toEqual({ ok: true });
    const xs = doc().project.vertices.map((v) => v.x);
    const ys = doc().project.vertices.map((v) => v.y);
    expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([925, 1075]);
    expect([Math.min(...ys), Math.max(...ys)].map(Math.round)).toEqual([-50, 150]);
    expect(imageLayer()).toMatchObject({ x: 1000, width: 200, height: 150 });
    expect(doc().project.generator?.options).toMatchObject({ size: 200, width: 200 });
  });

  type Setup = ReturnType<typeof setup>;
  const interruptions: readonly [name: string, interrupt: (s: Setup) => void][] = [
    ["editing the knot", ({ doc }) => void doc().setProject(createInitialProject())],
    ["undoing a change of the knot", ({ doc }) => doc().undo()],
    ["opening another project", ({ doc }) => doc().replaceDocumentAndClearHistory(createDocument(createInitialProject()))],
    [
      "deleting the image layer",
      ({ doc, layer }) => doc().setDocument({ ...doc().document, layers: doc().document.layers.filter((l) => l.id !== layer.id) }),
    ],
    ["the cancel call", ({ generator }) => generator.cancel()],
  ];
  test.each(interruptions)("%s cancels the weave", async (_name, interrupt) => {
    const context = setup();
    const { generator, image, addImage, weaves, doc, ctx } = context;
    addImage();
    doc().setProject({ ...createInitialProject() });
    const done = generator.apply(image, OPTIONS);
    interrupt(context);
    const after = doc().document;
    expect(weaves[0]!.signal.aborted).toBe(true);
    await weaves[0]!.finish(5);
    expect(await done).toEqual(CANCELLED);
    expect(doc().document).toBe(after);
    expect(ctx.ui.getState().warningMessage).toBeNull();
  });

  test("goes to the knot it was started for, and restyling or picking another layer does not stop it", async () => {
    const { ctx, generator, image, addImage, weaves, doc, knotId } = setup();
    addImage();
    const done = generator.apply(image, OPTIONS);
    doc().setRibbonStroke({ ribbonStyle: "double" });
    addKnotLayer(ctx);
    const other = doc().project;
    await weaves[0]!.finish(5);
    expect(await done).toEqual({ ok: true });
    const layer = findLayer(doc().document, knotId);
    expect(layer?.kind === "knot" && [layer.project.faces.length, layer.project.ribbonStroke.ribbonStyle]).toEqual([5, "double"]);
    expect(doc().project).toBe(other);
  });

  test("lowers a detail that is too high for zones", async () => {
    const { generator, image, addImage, weaves, doc } = setup();
    addImage();
    const done = generator.apply(image, { ...OPTIONS, detail: 90 });
    await weaves[0]!.finish(2);
    await done;
    expect(getAppliedImageOptions(doc().project, image)?.detail).toBe(72);
  });

  test("a weave started as a drag ends wins over one that waited for it", async () => {
    const { generator, image, addImage, weaves, doc, faces } = setup();
    addImage();
    const first = generator.apply(image, OPTIONS);
    doc().beginTransaction();
    await weaves[0]!.finish(5);
    doc().commitTransaction();
    const second = generator.apply(image, OPTIONS);
    expect(await first).toEqual(CANCELLED);
    await weaves[1]!.finish(7);
    await second;
    expect(faces()).toBe(7);
  });

  test("waits for an open drag to end instead of undoing it", async () => {
    const { generator, image, addImage, weaves, doc, layer, faces, imageLayer, steps } = setup();
    addImage();
    const before = faces();
    const done = generator.apply(image, OPTIONS);
    doc().beginTransaction();
    doc().updateDocumentLive(withImageTransform(doc().document, layer.id, { x: 70 }));
    await weaves[0]!.finish(5);
    expect(faces()).toBe(before);
    doc().updateDocumentLive(withImageTransform(doc().document, layer.id, { x: 90 }));
    doc().commitTransaction();
    expect(await done).toEqual({ ok: true });
    expect([faces(), imageLayer().x, steps()]).toEqual([5, 90, 3]);
  });

  test("says which zones had no room for their fill, and keeps the knot", async () => {
    const { ctx, generator, image, addImage, weaves, faces } = setup();
    addImage();
    const done = generator.apply(image, OPTIONS);
    await weaves[0]!.finish(5, ["dark", "light"]);
    expect(await done).toEqual({ ok: true });
    expect(faces()).toBe(5);
    expect(ctx.ui.getState().warningMessage).toContain("does not fit into the dark and light zones");
  });

  test("a failed weave shows a warning and changes nothing", async () => {
    const { ctx, generator, image, addImage, weaves, doc } = setup();
    addImage();
    const before = doc().document;
    const done = generator.apply(image, OPTIONS);
    await weaves[0]!.fail("Every zone is too narrow to weave");
    expect(await done).toEqual({ ok: false, error: "Every zone is too narrow to weave" });
    expect(ctx.ui.getState().warningMessage).toBe("Every zone is too narrow to weave");
    expect(doc().document).toBe(before);
  });
});
