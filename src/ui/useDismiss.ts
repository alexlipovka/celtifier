import { useEffect } from "react";
import type { RefObject } from "react";

/** While `wrap` is given, call `onDismiss` on Escape and on a press outside it. */
export function useDismiss(wrap: RefObject<HTMLElement | null> | null, onDismiss: () => void): void {
  useEffect(() => {
    if (wrap === null) {
      return;
    }
    const handlePointerDown = (e: PointerEvent): void => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onDismiss();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [wrap, onDismiss]);
}
