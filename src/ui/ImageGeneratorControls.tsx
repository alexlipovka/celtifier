import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useStore } from "zustand";
import {
  MAX_IMAGE_CELLS,
  addLayerBelow,
  createImageLayer,
  getEditedKnotLayer,
  imageGridSize,
  imageWorldSize,
  withImageTransform,
} from "../core/index.ts";
import type { DocumentData } from "../core/index.ts";
import {
  encodeImageFile,
  getAppliedImageOptions,
  getImagePlacement,
  getMaxImageDetail,
  getReferenceImage,
  startZoneStaging,
  switchImageStyle,
} from "../editor/index.ts";
import type { EditorContext, ImageGeneratorOptions, ImageStyle, ReferenceImage, ZoneSettings } from "../editor/index.ts";
import { createImageLiveUpdater } from "./imageLiveUpdate.ts";
import type { ImageLiveUpdater } from "./imageLiveUpdate.ts";
import { CommittedNumberField, Segmented, SliderRow } from "./inspectorControls.tsx";
import { ZoneAdvancedControls, ZoneFillControls, ZoneSplitControls, ZoneStagingControls, useZonePlan } from "./ZoneControls.tsx";

const STYLE_OPTIONS: readonly { readonly id: ImageStyle; readonly label: string }[] = [
  { id: "rings", label: "Rings" },
  { id: "dots", label: "Dots" },
  { id: "stipple", label: "Stipple" },
  { id: "zones", label: "Zones" },
];

interface ImageSlider {
  readonly key: "brightness" | "contrast" | "background";
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
}

const MIN_DETAIL = 10;
const MIN_SIZE = 100;
const MAX_SIZE = 10000;
/** Stands in for the image until one is chosen. */
const SQUARE = { width: 1, height: 1 };

const SLIDERS: readonly ImageSlider[] = [
  { key: "brightness", label: "Brightness", min: -0.5, max: 0.5, step: 0.05, decimals: 2 },
  { key: "contrast", label: "Contrast", min: 0.25, max: 3, step: 0.05, decimals: 2 },
  { key: "background", label: "Background Cutoff", min: 0, max: 0.6, step: 0.01, decimals: 2 },
];

function withoutZoneEdits(options: ImageGeneratorOptions): ImageGeneratorOptions {
  return { ...options, zones: { ...options.zones, edits: [] } };
}

/** Ends the drag on release anywhere on the page, since the pointer may leave the slider. */
function useImageLiveUpdater(ctx: EditorContext): ImageLiveUpdater {
  const ref = useRef<ImageLiveUpdater | null>(null);
  ref.current ??= createImageLiveUpdater(ctx);
  const updater = ref.current;
  useEffect(() => {
    window.addEventListener("pointerup", updater.endDrag);
    window.addEventListener("pointercancel", updater.endDrag);
    return () => {
      window.removeEventListener("pointerup", updater.endDrag);
      window.removeEventListener("pointercancel", updater.endDrag);
      updater.endDrag();
    };
  }, [updater]);
  return updater;
}

interface ImageGeneratorControlsProps {
  readonly ctx: EditorContext;
  readonly options: ImageGeneratorOptions;
  readonly setOptions: (options: ImageGeneratorOptions) => void;
  readonly onApplied: () => void;
}

/** The image layer the generator reads: the chosen one, else the one the knot was generated over, else the active or top image. */
function pickSourceLayerId(document: DocumentData, chosenId: string | null, generatedOverId: string | null): string | null {
  const images = document.layers.filter((layer) => layer.kind === "image");
  const has = (id: string | null): boolean => images.some((layer) => layer.id === id);
  if (has(chosenId)) {
    return chosenId;
  }
  if (has(generatedOverId)) {
    return generatedOverId;
  }
  return has(document.activeLayerId) ? document.activeLayerId : (images.at(-1)?.id ?? null);
}

