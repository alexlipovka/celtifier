import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  MAX_ZONE_CELLS,
  MAX_ZONE_STEPS,
  MIN_ZONE_STEPS,
  ZONE_FILLS,
  ZONE_PIXELS_PER_CELL,
  ZONE_TONES,
  estimateZoneCells,
  getZoneTones,
} from "../core/index.ts";
import type { ZoneFill, ZoneSplit, ZoneTone } from "../core/index.ts";
import {
  applyZoneStaging,
  canMergeInto,
  canUndoZoneEdit,
  cancelZoneStaging,
  clearZoneEdits,
  getZoneGenerator,
  getZoneOutlines,
  pressZone,
  toggleZoneMerging,
  undoZoneEdit,
} from "../editor/index.ts";
import type {
  EditorContext,
  ImageGeneratorOptions,
  ReferenceImage,
  ZoneDraftState,
  ZonePlan,
  ZoneSettings,
} from "../editor/index.ts";
import { Segmented, SliderRow } from "./inspectorControls.tsx";
import type { SliderTransaction } from "./inspectorControls.tsx";

const SPLIT_OPTIONS: readonly { readonly id: ZoneSplit; readonly label: string }[] = [
  { id: "tone", label: "Tone" },
  { id: "colour", label: "Colour" },
];

export const FILL_LABELS: Record<ZoneFill, string> = {
  plain: "Plain Weave",
  braids: "Braids",
  loops: "Loops",
  rings: "Rings",
  chains: "Chains",
  hearts: "Hearts",
  medallions: "Medallions",
};

const TONE_LABELS: Record<ZoneTone, string> = { dark: "Dark Zones", middle: "Middle Zones", light: "Light Zones" };

interface ZoneSlider {
  readonly key: Exclude<keyof ZoneSettings, "splitBy" | "steps" | "edits" | "fills">;
  readonly label: string;
  readonly title: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
  readonly unit?: string;
  readonly isShare?: boolean;
}

export const ADVANCED_SLIDERS: readonly ZoneSlider[] = [
  {
    key: "smallestZone",
    label: "Smallest Zone",
    title: "Zones with fewer cells than this join a neighbour",
    min: 1,
    max: 40,
    step: 1,
    decimals: 0,
    unit: " cells",
  },
  { key: "gap", label: "Zone Spacing", title: "Space between zones, in ribbon widths", min: 0, max: 5, step: 0.1, decimals: 1, unit: "×" },
  {
    key: "shading",
    label: "Shading",
    title: "How much the cells inside a zone shrink where the picture is darker",
    min: 0,
    max: 1,
    step: 0.25,
    decimals: 0,
    isShare: true,
  },
  {
    key: "smoothness",
    label: "Smoothness",
    title: "How broad a change of tone must be for the cells to follow it. Lower shows more detail, with more irregular cells",
    min: 1,
    max: 8,
    step: 0.5,
    decimals: 1,
    unit: " cells",
  },
  {
    key: "drift",
    label: "Flow",
    title: "How far cell sizes may stray from the tone so that rows bend smoothly",
    min: 0,
    max: 40,
    step: 2,
    decimals: 0,
    unit: " cells",
  },
  {
    key: "tidy",
    label: "Tidy Ends",
    title: "How far a row may be extended or cut back so that it does not end inside a zone",
    min: 0,
    max: 40,
    step: 5,
    decimals: 0,
    unit: " cells",
  },
  {
    key: "widthVariability",
    label: "Vary Width",
    title: "Makes ribbons thinner in light tones and thicker in dark ones",
    min: 0,
    max: 1,
    step: 0.05,
    decimals: 0,
    isShare: true,
  },
];

/** The zones of `image`, following `options` as closely as they can be worked out; null for other styles. */
export function useZonePlan(ctx: EditorContext, image: ReferenceImage | null, options: ImageGeneratorOptions): ZonePlan | null {
  const [plan, setPlan] = useState<ZonePlan | null>(null);
  const wantedRef = useRef<{ readonly image: ReferenceImage; readonly options: ImageGeneratorOptions } | null>(null);
  const isBusyRef = useRef(false);
  const imageRef = useRef(image);
  imageRef.current = image;
  const raster = options.style === "zones" ? (image?.raster ?? null) : null;

  useEffect(() => {
    if (raster === null) {
      wantedRef.current = null;
      setPlan(null);
      return;
    }
    wantedRef.current = { image: imageRef.current!, options };
    // Stopping a plan costs a worker, so a running one is finished and only the newest wish comes after it.
    const work = async (): Promise<void> => {
      isBusyRef.current = true;
      while (wantedRef.current !== null) {
        const wanted = wantedRef.current;
        wantedRef.current = null;
        const next = await getZoneGenerator(ctx).plan(wanted.image, wanted.options).catch(() => null);
        setPlan(next);
      }
      isBusyRef.current = false;
    };
    if (!isBusyRef.current) {
      void work();
    }
  }, [ctx, raster, options]);

  return plan;
}

