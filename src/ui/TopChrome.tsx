import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

/** The row along the top edge: the mode bar, where it fits, and the action bar. */
export function TopChrome({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);

  // Publishes the action bar's bottom edge so the right-hand inspector sits below it whatever its height.
  useEffect(() => {
    const el = ref.current;
    const bar = el?.querySelector(".studio-floating-top-right");
    if (!el || !bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--studio-top-chrome-bottom", `${bar.getBoundingClientRect().bottom}px`);
    });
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