export function ImageGeneratorControls({ ctx, options, setOptions, onApplied }: ImageGeneratorControlsProps) {
  const document = useStore(ctx.doc, (s) => s.document);
  const generator = useStore(ctx.doc, (s) => s.project.generator);
  // The pixels of a picture arrive after it is decoded.
  useStore(ctx.assets, (s) => s.assets);
  const isWeaving = useStore(ctx.transient, (s) => s.weavingImageId !== null);
  const zoneDraft = useStore(ctx.transient, (s) => s.zoneDraft);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const imageLayers = document.layers.filter((layer) => layer.kind === "image").toReversed();
  const generatedOverId = getImagePlacement(ctx.doc.getState().project)?.imageId ?? null;
  const sourceId = pickSourceLayerId(document, chosenId, generatedOverId);
  const image = getReferenceImage(ctx, sourceId);
  const imageId = image?.id ?? null;

  const updater = useImageLiveUpdater(ctx);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestLoadRef = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Undo and redo change what the mesh was built with; mid-drag the mesh lags behind the slider instead.
  useEffect(() => {
    const applied = getAppliedImageOptions(ctx.doc.getState().project, getReferenceImage(ctx, imageId));
    if (applied !== null && !updater.isDragging()) {
      setOptions(applied);
    }
  }, [ctx, generator, imageId, setOptions, updater]);

  // Edits are places on one picture, so they mean nothing on another.
  const editedImageRef = useRef(imageId);
  useEffect(() => {
    const wasOther = editedImageRef.current !== null && imageId !== null && editedImageRef.current !== imageId;
    editedImageRef.current = imageId ?? editedImageRef.current;
    const isApplied = getImagePlacement(ctx.doc.getState().project)?.imageId === imageId;
    if (wasOther && !isApplied && optionsRef.current.zones.edits.length > 0) {
      setOptions(withoutZoneEdits(optionsRef.current));
    }
  }, [ctx, imageId, setOptions]);

  /** The options with the size the layer has now, as it may have been resized on the canvas. */
  const optionsFor = (source: ReferenceImage, base: ImageGeneratorOptions): ImageGeneratorOptions => ({
    ...base,
    size: Math.max(source.width, source.height),
  });

  const update = (patch: Partial<ImageGeneratorOptions>): void => {
    const next = { ...(image === null ? options : optionsFor(image, options)), ...patch };
    setOptions(next);
    if (image !== null) {
      updater.update(image, next);
    }
  };

  const updateZones = (zones: ZoneSettings): void => update({ zones });

  const shape = image ?? SQUARE;
  const world = image ?? imageWorldSize(SQUARE, options.size);
  const resize = (side: "width" | "height", length: number): void => {
    const wanted = (length * Math.max(shape.width, shape.height)) / shape[side];
    const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, wanted));
    if (image === null || size === Math.max(image.width, image.height)) {
      return;
    }
    const doc = ctx.doc.getState();
    if (getImagePlacement(doc.project)?.imageId === image.id) {
      update({ size });
    } else {
      setOptions({ ...options, size });
      doc.setDocument(withImageTransform(doc.document, image.id, imageWorldSize(image, size)));
    }
  };

  const raster = image?.raster ?? SQUARE;
  const isZones = options.style === "zones";
  const plan = useZonePlan(ctx, image, options);
  const maxDetail = getMaxImageDetail(raster, options.style);
  const detail = Math.min(options.detail, maxDetail);
  const grid = imageGridSize(raster, detail);
  const sliderTx = { start: updater.beginDrag, finish: updater.endDrag };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) {
      return;
    }
    const load = ++latestLoadRef.current;
    try {
      const encoded = await encodeImageFile(file);
      const assetId = await ctx.assets.getState().add({ name: encoded.name, dataUrl: encoded.dataUrl });
      const loadedRaster = ctx.assets.getState().assets[assetId]?.raster;
      if (load !== latestLoadRef.current) {
        return;
      }
      if (!loadedRaster) {
        throw new Error("Could not read that file as an image");
      }
      const current = ctx.doc.getState().document;
      const size = imageWorldSize(encoded, optionsRef.current.size);
      const name = encoded.name.replace(/\.[a-z0-9]+$/i, "").trim() || undefined;
      const layer = createImageLayer({ assetId, x: 0, y: 0, ...size }, current, name);
      // Under the knot being edited, so the knot is drawn on top of its picture.
      const withLayer = (doc: DocumentData): DocumentData => addLayerBelow(doc, layer, getEditedKnotLayer(doc).id);
      const source: ReferenceImage = { id: layer.id, name: layer.name, ...size, raster: loadedRaster };
      setChosenId(layer.id);
      const isApplied = updater.generate(source, withoutZoneEdits(optionsRef.current), withLayer);
      if (typeof isApplied !== "boolean") {
        // The picture is there already; its zones follow.
        onApplied();
      } else if (isApplied) {
        onApplied();
      } else {
        ctx.doc.getState().setDocument(withLayer(ctx.doc.getState().document));
      }
    } catch (err) {
      ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : String(err));
    }
  };

  if (zoneDraft !== null) {
    return <ZoneStagingControls ctx={ctx} draft={zoneDraft} onApplied={onApplied} />;
  }
  const canEditZones = image !== null && !isWeaving;
  return (
    <>
      {imageLayers.length > 0 && (
        <label className="studio-field-row">
          <span className="studio-field-label">Image layer</span>
          <select
            className="studio-select"
            aria-label="Image layer to generate from"
            value={sourceId ?? ""}
            onChange={(e) => setChosenId(e.target.value)}
          >
            {imageLayers.map((layer) => (
              <option key={layer.id} value={layer.id}>
                {layer.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        className="studio-btn studio-btn-subtle studio-btn-block studio-file-btn"
        title="Add a picture as a new image layer and generate from it"
        onClick={() => fileInputRef.current?.click()}
      >
        <span>{imageLayers.length > 0 ? "Add Image…" : "Choose Image…"}</span>
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="studio-sr-only"
        tabIndex={-1}
        aria-label="Image file"
        onChange={handleFileChange}
      />
      <p className="studio-note">
        The knot is generated over the image layer. Move, resize or rotate the layer, then generate again.
      </p>
      <Segmented
        label="Style"
        options={STYLE_OPTIONS}
        value={options.style}
        onChange={(style) => update(switchImageStyle(options, style))}
      />
      {isZones && (
        <ZoneSplitControls
          plan={plan}
          image={image}
          zones={options.zones}
          tx={sliderTx}
          onChange={updateZones}
          onEdit={canEditZones ? () => void startZoneStaging(ctx, image.id, options) : null}
        />
      )}
      <div className="studio-grid-2" title="Proportions follow the image">
        {(["width", "height"] as const).map((side) => (
          <CommittedNumberField
            key={side}
            label={side === "width" ? "Width" : "Height"}
            step={10}
            value={Math.round(world[side])}
            disabled={image === null}
            onCommit={(length) => resize(side, length)}
          />
        ))}
      </div>
      <SliderRow
        label="Detail"
        title={`Grid laid over the image. More cells follow it more closely, with finer ribbons.${
          isZones ? "" : ` The limit is ${MAX_IMAGE_CELLS} cells, to keep editing responsive.`
        }`}
        min={MIN_DETAIL}
        max={maxDetail}
        step={1}
        decimals={0}
        display={image === null ? undefined : `${grid.cols} × ${grid.rows} cells`}
        value={detail}
        tx={sliderTx}
        onChange={(value) => update({ detail: value })}
      />
      {SLIDERS.map(({ key, ...slider }) => (
        <SliderRow
          key={key}
          {...slider}
          value={options[key]}
          tx={sliderTx}
          onChange={(value) => update({ [key]: value })}
        />
      ))}
      <label className="studio-switch-row">
        <span>Invert</span>
        <input type="checkbox" checked={options.invert} onChange={(e) => update({ invert: e.target.checked })} />
      </label>
      {isZones && (
        <>
          <ZoneFillControls plan={plan} zones={options.zones} onChange={updateZones} />
          <ZoneAdvancedControls zones={options.zones} tx={sliderTx} onChange={updateZones} />
        </>
      )}
      <button
        type="button"
        className="studio-btn studio-btn-primary studio-btn-block"
        disabled={image === null || isWeaving}
        aria-live="polite"
        title="Rebuild the mesh from the image, replacing any edits"
        onClick={async () => {
          if (image !== null && (await updater.generate(image, optionsFor(image, options)))) {
            onApplied();
          }
        }}
      >
        {isWeaving ? "Weaving…" : "Generate"}
      </button>
    </>
  );
}
