import { useCallback, useEffect, useRef } from "react";
import { useStore } from "zustand";
import {
  createAutosaveController,
  defaultEditorContext,
  loadWorkspace,
  resolveTheme,
} from "./editor/index.ts";
import type { EditorContext } from "./editor/index.ts";
import { ActionBar } from "./ui/ActionBar.tsx";
import { CanvasViewport } from "./ui/CanvasViewport.tsx";
import type { CanvasViewportHandle } from "./ui/CanvasViewport.tsx";
import { Inspector } from "./ui/Inspector.tsx";
import { StatusPill } from "./ui/StatusPill.tsx";
import { ToolRail } from "./ui/ToolRail.tsx";
import { useKeyboardShortcuts } from "./ui/useKeyboardShortcuts.ts";
import "./index.css";
import "./ui/studio.css";

export interface AppProps {
  readonly ctx?: EditorContext;
}

export function App({ ctx = defaultEditorContext }: AppProps) {
  const viewportRef = useRef<CanvasViewportHandle | null>(null);
  const hydratedRef = useRef(false);

  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const systemDark = useStore(ctx.ui, (s) => s.systemDark);

  const fitToView = useCallback((): void => {
    viewportRef.current?.fitToView();
  }, []);

  const getToolController = useCallback(
    () => viewportRef.current?.getToolController() ?? null,
    [],
  );

  const getShortcutActions = useCallback(
    () => ({
      fitToView,
      toolController: getToolController(),
    }),
    [fitToView, getToolController],
  );

  useEffect(() => {
    const storage = typeof window !== "undefined" ? window.localStorage : null;

    if (!hydratedRef.current) {
      hydratedRef.current = true;
      const loaded = loadWorkspace(storage);
      ctx.ui.getState().applyUiPreferences(loaded.uiPrefs);
      ctx.doc.getState().replaceProjectAndClearHistory(loaded.project);
      if (loaded.warning !== null) {
        ctx.ui.getState().setWarningMessage(loaded.warning);
      }
      viewportRef.current?.fitToView();
    }

    const autosave = createAutosaveController(ctx, storage);
    const onBeforeUnload = (): void => {
      autosave.flush();
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      autosave.flush();
      autosave.dispose();
    };
  }, [ctx]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    ctx.ui.getState().setSystemDark(media.matches);

    const onMediaChange = (e: MediaQueryListEvent): void => {
      ctx.ui.getState().setSystemDark(e.matches);
    };
    media.addEventListener("change", onMediaChange);
    return () => {
      media.removeEventListener("change", onMediaChange);
    };
  }, [ctx]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = resolveTheme(themePreference, systemDark);
    }
  }, [themePreference, systemDark]);

  useKeyboardShortcuts(ctx, getShortcutActions);

  return (
    <main className="studio-shell">
      <CanvasViewport ref={viewportRef} ctx={ctx} />
      <ToolRail ctx={ctx} getToolController={getToolController} />
      <ActionBar ctx={ctx} fitToView={fitToView} />
      <Inspector ctx={ctx} fitToView={fitToView} />
      <StatusPill ctx={ctx} />
    </main>
  );
}
