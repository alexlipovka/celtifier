import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import type { EditorContext, EditorToolController } from "../editor/index.ts";
import { ActionStrip } from "./ActionStrip.tsx";
import { CloseIcon } from "./Icons.tsx";
import { isTouchToolDrag, resolveStatusReadout } from "./studioHelpers.ts";

export interface StatusPillProps {
  readonly ctx: EditorContext;
  readonly getToolController: () => EditorToolController | null;
}

export function StatusPill({ ctx, getToolController }: StatusPillProps) {
  const warningMessage = useStore(ctx.ui, (s) => s.warningMessage);

  const zoomRef = useRef<HTMLSpanElement | null>(null);
  const strandRef = useRef<HTMLSpanElement | null>(null);
  const hintRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const syncTransientReadout = (): void => {
      const transient = ctx.transient.getState();
      const readout = resolveStatusReadout(ctx.ui.getState(), transient, {
        touchDragActive: isTouchToolDrag(transient.toolDrag),
      });

      if (zoomRef.current) {
        zoomRef.current.textContent = readout.zoomText;
      }

      if (strandRef.current) {
        if (readout.strandText !== null) {
          strandRef.current.textContent = readout.strandText;
          strandRef.current.hidden = false;
        } else {
          strandRef.current.textContent = "";
          strandRef.current.hidden = true;
        }
      }

      if (hintRef.current) {
        hintRef.current.textContent = readout.hintText;
        hintRef.current.classList.toggle("is-error", readout.isHintError);
      }
    };

    syncTransientReadout();
    const unsubTransient = ctx.transient.subscribe(syncTransientReadout);
    const unsubUi = ctx.ui.subscribe((state, prevState) => {
      if (
        state.viewMode !== prevState.viewMode ||
        state.pinnedStrandId !== prevState.pinnedStrandId ||
        state.activeTool !== prevState.activeTool ||
        state.drawMode !== prevState.drawMode ||
        state.breaklineMode !== prevState.breaklineMode
      ) {
        syncTransientReadout();
      }
    });

    return () => {
      unsubTransient();
      unsubUi();
    };
  }, [ctx]);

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

      <div className="studio-status-row">
        <div className="studio-panel studio-status-pill" aria-label="Editor status">
          <span ref={zoomRef} className="studio-status-zoom studio-mono">
            100%
          </span>
          <span ref={strandRef} className="studio-status-strand" hidden />
          <span className="studio-divider" aria-hidden="true" />
          <span ref={hintRef} className="studio-status-hint" />
        </div>
        <ActionStrip ctx={ctx} getToolController={getToolController} />
      </div>
    </div>
  );
}