/** Woven zones as flat greys, as dark as they will weave, on white paper. */
function ZonePicture({ plan, shape }: { readonly plan: ZonePlan | null; readonly shape: ReferenceImage["raster"] }) {
  const shapes = useMemo(() => {
    if (plan === null) {
      return [];
    }
    const { zones, jobs } = plan;
    const coverage = zones.coverage.filter((_, zone) => zones.woven[zone]);
    return jobs.map(({ loops }, i) => ({
      d: loops.map((loop) => `M${loop.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join("L")}Z`).join(""),
      grey: Math.round(255 * (1 - coverage[i]!)),
    }));
  }, [plan]);
  const count = formatZoneCount(shapes.length);
  // Before the zones are known, a picture of the same shape keeps their place.
  const { width, height } = plan
    ? { width: plan.zones.width / ZONE_PIXELS_PER_CELL, height: plan.zones.height / ZONE_PIXELS_PER_CELL }
    : shape;
  return (
    <figure className="studio-zone-picture">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={plan === null ? "Finding zones" : `The picture split into ${count} to weave`}
      >
        <rect width="100%" height="100%" fill="#fff" />
        {shapes.map(({ d, grey }, i) => (
          <path key={i} d={d} fill={`rgb(${grey},${grey},${grey})`} fillRule="evenodd" />
        ))}
      </svg>
      <figcaption className="studio-note">
        {plan === null ? "Finding zones…" : shapes.length > 0 ? describeZones(plan, count) : describeNoZones(plan)}
      </figcaption>
    </figure>
  );
}

function formatZoneCount(count: number): string {
  return `${count} ${count === 1 ? "zone" : "zones"}`;
}

function describeZones({ jobs }: ZonePlan, count: string): string {
  const cells = estimateZoneCells(jobs);
  return cells > MAX_ZONE_CELLS
    ? `${count}, about ${cells} cells: too many to weave, lower Detail`
    : `${count} to weave, about ${cells} cells; white stays empty`;
}

function describeNoZones({ zones }: ZonePlan): string {
  return zones.tone.ink.some((ink) => ink > 0)
    ? "Nothing wide and dark enough to weave; more Detail helps thin lines"
    : "Nothing dark enough to weave";
}

interface ZoneControlsProps {
  readonly plan: ZonePlan | null;
  readonly image: ReferenceImage | null;
  readonly zones: ZoneSettings;
  readonly tx: Pick<SliderTransaction, "start" | "finish">;
  readonly onChange: (zones: ZoneSettings) => void;
}

interface ZoneSplitControlsProps extends ZoneControlsProps {
  /** Start editing zones by hand; null while that is not possible. */
  readonly onEdit: (() => void) | null;
}

/** How the picture is split, with a small view of the result. */
export function ZoneSplitControls({ plan, image, zones, tx, onChange, onEdit }: ZoneSplitControlsProps) {
  const edits = zones.edits.length;
  return (
    <>
      {image !== null && <ZonePicture plan={plan} shape={image.raster} />}
      {image !== null && (
        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-block"
          title="Hide, show or merge zones by clicking them"
          disabled={onEdit === null}
          onClick={onEdit ?? undefined}
        >
          {edits === 0 ? "Edit Zones…" : `Edit Zones… (${edits} ${edits === 1 ? "edit" : "edits"})`}
        </button>
      )}
      <Segmented
        label="Split By"
        options={SPLIT_OPTIONS}
        value={zones.splitBy}
        onChange={(splitBy) => onChange({ ...zones, splitBy })}
      />
      <SliderRow
        label="Steps"
        title="Number of tones or colours to split the picture into. Fewer give bigger zones"
        min={MIN_ZONE_STEPS}
        max={MAX_ZONE_STEPS}
        step={1}
        decimals={0}
        value={zones.steps}
        tx={tx}
        onChange={(steps) => onChange({ ...zones, steps })}
      />
    </>
  );
}

const stopHere = (e: KeyboardEvent): void => {
  // Space would pan the canvas, and Enter would finish editing.
  e.preventDefault();
  e.stopPropagation();
};

