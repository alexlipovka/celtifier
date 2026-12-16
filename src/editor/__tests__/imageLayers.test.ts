import { describe, expect, test } from "bun:test";
import { addLayerBelow, createImageLayer, getActiveLayer, withImageTransform } from "../../core/index.ts";
import type { ImageLayer } from "../../core/index.ts";
import {
  DEFAULT_IMAGE_GENERATOR_OPTIONS,
  applyImageGenerator,
  getImagePlacement,
  getReferenceImage,
  addImageLayer,
  addKnotLayer,
  createEditorContext,
  createImageAssetStore,
  deleteLayer,
  dragImageGrip,
  EditorToolController,
  exportDocumentJson,
  getImageCorners,
  getImageRotateGrip,
  getUsedAssetIds,
  importProjectJson,
  pickImageGrip,
  raiseLayer,
  toggleEditedLayerMesh,
  selectLayer,
} from "../index.ts";
import type { ImageAssetDatabase, StoredImageAsset } from "../index.ts";

const PICTURE = { name: "photo.png", dataUrl: "data:image/png;base64,AAAA", width: 200, height: 100 };

function activeImage(ctx: ReturnType<typeof createEditorContext>): ImageLayer {
  const layer = getActiveLayer(ctx.doc.getState().document);
  if (layer.kind !== "image") {
    throw new Error("active layer is not an image");
  }
  return layer;
}

function contextWithImage() {
  const ctx = createEditorContext();
  ctx.transient.getState().setViewportSize({ width: 1000, height: 500 });
  ctx.transient.getState().setCamera({ x: 500, y: 250, zoom: 2 });
  return ctx;
}

describe("image transform maths", () => {
  const frame = { x: 10, y: 20, width: 200, height: 100, rotation: 0 };

  test("grips are picked before the body, and nothing outside", () => {
    expect(pickImageGrip(frame, { x: 10, y: 20 }, 5, 1)).toEqual({ kind: "move" });
    expect(pickImageGrip(frame, { x: 111, y: 71 }, 5, 1)).toEqual({ kind: "corner", index: 2 });
    expect(pickImageGrip(frame, getImageRotateGrip(frame, 1), 5, 1)).toEqual({ kind: "rotate" });
    expect(pickImageGrip(frame, { x: 200, y: 20 }, 5, 1)).toBeNull();
  });

  test("a rotated image is picked in its own frame", () => {
    const turned = { ...frame, rotation: Math.PI / 2 };
    expect(pickImageGrip(turned, { x: 10, y: 110 }, 5, 1)).toEqual({ kind: "move" });
    expect(pickImageGrip(turned, { x: 100, y: 20 }, 5, 1)).toBeNull();
  });

  test("dragging a corner scales about the opposite corner and keeps the proportions", () => {
    const [topLeft, , bottomRight] = getImageCorners(frame);
    const next = { ...frame, ...dragImageGrip(frame, { kind: "corner", index: 2 }, bottomRight!, { x: 310, y: 170 }) };
    expect(next.width / next.height).toBeCloseTo(2);
    expect(next.width).toBeCloseTo(400);
    expect(getImageCorners(next)[0]!.x).toBeCloseTo(topLeft!.x);
    expect(getImageCorners(next)[0]!.y).toBeCloseTo(topLeft!.y);
    const tiny = dragImageGrip(frame, { kind: "corner", index: 2 }, bottomRight!, topLeft!);
    expect(tiny.height).toBeCloseTo(1);
  });

  test("rotation follows the pointer and snaps with Shift", () => {
    const from = { x: 10, y: -80 };
    expect(dragImageGrip(frame, { kind: "rotate" }, from, { x: 110, y: 20 }).rotation).toBeCloseTo(Math.PI / 2);
    expect(dragImageGrip(frame, { kind: "rotate" }, from, { x: 30, y: -80 }, true).rotation).toBeCloseTo(Math.PI / 12);
  });
});

