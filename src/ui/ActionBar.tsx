import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useStore } from "zustand";
import {
  exportProjectJson,
  importProjectJson,
  resetWorkspace,
} from "../editor/index.ts";
import type { EditorContext, ViewMode } from "../editor/index.ts";
import { ExportPopover } from "./ExportPopover.tsx";
import {
  ChevronUpIcon,
  ExportSvgIcon,
  FitIcon,
  LoadIcon,
  MoreIcon,
  RedoIcon,
  ResetIcon,
  SaveIcon,
  ThemeIcon,
  UndoIcon,
} from "./Icons.tsx";
import { cycleThemePreference, downloadTextFile, getThemeLabel } from "./studioHelpers.ts";

export interface ActionBarProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

export function ActionBar({ ctx, fitToView }: ActionBarProps) {
  const canUndo = useStore(ctx.doc.temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(ctx.doc.temporal, (s) => s.futureStates.length > 0);
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const open = useStore(ctx.ui, (s) => s.actionBarOpen);

  const [exportPopoverOpen, setExportPopoverOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popoverWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportPopoverOpen) {
      return;
    }
    const handlePointerDown = (e: PointerEvent): void => {
      if (popoverWrapRef.current && !popoverWrapRef.current.contains(e.target as Node)) {
        setExportPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setExportPopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [exportPopoverOpen]);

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

  const handleReset = (): void => {
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    resetWorkspace(ctx, storage);
    fitToView();
  };

  const handleSwitchViewMode = (mode: ViewMode): void => {
    if (mode === viewMode) {
      return;
    }
    ctx.transient.getState().resetTransientInteractions();
    ctx.ui.getState().setViewMode(mode);
  };

  if (!open) {
    return (
      <div className="studio-floating-top-right">
        <button
          type="button"
          className="studio-panel studio-btn"
          aria-expanded={false}
          title="Show workspace actions"
          onClick={() => ctx.ui.getState().setActionBarOpen(true)}
        >
          <MoreIcon />
          <span>Actions</span>
        </button>
      </div>
    );
  }

  return (
    <div className="studio-floating-top-right">
      <div className="studio-panel studio-action-bar" role="toolbar" aria-label="Workspace actions">
        <div className="studio-segmented studio-view-switch" role="group" aria-label="View mode">
          {(["2d", "3d"] as const).map((mode) => {
            const active = viewMode === mode;
            return (
              <button
                key={mode}
                type="button"
                className={`studio-seg-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                title={`Switch to ${mode.toUpperCase()} view`}
                onClick={() => handleSwitchViewMode(mode)}
              >
                {mode.toUpperCase()}
              </button>
            );
          })}
        </div>

        <span className="studio-divider" aria-hidden="true" />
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
            className={`studio-btn${exportPopoverOpen ? " is-active" : ""}`}
            aria-expanded={exportPopoverOpen}
            title="Export"
            onClick={() => setExportPopoverOpen((open) => !open)}
          >
            <ExportSvgIcon />
            <span className="studio-btn-label">Export</span>
          </button>

          {exportPopoverOpen && (
            <ExportPopover ctx={ctx} onClose={() => setExportPopoverOpen(false)} />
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

        <span className="studio-divider" aria-hidden="true" />
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          aria-expanded={true}
          aria-label="Collapse workspace actions"
          title="Collapse workspace actions"
          onClick={() => {
            setExportPopoverOpen(false);
            ctx.ui.getState().setActionBarOpen(false);
          }}
        >
          <ChevronUpIcon />
        </button>
      </div>
    </div>
  );
}
