import { useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import type { EditorContext } from "../editor/index.ts";
import { CloseIcon } from "./Icons.tsx";
import { ClassificationLabel } from "./KnotMath.tsx";
import { MovedNotice } from "./MovedNotice.tsx";
import { UpdateNotice } from "./UpdateNotice.tsx";
import { formatKnotBadge, isTouchToolDrag, resolveStatusReadout } from "./studioHelpers.ts";

/** How long a phone shows a hint before clearing it off the canvas. */
const HINT_MS = 5000;

export interface StatusPillProps {
  readonly ctx: EditorContext;
  /** Rendered beside the pill on the same row. */
  readonly children?: ReactNode;
}

export function StatusPill({ ctx, children }: StatusPillProps) {
  const warningMessage = useStore(ctx.ui, (s) => s.warningMessage);
  const invariants = useStore(ctx.doc, (s) => s.getDerived().invariants);
  const linksOverlap = useStore(ctx.doc, (s) => s.getDerived().linkOverlaps.length > 0);
  const knotBadge = formatKnotBadge(invariants, linksOverlap);

  const zoomRef = useRef<HTMLSpanElement | null>(null);
  const strandRef = useRef<HTMLSpanElement | null>(null);
  const hintRef = useRef<HTMLSpanElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let restTimer: ReturnType<typeof setTimeout> | undefined;
    let shownText: string | null = null;

    const syncTransientReadout = (): void => {
      const transient = ctx.transient.getState();
      const readout = resolveStatusReadout(
        ctx.ui.getState(),
        transient,
        isTouchToolDrag(transient.toolDrag),
        ctx.doc.getState().project,
      );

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

      const text = `${readout.hintText}|${readout.strandText ?? ""}`;
      if (text !== shownText) {
        shownText = text;
        clearTimeout(restTimer);
        pillRef.current?.classList.remove("is-resting");
        if (!readout.isHintError && readout.strandText === null) {
          restTimer = setTimeout(() => pillRef.current?.classList.add("is-resting"), HINT_MS);
        }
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
        state.sketchMode !== prevState.sketchMode ||
        state.breaklineMode !== prevState.breaklineMode ||
        state.strandMode !== prevState.strandMode ||
        state.shapeMode !== prevState.shapeMode
      ) {
        syncTransientReadout();
      }
    });

    const unsubDoc = ctx.doc.subscribe(() => {
      if (ctx.transient.getState().stampDraft !== null) {
        syncTransientReadout();
      }
    });

    return () => {
      clearTimeout(restTimer);
      unsubTransient();
      unsubUi();
      unsubDoc();
    };
  }, [ctx]);

  return (
    <div className="studio-floating-bottom-center">
      <MovedNotice />
      <UpdateNotice />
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
        <div ref={pillRef} className="studio-panel studio-status-pill" aria-label="Editor status">
          <span ref={zoomRef} className="studio-status-zoom studio-mono">
            100%
          </span>
          {knotBadge !== null && (
            <span className="studio-status-knot" data-testid="status-knot-badge">
              {invariants.classification !== null && !linksOverlap ? (
                <ClassificationLabel classification={invariants.classification} />
              ) : (
                knotBadge
              )}
            </span>
          )}
          <span ref={strandRef} className="studio-status-strand" hidden />
          <span className="studio-divider" aria-hidden="true" />
          <span ref={hintRef} className="studio-status-hint" />
        </div>
        {children}
      </div>
    </div>
  );
}