describe("image layers in the editor", () => {
  test("a new image is centred in the view, fits it and becomes active", async () => {
    const ctx = contextWithImage();
    await addImageLayer(ctx, PICTURE);
    const image = activeImage(ctx);
    expect(image).toMatchObject({ name: "photo", x: 0, y: 0, width: 200, height: 100, opacity: 0.5 });
    expect(ctx.assets.getState().assets[image.assetId]).toMatchObject({ name: "photo.png", dataUrl: PICTURE.dataUrl });
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().document.layers).toHaveLength(1);
  });

  test("dragging the active image moves it as one undo step and leaves the knot alone", async () => {
    const ctx = contextWithImage();
    await addImageLayer(ctx, PICTURE);
    const project = ctx.doc.getState().project;
    const steps = ctx.doc.temporal.getState().pastStates.length;
    const tools = new EditorToolController(ctx);
    tools.onPointerDown({ x: 500, y: 250 });
    tools.onPointerMove({ x: 520, y: 250 });
    tools.onPointerMove({ x: 540, y: 270 });
    tools.onPointerUp({ x: 540, y: 270 });
    expect(activeImage(ctx)).toMatchObject({ x: 20, y: 10 });
    expect(ctx.doc.getState().project).toBe(project);
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(steps + 1);

    tools.onPointerDown({ x: 540, y: 270 });
    tools.onPointerMove({ x: 600, y: 270 });
    tools.cancelActiveTool();
    expect(activeImage(ctx)).toMatchObject({ x: 20, y: 10 });
  });

  test("with a knot layer active, the image does not take the pointer", async () => {
    const ctx = contextWithImage();
    await addImageLayer(ctx, PICTURE);
    const image = activeImage(ctx);
    selectLayer(ctx, "knot-1");
    const tools = new EditorToolController(ctx);
    tools.onPointerDown({ x: 500, y: 250 });
    tools.onPointerMove({ x: 540, y: 270 });
    tools.onPointerUp({ x: 540, y: 270 });
    expect(ctx.doc.getState().document.layers[1]).toBe(image);
  });

  test("layer actions: add, reorder, delete", async () => {
    const ctx = contextWithImage();
    ctx.transient.getState().setSelectedVertexIds(["v0"]);
    addKnotLayer(ctx);
    expect(ctx.doc.getState().project.faces).toHaveLength(0);
    expect(ctx.transient.getState().selectedVertexIds).toEqual([]);
    raiseLayer(ctx, "knot-2", -1);
    expect(ctx.doc.getState().document.layers.map((l) => l.id)).toEqual(["knot-2", "knot-1"]);
    deleteLayer(ctx, "knot-2");
    expect(ctx.doc.getState().document.layers.map((l) => l.id)).toEqual(["knot-1"]);
    deleteLayer(ctx, "knot-1");
    expect(ctx.doc.getState().document.layers).toHaveLength(1);
  });

  test("each knot layer hides its own mesh, and a new layer never starts with a hidden one", () => {
    const ctx = contextWithImage();
    const hidden = () => ctx.ui.getState().hiddenMeshLayers;
    addKnotLayer(ctx);
    toggleEditedLayerMesh(ctx);
    expect(hidden()).toEqual(["knot-2"]);
    selectLayer(ctx, "knot-1");
    toggleEditedLayerMesh(ctx);
    expect(hidden()).toEqual(["knot-2", "knot-1"]);

    deleteLayer(ctx, "knot-2");
    addKnotLayer(ctx);
    expect(ctx.doc.getState().document.activeLayerId).toBe("knot-2");
    expect(hidden()).toEqual(["knot-1"]);
  });

  test("a saved file carries the pictures, and opening it restores them", async () => {
    const ctx = contextWithImage();
    await addImageLayer(ctx, PICTURE);
    const json = exportDocumentJson(ctx);
    const other = createEditorContext();
    expect(importProjectJson(other, json)).toEqual({ ok: true });
    await Promise.resolve();
    const image = activeImage(other);
    expect(other.assets.getState().assets[image.assetId]?.dataUrl).toBe(PICTURE.dataUrl);
    expect(other.doc.getState().document).toEqual(ctx.doc.getState().document);
  });
});

