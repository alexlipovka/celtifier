import { Suspense, lazy, useCallback, useEffect, useRef } from "react";
import { useStore } from "zustand";
import {
  COMPACT_INSPECTOR_SECTIONS,
  createAutosaveController,
  defaultEditorContext,
  DARK_THEME_COLORS,
  flushOnPageHide,
  getBrowserImageAssetDatabase,
  getBrowserStorage,
  getUsedAssetIds,
  LIGHT_THEME_COLORS,
  loadWorkspace,
  resolveTheme,
  toPointerKind,
} from "./editor/index.ts";
import type { EditorContext } from "./editor/index.ts";
import type { Viewport3DHandle } from "./renderers/three3d/Viewport3D.tsx";
import { ActionBar } from "./ui/ActionBar.tsx";
import { ActionStrip } from "./ui/ActionStrip.tsx";
import { CanvasViewport } from "./ui/CanvasViewport.tsx";
import type { CanvasViewportHandle } from "./ui/CanvasViewport.tsx";
import { measureChromeInsets } from "./ui/chromeInsets.ts";
import { DockTabs, Inspector } from "./ui/Inspector.tsx";
import { useImageDropAndPaste } from "./ui/LayersSection.tsx";
import { StatusPill } from "./ui/StatusPill.tsx";
import { defaultInspectorOpen } from "./ui/studioHelpers.ts";
import { ModeBar, ToolRail } from "./ui/ToolRail.tsx";
import { TopChrome } from "./ui/TopChrome.tsx";
import { ViewBar } from "./ui/ViewBar.tsx";
import { useKeyboardShortcuts } from "./ui/useKeyboardShortcuts.ts";
import { NARROW_QUERY, PHONE_WIDTH_QUERY, useMediaQuery } from "./ui/useMediaQuery.ts";
import "./index.css";
import "./ui/studio.css";

const LazyViewport3D = lazy(() =>
  import("./renderers/three3d/Viewport3D.tsx").then((m) => ({ default: m.Viewport3D })),
);

export interface AppProps {
  readonly ctx?: EditorContext;
}

export function App({ ctx = defaultEditorContext }: AppProps) {
  const viewportRef = useRef<CanvasViewportHandle | null>(null);
  const viewport3dRef = useRef<Viewport3DHandle | null>(null);
  const hydratedRef = useRef(false);

  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const systemDark = useStore(ctx.ui, (s) => s.systemDark);
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const inspectorOpen = useStore(ctx.ui, (s) => s.inspectorOpen);
  const phone = useMediaQuery(PHONE_WIDTH_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);

  const fitToView = useCallback((): void => {
    if (ctx.ui.getState().viewMode === "3d") {
      viewport3dRef.current?.fitToView();
    } else {
      viewportRef.current?.fitToView();
    }
  }, [ctx]);

  const getToolController = useCallback(
    () => (ctx.ui.getState().viewMode === "2d" ? viewportRef.current?.getToolController() ?? null : null),
    [ctx],
  );

  const getShortcutActions = useCallback(
    () => ({
      fitToView,
      toolController: getToolController(),
    }),
    [fitToView, getToolController],
  );

  useEffect(() => {
    const storage = getBrowserStorage();

    if (!hydratedRef.current) {
      hydratedRef.current = true;
      const loaded = loadWorkspace(storage);
      const env = {
        coarsePointer: window.matchMedia?.("(pointer: coarse)").matches ?? false,
        viewportWidth: window.innerWidth,
      };
      if (loaded.uiPrefs.inspectorOpen === undefined) {
        ctx.ui.getState().setInspectorOpen(defaultInspectorOpen(env));
      }
      if (loaded.uiPrefs.inspectorSections === undefined && window.matchMedia(PHONE_WIDTH_QUERY).matches) {
        ctx.ui.getState().setInspectorSections(COMPACT_INSPECTOR_SECTIONS);
      }
      ctx.ui.getState().applyUiPreferences(loaded.uiPrefs);
      ctx.doc.getState().replaceDocumentAndClearHistory(loaded.document);
      void ctx.assets.getState().open(getBrowserImageAssetDatabase(), getUsedAssetIds(loaded.document));
      const warnings = [loaded.warning, ctx.motifs.getState().open(storage)].filter((w) => w !== null);
      if (warnings.length > 0) {
        ctx.ui.getState().setWarningMessage(warnings.join(" "));
      }
      viewportRef.current?.fitToView();
    }

    const autosave = createAutosaveController(ctx, storage);
    const stopFlushing = flushOnPageHide(autosave, window);

    return () => {
      stopFlushing();
      autosave.flush();
      autosave.dispose();
    };
  }, [ctx]);

  useEffect(() => {
    // The second frame sees the positions that the panels' resize observers set during the first.
    let frame = 0;
    const refitOnceLaidOut = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          viewportRef.current?.refitIfUntouched();
          viewport3dRef.current?.refitIfUntouched();
        });
      });
    };
    refitOnceLaidOut();
    window.addEventListener("resize", refitOnceLaidOut);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", refitOnceLaidOut);
    };
  }, [inspectorOpen, phone]);

  useEffect(() => {
    navigator.storage?.persist?.().catch(() => {});
  }, []);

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
    const onPointerDown = (e: PointerEvent): void => {
      const type = toPointerKind(e.pointerType);
      const transient = ctx.transient.getState();
      if (type !== transient.lastPointerType) {
        transient.setLastPointerType(type);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [ctx]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      const theme = resolveTheme(themePreference, systemDark);
      document.documentElement.dataset.theme = theme;
      const { background } = theme === "dark" ? DARK_THEME_COLORS : LIGHT_THEME_COLORS;
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", background));
    }
  }, [themePreference, systemDark]);

  useKeyboardShortcuts(ctx, getShortcutActions);
  useImageDropAndPaste(ctx);

  const status = (
    <StatusPill ctx={ctx}>
      <ActionStrip ctx={ctx} getToolController={getToolController} />
    </StatusPill>
  );

  return (
    <main className="studio-shell">
      {viewMode === "2d" ? (
        <CanvasViewport ref={viewportRef} ctx={ctx} />
      ) : (
        <Suspense fallback={<div className="studio-viewport-loading">Loading 3D viewport…</div>}>
          <LazyViewport3D ref={viewport3dRef} ctx={ctx} getInsets={measureChromeInsets} />
        </Suspense>
      )}
      <TopChrome>
        {viewMode === "2d" && !phone && <ModeBar ctx={ctx} compact={narrow} />}
        <ActionBar ctx={ctx} fitToView={fitToView} phone={phone} />
      </TopChrome>
      {viewMode === "2d" && !phone && <ToolRail ctx={ctx} getToolController={getToolController} />}
      <Inspector ctx={ctx} fitToView={fitToView} />
      {phone ? (
        <div className="studio-phone-bottom">
          {status}
          {!inspectorOpen && (
            <div className="studio-phone-dock">
              {viewMode === "2d" && <ModeBar ctx={ctx} compact />}
              <div className="studio-panel studio-dock">
                {viewMode === "2d" && <ToolRail ctx={ctx} getToolController={getToolController} withPan={false} />}
                <DockTabs ctx={ctx} />
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          <ViewBar ctx={ctx} fitToView={fitToView} />
          {status}
        </>
      )}
    </main>
  );
}
