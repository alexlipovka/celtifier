/** Pixels along each edge of a viewport that panels cover. */
export interface ViewportInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

type EdgeRect = Pick<DOMRectReadOnly, "top" | "right" | "bottom" | "left">;

export const NO_INSETS: ViewportInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** With less than this left uncovered along an axis, fitting there would shrink the knot to nothing. */
const MIN_FREE_PX = 160;

/** Insets that keep clear of every `panels` rect, each charged to the edge where it costs the smallest share of the viewport. */
export function computePanelInsets(viewport: EdgeRect, panels: readonly EdgeRect[]): ViewportInsets {
  const width = viewport.right - viewport.left;
  const height = viewport.bottom - viewport.top;
  const insets = { ...NO_INSETS };
  if (width <= 0 || height <= 0) {
    return insets;
  }

  for (const panel of panels) {
    if (panel.right <= panel.left || panel.bottom <= panel.top) {
      continue;
    }
    const costs = [
      { edge: "top", px: panel.bottom - viewport.top, size: height },
      { edge: "bottom", px: viewport.bottom - panel.top, size: height },
      { edge: "left", px: panel.right - viewport.left, size: width },
      { edge: "right", px: viewport.right - panel.left, size: width },
    ] as const;
    const { edge, px } = costs.reduce((best, cost) => (cost.px / cost.size < best.px / best.size ? cost : best));
    insets[edge] = Math.max(insets[edge], px);
  }

  if (width - insets.left - insets.right < MIN_FREE_PX) {
    insets.left = insets.right = 0;
  }
  if (height - insets.top - insets.bottom < MIN_FREE_PX) {
    insets.top = insets.bottom = 0;
  }
  return insets;
}
