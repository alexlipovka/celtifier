import { describe, expect, test } from "bun:test";
import { addLayerBelow, createImageLayer, removeLayer, rgbaToImageRaster, withActiveLayer, withImageTransform, zoneAt } from "../../../core/index.ts";
import type { Vec2 } from "../../../core/index.ts";
import {
  DEFAULT_IMAGE_GENERATOR_OPTIONS,
  EditorToolController,
  applyZoneStaging,
  canMergeInto,
  clearZoneEdits,
  createEditorContext,
  exportDocumentJson,
  getAppliedImageOptions,
  getReferenceImage,
  importProjectJson,
  pressZone,
  startZoneStaging,
  worldToScreen,
} from "../../index.ts";
import type { ImageGeneratorOptions } from "../../index.ts";

const OPTIONS: ImageGeneratorOptions = { ...DEFAULT_IMAGE_GENERATOR_OPTIONS, style: "zones", detail: 16, size: 400 };

/** Upright bands, dark to light, with a transparent one at the right. */
const BANDS = { dark: 0.15, middle: 0.4, light: 0.65, clear: 0.9 } as const;
type Band = keyof typeof BANDS;

function bandRaster() {
  const [width, height] = [96, 72];
  const rgba = Array.from({ length: width * height }, (_, i) => {
    const x = (i % width) / width;
    const v = x < 0.27 ? 20 : x < 0.53 ? 110 : 255;
    return [v, v, v, x < 0.79 ? 255 : 0];
  }).flat();
  return rgbaToImageRaster(rgba, width, height);
}

async function setup(placement: Partial<{ x: number; y: number; width: number; height: number; rotation: number }> = {}) {
  const ctx = createEditorContext();
  const doc = () => ctx.doc.getState();
  const start = doc().document;
  const layer = createImageLayer({ assetId: "a", x: 0, y: 0, width: 400, height: 300, ...placement }, start, "pic");
  ctx.assets.setState({ assets: { a: { id: "a", name: "pic", dataUrl: "data:image/png;base64,", picture: null, raster: bandRaster() } } });
  doc().setDocument(withActiveLayer(addLayerBelow(start, layer, start.activeLayerId), start.activeLayerId));
  const controller = new EditorToolController(ctx);
  const draft = () => ctx.transient.getState().zoneDraft!;
  const zoneOf = (band: Band): number => zoneAt(draft().zones, { x: BANDS[band], y: 0.5 });
  const screenOf = (band: Band): Vec2 => {
    const { x, y, width, rotation } = { x: 0, y: 0, width: 400, rotation: 0, ...placement };
    const along = (BANDS[band] - 0.5) * width;
    return worldToScreen({ x: x + along * Math.cos(rotation), y: y + along * Math.sin(rotation) }, ctx.transient.getState().camera);
  };
  const click = (band: Band): void => {
    controller.onPointerDown(screenOf(band));
    controller.onPointerUp(screenOf(band));
  };
  expect(await startZoneStaging(ctx, layer.id, OPTIONS)).toEqual({ ok: true });
  return {
    ctx,
    doc,
    layer,
    controller,
    draft,
    zoneOf,
    screenOf,
    click,
    woven: () => (["dark", "middle", "light"] as const).map((band) => draft().zones.woven[zoneOf(band)]),
    faces: () => doc().project.faces.length,
    steps: () => ctx.doc.temporal.getState().pastStates.length,
  };
}