describe("image asset store", () => {
  function memoryDatabase(initial: StoredImageAsset[] = []) {
    const rows = new Map(initial.map((asset) => [asset.id, asset]));
    const database: ImageAssetDatabase = {
      getAll: async () => [...rows.values()],
      put: async (asset) => void rows.set(asset.id, asset),
      remove: async (id) => void rows.delete(id),
    };
    return { rows, database };
  }

  test("the same picture gets the same id, and pictures are stored and decoded", async () => {
    const { rows, database } = memoryDatabase();
    const raster = { width: 1, height: 1, darkness: new Float32Array(1), alpha: new Float32Array(1) };
    const store = createImageAssetStore(async (dataUrl) => ({
      picture: { decoded: dataUrl } as unknown as CanvasImageSource,
      raster,
    }));
    await store.getState().open(database, new Set());
    const id = await store.getState().add({ name: "a.png", dataUrl: "data:image/png;base64,AAAA" });
    expect(await store.getState().add({ name: "b.png", dataUrl: "data:image/png;base64,AAAA" })).toBe(id);
    expect(await store.getState().add({ name: "c.png", dataUrl: "data:image/png;base64,BBBB" })).not.toBe(id);
    expect(rows.get(id)).toEqual({ id, name: "a.png", dataUrl: "data:image/png;base64,AAAA" });
    expect(store.getState().assets[id]!.picture).toEqual({ decoded: "data:image/png;base64,AAAA" } as never);
    expect(store.getState().assets[id]!.raster).toBe(raster);
    expect(store.getState().toDocumentAssets()[id]).toEqual({ name: "a.png", dataUrl: "data:image/png;base64,AAAA" });
  });

  test("opening loads the pictures in use and drops the rest", async () => {
    const used = { id: "used", name: "u.png", dataUrl: "data:image/png;base64,AAAA" };
    const stale = { id: "stale", name: "s.png", dataUrl: "data:image/png;base64,BBBB" };
    const { rows, database } = memoryDatabase([used, stale]);
    const store = createImageAssetStore();
    await store.getState().open(database, new Set(["used"]));
    expect(Object.keys(store.getState().assets)).toEqual(["used"]);
    expect([...rows.keys()]).toEqual(["used"]);
    expect(store.getState().assets.used!.picture).toBeNull();
  });

  test("the ids in use come from the image layers", async () => {
    const ctx = contextWithImage();
    await addImageLayer(ctx, PICTURE);
    expect([...getUsedAssetIds(ctx.doc.getState().document)]).toEqual([activeImage(ctx).assetId]);
  });
});

describe("the Image generator and image layers", () => {
  const raster = { width: 10, height: 10, darkness: new Float32Array(100).fill(1), alpha: new Float32Array(100).fill(1) };
  const options = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "rings" as const, detail: 10, size: 400 };

  async function contextWithDecodedImage() {
    const ctx = {
      ...createEditorContext(),
      assets: createImageAssetStore(async () => ({ picture: {} as CanvasImageSource, raster })),
    };
    ctx.transient.getState().setViewportSize({ width: 500, height: 250 });
    await addImageLayer(ctx, { ...PICTURE, width: 100, height: 100 });
    return ctx;
  }

  test("an image layer whose picture is decoded can be generated from; another layer cannot", async () => {
    const ctx = await contextWithDecodedImage();
    const { id } = activeImage(ctx);
    expect(getReferenceImage(ctx, id)).toMatchObject({ id, name: "photo", raster });
    expect(getReferenceImage(ctx, "knot-1")).toBeNull();
    expect(getReferenceImage(createEditorContext(), id)).toBeNull();
  });

  test("the knot is generated over the layer: same centre, size and rotation, in one undo step", async () => {
    const ctx = await contextWithDecodedImage();
    const doc = ctx.doc.getState();
    const { id } = activeImage(ctx);
    doc.setDocument(withImageTransform(doc.document, id, { x: 1000, y: -500, rotation: Math.PI / 2 }));
    const steps = ctx.doc.temporal.getState().pastStates.length;

    expect(applyImageGenerator(ctx, getReferenceImage(ctx, id)!, options)).toEqual({ ok: true });
    expect(ctx.doc.temporal.getState().pastStates).toHaveLength(steps + 1);
    expect(activeImage(ctx)).toMatchObject({ width: 400, height: 400, x: 1000, y: -500 });
    expect(getImagePlacement(ctx.doc.getState().project)).toEqual({ imageId: id, width: 400, height: 400 });

    const { vertices } = ctx.doc.getState().project;
    const xs = vertices.map((v) => v.x);
    const ys = vertices.map((v) => v.y);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(1000, 0);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(-500, 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(400.001);

    ctx.doc.getState().undo();
    expect(activeImage(ctx).width).not.toBe(400);
  });

  test("a layer added with the generation shares its undo step", async () => {
    const ctx = await contextWithDecodedImage();
    const { assetId } = activeImage(ctx);
    const before = ctx.doc.getState().document;
    const layer = createImageLayer({ assetId, x: 0, y: 0, width: 400, height: 400 }, before);
    const source = { id: layer.id, name: layer.name, width: 400, height: 400, raster };
    applyImageGenerator(ctx, source, options, { prepare: (document) => addLayerBelow(document, layer, "knot-1") });
    expect(ctx.doc.getState().document.layers.map((l) => l.id)).toEqual([layer.id, "knot-1", "image-2"]);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().document).toBe(before);
  });
});
