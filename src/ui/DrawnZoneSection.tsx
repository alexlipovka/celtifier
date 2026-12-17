import { useStore } from "zustand";
import { MAX_DRAWN_CELL_SIZE, MIN_DRAWN_CELL_SIZE, ZONE_FILLS } from "../core/index.ts";
import type { ZoneFill } from "../core/index.ts";
import { applyZoneDrawing, cancelZoneDrawing, isZoneStaged } from "../editor/index.ts";
import type { EditorContext, ZoneOutlineState } from "../editor/index.ts";
import { ADVANCED_SLIDERS, FILL_LABELS } from "./ZoneControls.tsx";
import { InspectorSection, SliderRow } from "./inspectorControls.tsx";

function describeZone(zone: ZoneOutlineState | null): string {
  if (zone === null || zone.rings.length === 0) {
    return "Click corners on the canvas to outline a zone. A ring inside it cuts a hole.";
  }
  if (zone.problem !== null) {
    return zone.problem;
  }
  if (zone.isWeaving || zone.preview === null) {
    return "Weaving\u2026";
  }
  const cells = zone.preview.getFaces().length;
  return `${cells} ${cells === 1 ? "cell" : "cells"}. Draw more rings, or apply to add the knot.`;
}

/** How the Zone tool weaves; shown while it is active or its zone waits to be applied. */
export function DrawnZoneSection({ ctx }: { readonly ctx: EditorContext }) {
  const isShown = useStore(ctx.ui, (s) => s.activeTool === "zone");
  const isStaged = useStore(ctx.transient, isZoneStaged);
  const canApply = useStore(
    ctx.transient,
    ({ zoneOutline }) => zoneOutline !== null && zoneOutline.preview !== null && !zoneOutline.isWeaving,
  );
  const description = useStore(ctx.transient, (s) => describeZone(s.zoneOutline));
  const options = useStore(ctx.ui, (s) => s.drawnZoneOptions);
  if (!isShown && !isStaged) {
    return null;
  }
  const { setDrawnZoneOptions } = ctx.ui.getState();
  const slider = (key: "gap" | "drift" | "tidy") => {
    const { label, title, min, max, step, decimals, unit } = ADVANCED_SLIDERS.find((s) => s.key === key)!;
    return (
      <SliderRow
        {...{ label, title, min, max, step, decimals, unit }}
        value={options[key]}
        onChange={(value) => setDrawnZoneOptions({ [key]: value })}
      />
    );
  };
  return (
    <InspectorSection ctx={ctx} id="zone" title="Zone">
      <>
        <p className="studio-note" aria-live="polite">
          {description}
        </p>
        <label className="studio-field-row">
          <span className="studio-field-label">Fill</span>
          <select
            className="studio-select"
            value={options.fill}
            onChange={(e) => setDrawnZoneOptions({ fill: e.target.value as ZoneFill })}
          >
            {ZONE_FILLS.map((fill) => (
              <option key={fill} value={fill}>
                {FILL_LABELS[fill]}
              </option>
            ))}
          </select>
        </label>
        <SliderRow
          label="Cell Size"
          title="Size of the cells, in ribbon widths. Narrow zones get smaller ones"
          min={MIN_DRAWN_CELL_SIZE}
          max={MAX_DRAWN_CELL_SIZE}
          step={0.25}
          decimals={2}
          unit="×"
          value={options.cellSize}
          onChange={(cellSize) => setDrawnZoneOptions({ cellSize })}
        />
        {slider("gap")}
        <details className="studio-advanced">
          <summary>Advanced</summary>
          <div className="studio-section-content">
            {slider("drift")}
            {slider("tidy")}
          </div>
        </details>
        {isStaged && (
          <div className="studio-grid-2">
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              disabled={!canApply}
              onClick={() => applyZoneDrawing(ctx)}
            >
              Apply
            </button>
            <button type="button" className="studio-btn studio-btn-subtle" onClick={() => cancelZoneDrawing(ctx)}>
              Cancel
            </button>
          </div>
        )}
      </>
    </InspectorSection>
  );
}
