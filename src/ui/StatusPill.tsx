import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import type { EditorContext } from "../editor/index.ts";
import { CloseIcon } from "./Icons.tsx";
import { formatZoomPercent, getToolHint } from "./studioHelpers.ts";

export interface StatusPillProps {
  readonly ctx: EditorContext;
}

export function StatusPill({ ctx }: StatusPillProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const breaklineMode = useStore(ctx.ui, (s) => s.breaklineMode);
  const pinnedStrandId = useStore(ctx.ui, (s) => s.pinnedStrandId);
  const warningMessage = useStore(ctx.ui, (s) => s.warningMessage);

  const zoomRef = useRef<HTMLSpanElement | null>(null);
  const strandRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const syncTransientReadout = (): void => {
      const transient = ctx.transient.getState();
      const ui = ctx.ui.getState();

      if (zoomRef.current) {
        zoomRef.current.textContent = formatZoomPercent(transient.camera.zoom);
      }

      if (strandRef.current) {
        if (ui.pinnedStrandId !== null) {
          strandRef.current.textContent = `Pinned: ${ui.pinnedStrandId}`;
          strandRef.current.hidden = false;
        } else if (ui.activeTool === "select" && transient.hoveredStrandId !== null) {
          strandRef.current.textContent = `Strand: ${transient.hoveredStrandId}`;
          strandRef.current.hidden = false;
        } else {
          strandRef.current.textContent = "";
          strandRef.current.hidden = true;
        }
      }
    };

    syncTransientReadout();
    const unsubTransient = ctx.transient.subscribe(syncTransientReadout);
    const unsubUi = ctx.ui.subscribe((state, prevState) => {
      if (
        state.pinnedStrandId !== prevState.pinnedStrandId ||
        state.activeTool !== prevState.activeTool
      ) {
        syncTransientReadout();
      }
    });

    return () => {
      unsubTransient();
      unsubUi();
    };
  }, [ctx]);

  const hint = getToolHint({
    activeTool,
    drawMode,
    breaklineMode,
    pinnedStrandId,
  });

  return (
    <div className="studio-floating-bottom-center">
      {warningMessage !== null && (
        <div className="studio-warning-pill" role="status" aria-live="polite">
          <span className="studio-warning-text">{warningMessage}</span>
          <button
            type="button"
            className="studio-warning-close"
            aria-label="Dismiss warning"
            title="Dismiss warning"
            onClick={() => ctx.ui.getState().clearWarning()}
          >
            <CloseIcon />
          </button>
        </div>
      )}

      <div className="studio-panel studio-status-pill" aria-label="Editor status">
        <span ref={zoomRef} className="studio-status-zoom studio-mono">
          100%
        </span>
        <span ref={strandRef} className="studio-status-strand" hidden />
        <span className="studio-divider" aria-hidden="true" />
        <span className="studio-status-hint">{hint}</span>
      </div>
    </div>
  );
}