describe("zone staging", () => {
  test.each([
    ["as it is", {}],
    ["moved and resized", { x: 500, y: -200, width: 1000, height: 750 }],
    ["rotated", { x: 80, y: 40, rotation: 2 }],
  ])("a click hides the zone under it and shows it again, on a picture %s", async (_name, placement) => {
    const { click, woven } = await setup(placement);
    expect(woven()).toEqual([true, true, false]);
    click("dark");
    expect(woven()).toEqual([false, true, false]);
    click("light");
    expect(woven()).toEqual([false, true, true]);
    click("dark");
    expect(woven()).toEqual([true, true, true]);
  });

  test("transparent parts, places beside the picture and drags do nothing", async () => {
    const { controller, click, draft, screenOf } = await setup();
    click("clear");
    controller.onPointerDown({ x: 5000, y: 5000 });
    controller.onPointerUp({ x: 5000, y: 5000 });
    controller.onPointerDown(screenOf("dark"));
    controller.onPointerMove(screenOf("middle"));
    controller.onPointerUp(screenOf("middle"));
    expect(draft().edits).toEqual([]);
  });

  test("marks the zone under the pointer", async () => {
    const { controller, draft, zoneOf, screenOf } = await setup();
    controller.onPointerMove(screenOf("middle"));
    expect(draft().hoveredZone).toBe(zoneOf("middle"));
    controller.onPointerMove(screenOf("clear"));
    expect(draft().hoveredZone).toBeNull();
    // A finger leaves nothing under it once it is lifted.
    controller.onPointerDown(screenOf("clear"), { pointerType: "touch" });
    controller.onPointerMove(screenOf("middle"), { pointerType: "touch" });
    controller.onPointerUp(screenOf("middle"), { pointerType: "touch" });
    expect(draft().hoveredZone).toBeNull();
  });

  test("merges a picked zone into one that touches it, and picks another that does not", async () => {
    const { controller, click, draft, zoneOf } = await setup();
    controller.onKeyDown("m");
    click("dark");
    expect(draft().pickedZone).toBe(zoneOf("dark"));
    expect([canMergeInto(draft(), zoneOf("middle")), canMergeInto(draft(), zoneOf("light"))]).toEqual([true, false]);
    click("light");
    expect(draft().pickedZone).toBe(zoneOf("light"));
    click("light");
    expect(draft().pickedZone).toBeNull();

    click("dark");
    click("middle");
    expect(zoneOf("dark")).toBe(zoneOf("middle"));
    expect(draft()).toMatchObject({ isMerging: true, pickedZone: null });
    expect(draft().edits).toHaveLength(1);
  });

  test("undo lets go of a picked zone, then takes back edits one by one, and leaves the document alone", async () => {
    const { controller, click, draft, woven, steps } = await setup();
    click("dark");
    click("middle");
    controller.onKeyDown("m");
    click("light");
    controller.onKeyDown("Backspace");
    expect([draft().pickedZone, draft().edits.length]).toEqual([null, 2]);
    controller.onHistoryTap("undo");
    expect(woven()).toEqual([false, true, false]);
    controller.onHistoryTap("undo");
    controller.onHistoryTap("undo");
    expect(woven()).toEqual([true, true, false]);
    expect(steps()).toBe(1);
  });

  test("clear all drops every edit, also those from before", async () => {
    const { ctx, click, draft, layer } = await setup();
    click("dark");
    const { edits } = draft();
    await startZoneStaging(ctx, layer.id, { ...OPTIONS, zones: { ...OPTIONS.zones, edits } });
    expect(draft().edits).toHaveLength(1);
    clearZoneEdits(ctx);
    expect(draft().edits).toEqual([]);
  });

  test("Done weaves the knot as one undo step, and the edits survive saving", async () => {
    const { ctx, doc, click, layer, steps } = await setup();
    click("middle");
    const before = steps();
    expect(await applyZoneStaging(ctx)).toEqual({ ok: true });
    expect(ctx.transient.getState().zoneDraft).toBeNull();
    expect(steps()).toBe(before + 1);
    // Only the dark band at the left is woven.
    expect(Math.max(...doc().project.vertices.map((v) => v.x))).toBeLessThan(-80);

    const edits = ctx.ui.getState().generatorSettings.image.zones.edits;
    expect(edits).toMatchObject([{ kind: "hide" }]);
    const image = getReferenceImage(ctx, layer.id);
    expect(getAppliedImageOptions(doc().project, image)?.zones.edits).toEqual(edits);

    const other = createEditorContext();
    expect(importProjectJson(other, exportDocumentJson(ctx)).ok).toBe(true);
    expect(getAppliedImageOptions(other.doc.getState().project, image)?.zones.edits).toEqual(edits);
  });

  test("Done without a change keeps the knot and what was edited on it", async () => {
    const { ctx, doc } = await setup();
    const { project } = doc();
    expect(await applyZoneStaging(ctx)).toEqual({ ok: true });
    expect(doc().project).toBe(project);
  });

  test("Esc leaves without changes; a cancelled pointer does not leave", async () => {
    const { ctx, controller, click, draft, doc } = await setup();
    const { document } = doc();
    click("dark");
    controller.onPointerCancel();
    expect(draft().edits).toHaveLength(1);
    controller.onKeyDown("Escape");
    expect(ctx.transient.getState().zoneDraft).toBeNull();
    expect(doc().document).toBe(document);
    expect(ctx.ui.getState().generatorSettings.image.zones.edits).toEqual([]);
  });

  test("follows a picture that moves meanwhile, and says so when it is gone", async () => {
    const { ctx, doc, layer, zoneOf, draft, controller } = await setup();
    doc().setDocument(withImageTransform(doc().document, layer.id, { x: 1000 }));
    const at = worldToScreen({ x: 1000 + (BANDS.dark - 0.5) * 400, y: 0 }, ctx.transient.getState().camera);
    controller.onPointerMove(at);
    expect(draft().hoveredZone).toBe(zoneOf("dark"));

    pressZone(ctx, zoneOf("dark"));
    doc().setDocument(removeLayer(doc().document, layer.id));
    expect((await applyZoneStaging(ctx)).ok).toBe(false);
    expect(ctx.ui.getState().warningMessage).toContain("picture is gone");
  });
});
