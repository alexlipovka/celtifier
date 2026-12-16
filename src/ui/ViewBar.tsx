import { useCallback, useRef, useState } from "react";
import { useStore } from "zustand";
import { getEditedKnotLayer } from "../core/index.ts";
import { MAX_VERTEX_SNAP_RADIUS_PX, MIN_VERTEX_SNAP_RADIUS_PX, isLayerMeshShown } from "../editor/index.ts";
import type { EditorContext } from "../editor/index.ts";
import { ChevronUpIcon, FitIcon } from "./Icons.tsx";
import { NumberField, Segmented } from "./inspectorControls.tsx";
import { THEME_PREFERENCES, formatZoomPercent, getThemeLabel } from "./studioHelpers.ts";
import { useDismiss } from "./useDismiss.ts";

const THEME_OPTIONS = THEME_PREFERENCES.map((id) => ({ id, label: getThemeLabel(id) }));

function CanvasOptions({ ctx }: { readonly ctx: EditorContext }) {
  const vertexSnapEnabled = useStore(ctx.ui, (s) => s.vertexSnapEnabled);
  const vertexSnapRadiusPx = useStore(ctx.ui, (s) => s.vertexSnapRadiusPx);
  const gridSnapEnabled = useStore(ctx.ui, (s) => s.gridSnapEnabled);
  const gridSpacing = useStore(ctx.ui, (s) => s.gridSpacing);
  const editedLayerId = useStore(ctx.doc, (s) => getEditedKnotLayer(s.document).id);
  const meshShown = useStore(ctx.ui, (s) => isLayerMeshShown(s, editedLayerId));
  const showGrid = useStore(ctx.ui, (s) => s.showGrid);
  const showFabricationOutlines = useStore(ctx.ui, (s) => s.showFabricationOutlines);

  return (
    <>
      <label className="studio-switch-row">
        <span>Vertex Snap</span>
        <input
          type="checkbox"
          checked={vertexSnapEnabled}
          onChange={(e) => ctx.ui.getState().setVertexSnapEnabled(e.target.checked)}
        />
      </label>

      {vertexSnapEnabled && (
        <NumberField
          label="Snap Radius (px)"
          min={MIN_VERTEX_SNAP_RADIUS_PX}
          max={MAX_VERTEX_SNAP_RADIUS_PX}
          step={1}
          value={vertexSnapRadiusPx}
          onChange={(radius) => ctx.ui.getState().setVertexSnapRadiusPx(radius)}
        />
      )}

      <label className="studio-switch-row">
        <span>Grid Snap</span>
        <input
          type="checkbox"
          checked={gridSnapEnabled}
          onChange={(e) => ctx.ui.getState().setGridSnapEnabled(e.target.checked)}
        />
      </label>

      {gridSnapEnabled && (
        <NumberField
          label="Grid Spacing"
          min={4}
          step={5}
          value={gridSpacing}
          onChange={(spacing) => {
            if (spacing > 0) {
              ctx.ui.getState().setGridSpacing(spacing);
            }
          }}
        />
      )}

      <label className="studio-switch-row" title="The mesh of the layer being edited. Each layer has its own switch under Layers">
        <span>
          Mesh Overlay <kbd className="studio-kbd">M</kbd>
        </span>
        <input
          type="checkbox"
          checked={meshShown}
          onChange={(e) => ctx.ui.getState().setLayerMeshShown(editedLayerId, e.target.checked)}
        />
      </label>

      <label className="studio-switch-row">
        <span>
          Grid <kbd className="studio-kbd">G</kbd>
        </span>
        <input
          type="checkbox"
          checked={showGrid}
          onChange={(e) => ctx.ui.getState().setShowGrid(e.target.checked)}
        />
      </label>

      <label className="studio-switch-row">
        <span>Fabrication Outlines</span>
        <input
          type="checkbox"
          checked={showFabricationOutlines}
          onChange={(e) => ctx.ui.getState().setShowFabricationOutlines(e.target.checked)}
        />
      </label>
    </>
  );
}

/** How the editor looks and snaps, none of which is part of the design. */
export function ViewOptions({ ctx }: { readonly ctx: EditorContext }) {
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  return (
    <div className="studio-view-options" role="group" aria-label="View options">
      {viewMode === "2d" && <CanvasOptions ctx={ctx} />}
      <Segmented
        label="Theme"
        options={THEME_OPTIONS}
        value={themePreference}
        onChange={(preference) => ctx.ui.getState().setThemePreference(preference)}
      />
    </div>
  );
}

function ZoomReadout({ ctx }: { readonly ctx: EditorContext }) {
  const zoomText = useStore(ctx.transient, (s) => formatZoomPercent(s.camera.zoom));
  return <span className="studio-view-zoom studio-mono">{zoomText}</span>;
}

export interface ViewBarProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

export function ViewBar({ ctx, fitToView }: ViewBarProps) {
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDismiss(
    open ? wrapRef : null,
    useCallback(() => setOpen(false), []),
  );

  return (
    <div className="studio-panel studio-view-bar" role="toolbar" aria-label="View">
      <div className="studio-popover-anchor" ref={wrapRef}>
        <button
          type="button"
          className={`studio-btn${open ? " is-active" : ""}`}
          aria-expanded={open}
          title="Snapping, overlays and theme"
          onClick={() => setOpen(!open)}
        >
          <span>View</span>
          <ChevronUpIcon />
        </button>
        {open && (
          <div className="studio-panel studio-popover studio-view-popover">
            <ViewOptions ctx={ctx} />
          </div>
        )}
      </div>
      <button type="button" className="studio-btn" title="Fit to view [F]" onClick={fitToView}>
        <FitIcon />
        <span>Fit</span>
        <kbd className="studio-kbd">F</kbd>
      </button>
      {viewMode === "2d" && <ZoomReadout ctx={ctx} />}
    </div>
  );
}
