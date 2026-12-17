import { findLayer, findZones, traceZone, zoneAt, ZONE_PIXELS_PER_CELL } from "../../core/index.ts";
import type { ImageLayer, PictureZones, Vec2, ZoneEdit } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { ActionResult } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { getReferenceImage } from "../referenceImage.ts";
import type { ZoneDraftState } from "../transientStore.ts";
import type { ImageGeneratorOptions } from "./generators.ts";
import { getImageFraction } from "./imageTransform.ts";
import { getZoneGenerator, getZoneMeshOptions } from "./zoneGenerator.ts";

/** The image layer whose zones are being edited, or null when it is gone. */
export function getStagedZoneLayer(ctx: EditorContext, draft: ZoneDraftState): ImageLayer | null {
  const layer = findLayer(ctx.doc.getState().document, draft.imageId);
  return layer?.kind === "image" ? layer : null;
}

const outlineCache = new WeakMap<PictureZones, readonly Vec2[][][]>();

/** By zone: its outline as fractions of the picture, holes included (cached per split). */
export function getZoneOutlines(zones: PictureZones): readonly Vec2[][][] {
  let outlines = outlineCache.get(zones);
  if (outlines === undefined) {
    const scaleX = ZONE_PIXELS_PER_CELL / zones.width;
    const scaleY = ZONE_PIXELS_PER_CELL / zones.height;
    outlines = zones.woven.map((_, zone) =>
      traceZone(zones, zone).map((loop) => loop.map(({ x, y }) => ({ x: x * scaleX, y: y * scaleY }))),
    );
    outlineCache.set(zones, outlines);
  }
  return outlines;
}

function splitWithEdits({ raster, picture, options }: Pick<ZoneDraftState, "raster" | "picture" | "options">, edits: readonly ZoneEdit[]): PictureZones {
  const meshOptions = getZoneMeshOptions(options);
  return findZones(raster, picture, meshOptions, { ...meshOptions, edits });
}

/** Start editing the zones of image layer `imageId` by hand, dropping any in-progress interaction. */
export async function startZoneStaging(
  ctx: EditorContext,
  imageId: string,
  options: ImageGeneratorOptions,
): Promise<ActionResult> {
  try {
    const image = getReferenceImage(ctx, imageId);
    if (image === null) {
      throw new Error("The picture is not ready yet");
    }
    const picture = await getZoneGenerator(ctx).prepare(image, options);
    if (getReferenceImage(ctx, imageId) === null) {
      return { ok: false, error: "The picture is gone" };
    }
    const doc = ctx.doc.getState();
    if (doc.inTransaction) {
      doc.cancelTransaction();
    }
    const base = { imageId, raster: image.raster, picture, options };
    const { edits } = options.zones;
    const transient = ctx.transient.getState();
    transient.resetTransientInteractions();
    transient.setZoneDraft({
      ...base,
      edits,
      zones: splitWithEdits(base, edits),
      hoveredZone: null,
      isMerging: false,
      pickedZone: null,
    });
    ctx.ui.getState().clearWarning();
    return { ok: true };
  } catch (err) {
    return fail(ctx, err);
  }
}

function updateDraft(ctx: EditorContext, update: (draft: ZoneDraftState) => Partial<ZoneDraftState>): void {
  const transient = ctx.transient.getState();
  if (transient.zoneDraft !== null) {
    transient.setZoneDraft({ ...transient.zoneDraft, ...update(transient.zoneDraft) });
  }
}

function setEdits(ctx: EditorContext, change: (draft: ZoneDraftState) => readonly ZoneEdit[]): void {
  updateDraft(ctx, (draft) => {
    const edits = change(draft);
    return { edits, zones: splitWithEdits(draft, edits), hoveredZone: null, pickedZone: null };
  });
}

/** Whether a press on `zone` merges the picked zone into it. */
export function canMergeInto({ zones, pickedZone }: Pick<ZoneDraftState, "zones" | "pickedZone">, zone: number): boolean {
  return pickedZone !== null && !zones.transparent[zone] && zones.touching[pickedZone]!.includes(zone);
}

