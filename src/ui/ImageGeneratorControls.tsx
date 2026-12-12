import { useEffect, useRef } from "react";
import type { ChangeEvent } from "react";
import { useStore } from "zustand";
import { MAX_IMAGE_CELLS, imageGridSize, imageWorldSize, maxImageDetail } from "../core/index.ts";
import type { ImageMeshStyle } from "../core/index.ts";
import { getAppliedImageOptions, loadReferenceImage } from "../editor/index.ts";
import type { EditorContext, ImageGeneratorOptions } from "../editor/index.ts";
import { createImageLiveUpdater } from "./imageLiveUpdate.ts";
import type { ImageLiveUpdater } from "./imageLiveUpdate.ts";
import { CommittedNumberField, Segmented, SliderRow } from "./inspectorControls.tsx";

const STYLE_OPTIONS: readonly { readonly id: ImageMeshStyle; readonly label: string }[] = [
  { id: "rings", label: "Rings" },
  { id: "dots", label: "Dots" },
  { id: "stipple", label: "Stipple" },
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

export function ImageGeneratorControls({ ctx, options, setOptions, onApplied }: ImageGeneratorControlsProps) {
  const image = useStore(ctx.transient, (s) => s.referenceImage);
  const showReferenceImage = useStore(ctx.ui, (s) => s.showReferenceImage);
  const updater = useImageLiveUpdater(ctx);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestLoadRef = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Undo and redo change what the mesh was built with; mid-drag the mesh lags behind the slider instead.
  const generator = useStore(ctx.doc, (s) => s.project.generator);
  useEffect(() => {
    const applied = getAppliedImageOptions(ctx.doc.getState().project, image);
    if (applied !== null && !updater.isDragging()) {
      setOptions(applied);
    }
  }, [ctx, generator, image, setOptions, updater]);

  const update = (patch: Partial<ImageGeneratorOptions>): void => {
    const next = { ...options, ...patch };
    setOptions(next);
    if (image !== null) {
      updater.update(image, next);
    }
  };

  const shape = image ?? SQUARE;
  const world = imageWorldSize(shape, options.size);
  const resize = (side: "width" | "height", length: number): void => {
    const wanted = (length * Math.max(shape.width, shape.height)) / shape[side];
    const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, wanted));
    if (size !== options.size) {
      update({ size });
    }
  };

  const raster = image?.raster ?? SQUARE;
  const maxDetail = maxImageDetail(raster);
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
      const loaded = await loadReferenceImage(file);
      if (load !== latestLoadRef.current) {
        return;
      }
      ctx.transient.getState().setReferenceImage(loaded);
      if (updater.generate(loaded, optionsRef.current)) {
        onApplied();
      }
    } catch (err) {
      ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <button
        type="button"
        className="studio-btn studio-btn-subtle studio-btn-block studio-file-btn"
        title={image?.name ?? "Choose an image"}
        onClick={() => fileInputRef.current?.click()}
      >
        <span>{image?.name ?? "Choose Image…"}</span>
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
      <label className="studio-switch-row">
        <span>Show Image</span>
        <input
          type="checkbox"
          checked={showReferenceImage}
          onChange={(e) => ctx.ui.getState().setShowReferenceImage(e.target.checked)}
        />
      </label>
      <Segmented
        label="Style"
        options={STYLE_OPTIONS}
        value={options.style}
        onChange={(style) => update({ style })}
      />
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
        title={`Grid laid over the image. More cells follow it more closely, with finer ribbons; the limit is ${MAX_IMAGE_CELLS} cells, to keep editing responsive.`}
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
      <button
        type="button"
        className="studio-btn studio-btn-primary studio-btn-block"
        disabled={image === null}
        title="Rebuild the mesh from the image, replacing any edits"
        onClick={() => {
          if (image !== null && updater.generate(image, options)) {
            onApplied();
          }
        }}
      >
        Generate
      </button>
    </>
  );
}
