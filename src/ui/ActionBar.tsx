import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useStore } from "zustand";
import {
  exportDocumentJson,
  getBrowserStorage,
  importProjectJson,
  isHistoryLocked,
  clearCanvas,
  resetWorkspace,
} from "../editor/index.ts";
import type { EditorContext, ThemePreference, ViewMode } from "../editor/index.ts";
import { ExportPopover } from "./ExportPopover.tsx";
import {
  ChevronUpIcon,
  ExportSvgIcon,
  FitIcon,
  HelpIcon,
  LoadIcon,
  MoreIcon,
  RedoIcon,
  ClearIcon,
  ResetIcon,
  SaveIcon,
  StampIcon,
  ThemeIcon,
  UndoIcon,
} from "./Icons.tsx";
import { THEME_PREFERENCES, downloadTextFile, getThemeLabel, stageStampFile, withFileText } from "./studioHelpers.ts";

interface ThemeChoicesProps {
  readonly value: ThemePreference;
  readonly onChange: (preference: ThemePreference) => void;
}

/** One menu row per theme, the current one marked, so every choice is visible at once. */
function ThemeChoices({ value, onChange }: ThemeChoicesProps) {
  return (
    <div className="studio-menu-group" role="group" aria-label="Theme">
      <span className="studio-menu-heading">Theme</span>
      {THEME_PREFERENCES.map((preference) => {
        const active = preference === value;
        return (
          <button
            key={preference}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            className={`studio-btn studio-menu-item${active ? " is-active" : ""}`}
            onClick={() => onChange(preference)}
          >
            <ThemeIcon preference={preference} />
            <span>{getThemeLabel(preference)}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface ActionBarProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

export function ActionBar({ ctx, fitToView }: ActionBarProps) {
  const canUndo = useStore(ctx.doc.temporal, (s) => s.pastStates.length > 0);
  const canRedo = useStore(ctx.doc.temporal, (s) => s.futureStates.length > 0);
  const historyLocked = useStore(ctx.transient, isHistoryLocked);
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const open = useStore(ctx.ui, (s) => s.actionBarOpen);

  const [openMenu, setOpenMenu] = useState<"export" | "theme" | "more" | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stampInputRef = useRef<HTMLInputElement | null>(null);
  const exportWrapRef = useRef<HTMLDivElement | null>(null);
  const themeWrapRef = useRef<HTMLDivElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMenu === null) {
      return;
    }
    const wrap = { export: exportWrapRef, theme: themeWrapRef, more: moreWrapRef }[openMenu];
    const handlePointerDown = (e: PointerEvent): void => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpenMenu(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [openMenu]);

  const handleSaveJson = (): void => {
    const json = exportDocumentJson(ctx);
    downloadTextFile("celtifier-project.json", json, "application/json;charset=utf-8");
  };

  const handleLoadFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      await withFileText(ctx, file, (raw) => {
        if (importProjectJson(ctx, raw).ok) {
          fitToView();
        }
      });
    }
  };

  const handleStampFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      await stageStampFile(ctx, file);
    }
  };

  const handleReset = (): void => {
    resetWorkspace(ctx, getBrowserStorage());
    fitToView();
  };

  const toggleMenu = (menu: "export" | "theme" | "more"): void => {
    setOpenMenu((open) => (open === menu ? null : menu));
  };

  const handleSetTheme = (preference: ThemePreference): void => {
    ctx.ui.getState().setThemePreference(preference);
  };

  const handleCollapse = (): void => {
    setOpenMenu(null);
    ctx.ui.getState().setActionBarOpen(false);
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
          disabled={!canUndo || historyLocked}
          title="Undo (Ctrl/Cmd+Z)"
          aria-label="Undo"
          onClick={() => ctx.doc.getState().undo()}
        >
          <UndoIcon />
        </button>
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          disabled={!canRedo || historyLocked}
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

        <div className="studio-popover-anchor studio-secondary-action" ref={themeWrapRef}>
          <button
            type="button"
            className={`studio-btn${openMenu === "theme" ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === "theme"}
            title={`Theme: ${getThemeLabel(themePreference)}`}
            onClick={() => toggleMenu("theme")}
          >
            <ThemeIcon preference={themePreference} />
            <span className="studio-btn-label">Theme</span>
          </button>

          {openMenu === "theme" && (
            <div className="studio-panel studio-popover studio-menu" role="menu" aria-label="Theme">
              <ThemeChoices value={themePreference} onChange={handleSetTheme} />
            </div>
          )}
        </div>

        <span className="studio-divider studio-secondary-action" aria-hidden="true" />

        <button
          type="button"
          className="studio-btn studio-secondary-action"
          title="Save project JSON"
          onClick={handleSaveJson}
        >
          <SaveIcon />
          <span className="studio-btn-label">Save</span>
        </button>

        <button
          type="button"
          className="studio-btn studio-secondary-action"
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

        <button
          type="button"
          className="studio-btn studio-secondary-action"
          title="Stamp from file…"
          onClick={() => stampInputRef.current?.click()}
        >
          <StampIcon />
          <span className="studio-btn-label">Stamp</span>
        </button>
        <input
          ref={stampInputRef}
          type="file"
          accept=".json,application/json"
          className="studio-sr-only"
          tabIndex={-1}
          onChange={handleStampFileChange}
        />

        <div className="studio-popover-anchor" ref={exportWrapRef}>
          <button
            type="button"
            className={`studio-btn${openMenu === "export" ? " is-active" : ""}`}
            aria-expanded={openMenu === "export"}
            title="Export"
            onClick={() => toggleMenu("export")}
          >
            <ExportSvgIcon />
            <span className="studio-btn-label">Export</span>
          </button>

          {openMenu === "export" && (
            <ExportPopover ctx={ctx} onClose={() => setOpenMenu(null)} />
          )}
        </div>

        <button
          type="button"
          className="studio-btn studio-secondary-action"
          title="Clear the canvas (undoable)"
          onClick={() => clearCanvas(ctx)}
        >
          <ClearIcon />
          <span className="studio-btn-label">Clear</span>
        </button>

        <span className="studio-divider studio-secondary-action" aria-hidden="true" />
        <button
          type="button"
          className="studio-btn studio-icon-btn studio-secondary-action"
          aria-expanded={true}
          aria-label="Collapse workspace actions"
          title="Collapse workspace actions"
          onClick={handleCollapse}
        >
          <ChevronUpIcon />
        </button>

        {/* Phone widths also fold the secondary actions above into this menu. */}
        <div className="studio-popover-anchor studio-more-anchor" ref={moreWrapRef}>
          <button
            type="button"
            className={`studio-btn studio-icon-btn${openMenu === "more" ? " is-active" : ""}`}
            aria-expanded={openMenu === "more"}
            aria-label="More actions"
            title="More actions"
            onClick={() => toggleMenu("more")}
          >
            <MoreIcon />
          </button>

          {openMenu === "more" && (
            <div className="studio-panel studio-popover studio-menu" role="menu" aria-label="More actions">
              <div className="studio-menu-phone-only">
                <ThemeChoices value={themePreference} onChange={handleSetTheme} />
                <span className="studio-menu-divider" aria-hidden="true" />
                <button
                  type="button"
                  role="menuitem"
                  className="studio-btn studio-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    handleSaveJson();
                  }}
                >
                  <SaveIcon />
                  <span>Save project</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="studio-btn studio-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    fileInputRef.current?.click();
                  }}
                >
                  <LoadIcon />
                  <span>Load project</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="studio-btn studio-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    stampInputRef.current?.click();
                  }}
                >
                  <StampIcon />
                  <span>Stamp from file…</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="studio-btn studio-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    clearCanvas(ctx);
                  }}
                >
                  <ClearIcon />
                  <span>Clear canvas</span>
                </button>
              </div>
              <button
                type="button"
                role="menuitem"
                className="studio-btn studio-menu-item"
                title="Back to the starting pattern; forgets undo history"
                onClick={() => {
                  setOpenMenu(null);
                  handleReset();
                }}
              >
                <ResetIcon />
                <span>Reset workspace</span>
              </button>
              {/* Help returns to this window through its opener, rather than start a second studio. */}
              <a
                role="menuitem"
                className="studio-btn studio-menu-item"
                href="./help/"
                target="_blank"
                rel="opener"
                onClick={() => setOpenMenu(null)}
              >
                <HelpIcon />
                <span>Help</span>
              </a>
              <a
                role="menuitem"
                className="studio-btn studio-menu-item"
                href="./licenses.txt"
                target="_blank"
                rel="noopener"
                onClick={() => setOpenMenu(null)}
              >
                <span>Third-party licenses</span>
              </a>
              <div className="studio-menu-phone-only">
                <button type="button" role="menuitem" className="studio-btn studio-menu-item" onClick={handleCollapse}>
                  <ChevronUpIcon />
                  <span>Hide toolbar</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