/** Hide or show `zone`; while merging, pick it or merge the picked zone into it. Transparent zones do nothing. */
export function pressZone(ctx: EditorContext, zone: number): void {
  const draft = ctx.transient.getState().zoneDraft;
  if (draft === null || draft.zones.middle[zone] === undefined || draft.zones.transparent[zone]) {
    return;
  }
  const { zones, pickedZone } = draft;
  const at = zones.middle[zone]!;
  if (!draft.isMerging) {
    setEdits(ctx, ({ edits }) => [...edits, { kind: zones.woven[zone] ? "hide" : "show", at }]);
  } else if (pickedZone !== null && canMergeInto(draft, zone)) {
    setEdits(ctx, ({ edits }) => [...edits, { kind: "merge", at: zones.middle[pickedZone]!, to: at }]);
  } else {
    updateDraft(ctx, () => ({ pickedZone: pickedZone === zone ? null : zone }));
  }
}

export function toggleZoneMerging(ctx: EditorContext): void {
  updateDraft(ctx, ({ isMerging }) => ({ isMerging: !isMerging, pickedZone: null }));
}

export function canUndoZoneEdit({ pickedZone, edits }: Pick<ZoneDraftState, "pickedZone" | "edits">): boolean {
  return pickedZone !== null || edits.length > 0;
}

/** Let go of a zone picked for merging, else take back the last edit, also one made before this staging. */
export function undoZoneEdit(ctx: EditorContext): void {
  const draft = ctx.transient.getState().zoneDraft;
  if (draft?.pickedZone != null) {
    updateDraft(ctx, () => ({ pickedZone: null }));
  } else if (draft !== null && draft.edits.length > 0) {
    setEdits(ctx, ({ edits }) => edits.slice(0, -1));
  }
}

export function clearZoneEdits(ctx: EditorContext): void {
  setEdits(ctx, () => []);
}

/** Leave staging with the edits and weave the knot anew, if they changed. */
export async function applyZoneStaging(ctx: EditorContext): Promise<ActionResult> {
  const transient = ctx.transient.getState();
  const draft = transient.zoneDraft;
  if (draft === null) {
    return { ok: false, error: "No zones are being edited" };
  }
  const image = getReferenceImage(ctx, draft.imageId);
  cancelZoneStaging(ctx);
  if (image === null) {
    return fail(ctx, new Error("The picture is gone"));
  }
  const { options, edits } = draft;
  if (edits === options.zones.edits) {
    return { ok: true };
  }
  const next: ImageGeneratorOptions = {
    ...options,
    size: Math.max(image.width, image.height),
    zones: { ...options.zones, edits },
  };
  const ui = ctx.ui.getState();
  ui.setGeneratorSettings({ image: next });
  const result = await getZoneGenerator(ctx).apply(image, next);
  return "cancelled" in result ? { ok: false, error: "Something newer replaced the weave" } : result;
}

/** Leave staging without touching the document. */
export function cancelZoneStaging(ctx: EditorContext): void {
  ctx.transient.getState().setZoneDraft(null);
  ctx.ui.getState().clearWarning();
}

/** The zone at `worldPt`, or null outside the picture and where it is transparent. */
function zoneAtPoint(ctx: EditorContext, draft: ZoneDraftState, worldPt: Vec2): number | null {
  const layer = getStagedZoneLayer(ctx, draft);
  const zone = layer === null ? -1 : zoneAt(draft.zones, getImageFraction(layer, worldPt));
  return zone < 0 || draft.zones.transparent[zone] ? null : zone;
}

export function zonePointerMove(ctx: EditorContext, worldPt: Vec2): void {
  const draft = ctx.transient.getState().zoneDraft;
  if (draft !== null) {
    const hoveredZone = zoneAtPoint(ctx, draft, worldPt);
    if (hoveredZone !== draft.hoveredZone) {
      updateDraft(ctx, () => ({ hoveredZone }));
    }
  }
}

export function clearZoneHover(ctx: EditorContext): void {
  updateDraft(ctx, () => ({ hoveredZone: null }));
}

/** A finished click or tap at `worldPt`. */
export function zoneClick(ctx: EditorContext, worldPt: Vec2): void {
  const draft = ctx.transient.getState().zoneDraft;
  const zone = draft === null ? null : zoneAtPoint(ctx, draft, worldPt);
  if (zone !== null) {
    pressZone(ctx, zone);
  }
}