/** Every zone of the picture as a button, for hiding, showing and merging them without the canvas. */
function ZoneButtons({ ctx, draft }: { readonly ctx: EditorContext; readonly draft: ZoneDraftState }) {
  const { zones, isMerging, pickedZone, hoveredZone } = draft;
  const paths = useMemo(
    () =>
      getZoneOutlines(zones).map((loops) =>
        loops.map((loop) => `M${loop.map((p) => `${(p.x * zones.width).toFixed(1)} ${(p.y * zones.height).toFixed(1)}`).join("L")}Z`).join(""),
      ),
    [zones],
  );
  return (
    <svg viewBox={`0 0 ${zones.width} ${zones.height}`} role="group" aria-label="Zones of the picture">
      <rect width="100%" height="100%" fill="#fff" />
      {paths.map((d, zone) => {
        if (zones.transparent[zone]) {
          return null;
        }
        const isWoven = zones.woven[zone]!;
        const grey = Math.round(255 * (1 - zones.coverage[zone]!));
        const classes = [
          "studio-zone",
          isWoven ? "" : "is-empty",
          zone === pickedZone ? "is-picked" : canMergeInto(draft, zone) ? "is-target" : "",
          zone === hoveredZone ? "is-hovered" : "",
        ];
        return (
          <path
            key={zone}
            d={d}
            className={classes.filter(Boolean).join(" ")}
            fill={isWoven ? `rgb(${grey},${grey},${grey})` : "#fff"}
            fillRule="evenodd"
            role="button"
            tabIndex={0}
            aria-pressed={isMerging ? zone === pickedZone : isWoven}
            aria-label={`Zone ${zone + 1}, ${isWoven ? "woven" : "empty"}${canMergeInto(draft, zone) ? ", can be merged into" : ""}`}
            onClick={() => pressZone(ctx, zone)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                stopHere(e);
                pressZone(ctx, zone);
              }
            }}
          />
        );
      })}
    </svg>
  );
}

interface ZoneStagingControlsProps {
  readonly ctx: EditorContext;
  readonly draft: ZoneDraftState;
  readonly onApplied: () => void;
}

/** Shown instead of the generator's settings while zones are edited by hand. */
export function ZoneStagingControls({ ctx, draft, onApplied }: ZoneStagingControlsProps) {
  const { edits, isMerging, pickedZone, zones } = draft;
  const woven = zones.woven.filter(Boolean).length;
  return (
    <>
      <figure className="studio-zone-picture">
        <ZoneButtons ctx={ctx} draft={draft} />
        <figcaption className="studio-note" aria-live="polite">
          {isMerging
            ? pickedZone === null
              ? "Pick the zone to merge"
              : "Pick a highlighted zone to merge it into"
            : `${formatZoneCount(woven)} to weave. Click zones here or on the canvas to hide or show them`}
        </figcaption>
      </figure>
      <button
        type="button"
        className={`studio-btn studio-btn-subtle studio-btn-block${isMerging ? " is-active" : ""}`}
        aria-pressed={isMerging}
        onClick={() => toggleZoneMerging(ctx)}
      >
        Merge Zones
      </button>
      <div className="studio-grid-2">
        <button
          type="button"
          className="studio-btn studio-btn-subtle"
          disabled={!canUndoZoneEdit(draft)}
          onClick={() => undoZoneEdit(ctx)}
        >
          Undo Edit
        </button>
        <button
          type="button"
          className="studio-btn studio-btn-subtle"
          disabled={edits.length === 0}
          onClick={() => clearZoneEdits(ctx)}
        >
          Clear All
        </button>
        <button
          type="button"
          className="studio-btn studio-btn-primary"
          onClick={async () => {
            if ((await applyZoneStaging(ctx)).ok) {
              onApplied();
            }
          }}
        >
          Done
        </button>
        <button type="button" className="studio-btn studio-btn-subtle" onClick={() => cancelZoneStaging(ctx)}>
          Cancel
        </button>
      </div>
    </>
  );
}

/** A design to repeat over the zones of each tone. */
export function ZoneFillControls({ plan, zones, onChange }: Pick<ZoneControlsProps, "plan" | "zones" | "onChange">) {
  const present = useMemo(() => (plan === null ? null : new Set(getZoneTones(plan.zones))), [plan]);
  return (
    <div className="studio-field-stack" role="group" aria-label="Fill">
      <span className="studio-field-label">Fill</span>
      {ZONE_TONES.map((tone) => {
        const isMissing = present !== null && !present.has(tone);
        return (
          <label key={tone} className="studio-field-row">
            <span className="studio-field-label">{TONE_LABELS[tone]}</span>
            <select
              className="studio-select"
              value={isMissing ? "" : zones.fills[tone]}
              disabled={isMissing}
              onChange={(e) => onChange({ ...zones, fills: { ...zones.fills, [tone]: e.target.value as ZoneFill } })}
            >
              {isMissing && <option value="">None here</option>}
              {ZONE_FILLS.map((fill) => (
                <option key={fill} value={fill}>
                  {FILL_LABELS[fill]}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

export function ZoneAdvancedControls({ zones, tx, onChange }: Pick<ZoneControlsProps, "zones" | "tx" | "onChange">) {
  return (
    <details className="studio-advanced">
      <summary>Advanced</summary>
      <div className="studio-section-content">
        {ADVANCED_SLIDERS.map(({ key, isShare, ...slider }) => (
          <SliderRow
            key={key}
            {...slider}
            display={isShare ? `${Math.round(zones[key] * 100)}%` : undefined}
            value={zones[key]}
            tx={tx}
            onChange={(value) => onChange({ ...zones, [key]: value })}
          />
        ))}
      </div>
    </details>
  );
}
