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

interface WorkspaceMenuProps {
  readonly theme: ThemePreference;
  readonly onTheme: (preference: ThemePreference) => void;
  readonly onSave: () => void;
  readonly onLoad: () => void;
  readonly onStamp: () => void;
  readonly onClear: () => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}

export function WorkspaceMenu(props: WorkspaceMenuProps) {
  const item = (label: string, Icon: typeof SaveIcon, run: () => void, title?: string) => (
    <button
      type="button"
      role="menuitem"
      className="studio-btn studio-menu-item"
      title={title}
      onClick={() => {
        props.onClose();
        run();
      }}
    >
      <Icon />
      <span>{label}</span>
    </button>
  );

  return (
    <div className="studio-panel studio-popover studio-menu" role="menu" aria-label="More actions">
      {item("Save project", SaveIcon, props.onSave)}
      {item("Load project…", LoadIcon, props.onLoad)}
      {item("Stamp from file…", StampIcon, props.onStamp)}
      <span className="studio-menu-divider" aria-hidden="true" />
      {item("Clear canvas", ClearIcon, props.onClear, "Can be undone")}
      {item("Reset workspace", ResetIcon, props.onReset, "Back to the starting pattern; forgets undo history")}
      <span className="studio-menu-divider" aria-hidden="true" />
      <ThemeChoices value={props.theme} onChange={props.onTheme} />
      <span className="studio-menu-divider" aria-hidden="true" />
      {/* Help returns to this window through its opener, rather than start a second studio. */}
      <a
        role="menuitem"
        className="studio-btn studio-menu-item"
        href="./help/"
        target="_blank"
        rel="opener"
        onClick={props.onClose}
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
        onClick={props.onClose}
      >
        <span>Third-party licenses</span>
      </a>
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

  const [openMenu, setOpenMenu] = useState<"export" | "more" | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stampInputRef = useRef<HTMLInputElement | null>(null);
  const exportWrapRef = useRef<HTMLDivElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMenu === null) {
      return;
    }
    const wrap = { export: exportWrapRef, more: moreWrapRef }[openMenu];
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

  const toggleMenu = (menu: "export" | "more"): void => {
    setOpenMenu((open) => (open === menu ? null : menu));
  };

  const handleSetTheme = (preference: ThemePreference): void => {
    ctx.ui.getState().setThemePreference(preference);
  };

  const handleSwitchViewMode = (mode: ViewMode): void => {
    if (mode === viewMode) {
      return;
    }
    ctx.transient.getState().resetTransientInteractions();
    ctx.ui.getState().setViewMode(mode);
  };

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
          className="studio-btn studio-fit-btn"
          title="Fit to view [F]"
          aria-label="Fit to view"
          onClick={fitToView}
        >
          <FitIcon />
          <span className="studio-btn-label">Fit</span>
          <kbd className="studio-kbd">F</kbd>
        </button>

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

        <div className="studio-popover-anchor" ref={moreWrapRef}>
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
            <WorkspaceMenu
              theme={themePreference}
              onTheme={handleSetTheme}
              onSave={handleSaveJson}
              onLoad={() => fileInputRef.current?.click()}
              onStamp={() => stampInputRef.current?.click()}
              onClear={() => clearCanvas(ctx)}
              onReset={handleReset}
              onClose={() => setOpenMenu(null)}
            />
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="studio-sr-only"
            tabIndex={-1}
            aria-label="Project file to load"
            onChange={handleLoadFileChange}
          />
          <input
            ref={stampInputRef}
            type="file"
            accept=".json,application/json"
            className="studio-sr-only"
            tabIndex={-1}
            aria-label="Project file to stamp"
            onChange={handleStampFileChange}
          />
        </div>
      </div>
    </div>
  );
}
