import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { EditorContext } from "../../editor/index.ts";
import type { ViewportInsets } from "../viewportInsets.ts";
import { ThreeViewportController } from "./ThreeViewportController.ts";

export interface Viewport3DHandle {
  fitToView: () => void;
  refitIfUntouched: () => void;
}

export interface Viewport3DProps {
  readonly ctx: EditorContext;
  /** Space to keep clear when fitting. Pass a stable function: a new one rebuilds the viewport. */
  readonly getInsets?: () => ViewportInsets;
}

export const Viewport3D = forwardRef<Viewport3DHandle, Viewport3DProps>(function Viewport3D(
  { ctx, getInsets },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<ThreeViewportController | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      fitToView: () => {
        controllerRef.current?.fitToView();
      },
      refitIfUntouched: () => controllerRef.current?.refitIfUntouched(),
    }),
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    let controller: ThreeViewportController | null = null;
    try {
      controller = new ThreeViewportController(canvas, ctx, getInsets);
      controllerRef.current = controller;
      setWebglError(null);
      controller.resize();
      controller.fitToView();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not initialize 3D WebGL viewport";
      setWebglError(msg);
      return;
    }

    const rafId =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            if (controller?.resize()) {
              controller.fitToView();
            }
          })
        : null;

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      controller?.dispose();
      controllerRef.current = null;
    };
  }, [ctx, getInsets]);

  if (webglError !== null) {
    return (
      <div className="studio-viewport-fallback" role="alert">
        <span>3D viewport unavailable: {webglError}</span>
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className="studio-canvas studio-canvas-3d"
      aria-label="Celtic knot 3D viewport"
    />
  );
});
