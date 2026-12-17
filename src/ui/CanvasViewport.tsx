import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorToolController } from "../editor/index.ts";
import type { EditorContext, EditorTool } from "../editor/index.ts";
import { Canvas2DRenderer, ViewportController } from "../renderers/canvas2d/index.ts";
import { measureChromeInsets } from "./chromeInsets.ts";

export interface CanvasViewportHandle {
  fitToView: () => void;
  refitIfUntouched: () => void;
  getToolController: () => EditorToolController | null;
}

export interface CanvasViewportProps {
  readonly ctx: EditorContext;
  readonly onReady?: (handle: CanvasViewportHandle) => void;
}

export function resolveCanvasCursor(activeTool: EditorTool, spacePanning: boolean): string {
  if (spacePanning || activeTool === "pan") {
    return "grab";
  }
  if (
    activeTool === "draw" ||
    activeTool === "zone" ||
    activeTool === "sketch" ||
    activeTool === "breakline" ||
    activeTool === "strand" ||
    activeTool === "deleteFace" ||
    activeTool === "extrude" ||
    activeTool === "shape"
  ) {
    return "crosshair";
  }
  return "default";
}

export const CanvasViewport = forwardRef<CanvasViewportHandle, CanvasViewportProps>(
  function CanvasViewport({ ctx, onReady }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const viewportRef = useRef<ViewportController | null>(null);
    const toolsRef = useRef<EditorToolController | null>(null);
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;

    useImperativeHandle(
      ref,
      () => ({
        fitToView: () => {
          viewportRef.current?.fitToView();
        },
        refitIfUntouched: () => viewportRef.current?.refitIfUntouched(),
        getToolController: () => toolsRef.current,
      }),
      [],
    );

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }

      const tools = new EditorToolController(ctx);
      const renderer = new Canvas2DRenderer(canvas, ctx);
      const viewport = new ViewportController(canvas, ctx, tools, measureChromeInsets);
      toolsRef.current = tools;
      viewportRef.current = viewport;

      const syncCursor = (): void => {
        const { activeTool } = ctx.ui.getState();
        const { spacePanning } = ctx.transient.getState();
        canvas.style.cursor = resolveCanvasCursor(activeTool, spacePanning);
      };

      syncCursor();
      const unsubUi = ctx.ui.subscribe(syncCursor);
      const unsubTransient = ctx.transient.subscribe((state, prevState) => {
        if (state.spacePanning !== prevState.spacePanning) {
          syncCursor();
        }
      });

      renderer.resize();
      viewport.fitToView();

      const rafId =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(() => {
              if (renderer.resize()) {
                viewport.fitToView();
                renderer.scheduleRender();
              }
            })
          : null;

      onReadyRef.current?.({
        fitToView: () => viewport.fitToView(),
        refitIfUntouched: () => viewport.refitIfUntouched(),
        getToolController: () => tools,
      });

      return () => {
        if (rafId !== null && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(rafId);
        }
        unsubUi();
        unsubTransient();
        viewport.dispose();
        renderer.dispose();
        toolsRef.current = null;
        viewportRef.current = null;
      };
    }, [ctx]);

    return (
      <canvas
        ref={canvasRef}
        className="studio-canvas"
        aria-label="Celtic knot editor canvas"
      />
    );
  },
);
