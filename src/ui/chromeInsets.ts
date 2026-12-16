import { computePanelInsets } from "../renderers/viewportInsets.ts";
import type { ViewportInsets } from "../renderers/viewportInsets.ts";

const CHROME_SELECTOR = [
  ".studio-floating-top-left",
  ".studio-floating-top-right",
  ".studio-inspector",
  ".studio-floating-inspector-collapsed",
  ".studio-status-row",
].join(",");

/** Measure how much of the window the floating toolbars and panels cover. */
export function measureChromeInsets(): ViewportInsets {
  const panels = [...document.querySelectorAll(CHROME_SELECTOR)].map((el) => el.getBoundingClientRect());
  return computePanelInsets({ top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }, panels);
}
