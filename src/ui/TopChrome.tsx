import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

/** Lays the tool rail and action bar out in one wrapping row, so narrow screens stack them instead of overlapping. */
export function TopChrome({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);

  // Publishes the action bar's bottom edge so the right-hand inspector sits below it once the bars wrap.
  useEffect(() => {
    const el = ref.current;
    const bar = el?.querySelector(".studio-floating-top-right");
    if (!el || !bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--studio-top-chrome-bottom", `${bar.getBoundingClientRect().bottom}px`);
    });
    // The container resizes when the bar wraps to a new row, which moves the bar without resizing it.
    observer.observe(el);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--studio-top-chrome-bottom");
    };
  }, []);

  return (
    <div ref={ref} className="studio-top-chrome">
      {children}
    </div>
  );
}
