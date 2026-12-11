import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useStore } from "zustand";
import {
  exportProjectJson,
  exportProjectSvg,
  importProjectJson,
  resetWorkspace,
} from "../editor/index.ts";
import type { EditorContext } from "../editor/index.ts";
import {
  ExportSvgIcon,
  FitIcon,
  LoadIcon,
  RedoIcon,
  ResetIcon,
  SaveIcon,
  ThemeIcon,
  UndoIcon,
} from "./Icons.tsx";
import { cycleThemePreference, downloadTextFile, getThemeLabel, parseNumberInput } from "./studioHelpers.ts";

export interface ActionBarProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

export function ActionBar({ ctx, fitToView }: ActionBarProps) {
  const canUndo = useStore(ctx.doc.temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(ctx.doc.temporal, (s) => s.futureStates.length > 0);
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);

  const [svgPopoverOpen, setSvgPopoverOpen] = useState(false);
  const [svgPadding, setSvgPadding] = useState(16);
  const [transparentBackground, setTransparentBackground] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popoverWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!svgPopoverOpen) {
      return;
    }
    const handlePointerDown = (e: PointerEvent): void => {
      if (popoverWrapRef.current && !popoverWrapRef.current.contains(e.target as Node)) {
        setSvgPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setSvgPopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [svgPopoverOpen]);

  const themeLabel = getThemeLabel(themePreference);

  const handleSaveJson = (): void => {
    const json = exportProjectJson(ctx.doc.getState().project);
    downloadTextFile("celtifier-project.json", json, "application/json;charset=utf-8");
  };

  const handleLoadFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) {
      return;
    }
    try {
      const raw = await file.text();
      const result = importProjectJson(ctx, raw);
      if (result.ok) {
        fitToView();
      }
    } catch (err) {
      ctx.ui
        .getState()
        .setWarningMessage(err instanceof Error ? err.message : "Could not read selected file");
    }
  };

  const handleDownloadSvg = (): void => {
    const safePadding = Number.isFinite(svgPadding) && svgPadding >= 0 ? svgPadding : 16;
    const svg = exportProjectSvg(ctx, {
      padding: safePadding,
      transparentBackground,
    });
    downloadTextFile("celtifier-knot.svg", svg, "image/svg+xml;charset=utf-8");
    setSvgPopoverOpen(false);
  };

  const handleReset = (): void => {
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    resetWorkspace(ctx, storage);
    fitToView();
  };

  return (
    <div className="studio-floating-top-right">
      <div className="studio-panel studio-action-bar" role="toolbar" aria-label="Workspace actions">
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          disabled={!canUndo}
          title="Undo (Ctrl/Cmd+Z)"
          aria-label="Undo"
          onClick={() => ctx.doc.getState().undo()}
        >
          <UndoIcon />
        </button>
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          disabled={!canRedo}
          title="Redo (Ctrl/Cmd+Shift+Z)"
          aria-label="Redo"
          onClick={() => ctx.doc.getState().redo()}
        >
          <RedoIcon />
        </button>

        <span className="studio-divider" aria-hidden="true" />

        <button
          type="button"
          className="studio-btn"
          title="Fit to view [F]"
          onClick={fitToView}
        >
          <FitIcon />
          <span className="studio-btn-label">Fit</span>
          <kbd className="studio-kbd">F</kbd>
        </button>

        <button
          type="button"
          className="studio-btn"
          title={`Theme: ${themeLabel} (click to cycle)`}
          aria-label={`Theme: ${themeLabel}`}
          onClick={() =>
            ctx.ui.getState().setThemePreference(cycleThemePreference(themePreference))
          }
        >
          <ThemeIcon preference={themePreference} />
          <span className="studio-btn-label">{themeLabel}</span>
        </button>

        <span className="studio-divider" aria-hidden="true" />

        <button
          type="button"
          className="studio-btn"
          title="Save project JSON"
          onClick={handleSaveJson}
        >
          <SaveIcon />
          <span className="studio-btn-label">Save</span>
        </button>

        <button
          type="button"
          className="studio-btn"
          title="Load project JSON"
          onClick={() => fileInputRef.current?.click()}
        >
          <LoadIcon />
          <span className="studio-btn-label">Load</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="studio-sr-only"
          tabIndex={-1}
          onChange={handleLoadFileChange}
        />

        <div className="studio-popover-anchor" ref={popoverWrapRef}>
          <button
            type="button"
            className={`studio-btn${svgPopoverOpen ? " is-active" : ""}`}
            aria-expanded={svgPopoverOpen}
            title="Export SVG"
            onClick={() => setSvgPopoverOpen((open) => !open)}
          >
            <ExportSvgIcon />
            <span className="studio-btn-label">Export SVG</span>
          </button>

          {svgPopoverOpen && (
            <div className="studio-panel studio-popover" role="dialog" aria-label="Export SVG options">
              <div className="studio-popover-title">Export SVG</div>
              <label className="studio-field-row">
                <span className="studio-field-label">Padding (px)</span>
                <input
                  type="number"
                  className="studio-input studio-input-sm"
                  min={0}
                  max={256}
                  step={2}
                  value={svgPadding}
                  onChange={(e) => {
                    const next = parseNumberInput(e.target.value);
                    if (next !== null && next >= 0) {
                      setSvgPadding(next);
                    }
                  }}
                />
              </label>

              <label className="studio-checkbox-row">
                <input
                  type="checkbox"
                  checked={transparentBackground}
                  onChange={(e) => setTransparentBackground(e.target.checked)}
                />
                <span>Transparent background (white crossing halos)</span>
              </label>

              <div className="studio-popover-actions">
                <button
                  type="button"
                  className="studio-btn studio-btn-primary"
                  onClick={handleDownloadSvg}
                >
                  Download SVG
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="studio-btn"
          title="Reset workspace"
          onClick={handleReset}
        >
          <ResetIcon />
          <span className="studio-btn-label">Reset</span>
        </button>
      </div>
    </div>
  );
}
