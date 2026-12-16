import { describe, expect, test } from "bun:test";
import { NO_INSETS, computePanelInsets } from "../viewportInsets.ts";

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("computePanelInsets", () => {
  test("charges each desktop panel to its own edge", () => {
    const insets = computePanelInsets(rect(0, 0, 1440, 900), [
      rect(12, 12, 972, 40),
      rect(657, 58, 771, 40),
      rect(1160, 106, 268, 732),
      rect(463, 856, 513, 32),
    ]);
    expect(insets).toEqual({ top: 98, right: 280, bottom: 44, left: 0 });
  });

  test("charges a vertical rail to the left and a phone sheet to the bottom", () => {
    expect(computePanelInsets(rect(0, 0, 1200, 760), [rect(12, 12, 70, 460)])).toEqual({ ...NO_INSETS, left: 82 });
    expect(computePanelInsets(rect(0, 0, 390, 844), [rect(0, 492, 390, 352)])).toEqual({ ...NO_INSETS, bottom: 352 });
  });

  test("ignores an axis the panels leave almost no room on, and panels without a size", () => {
    expect(computePanelInsets(rect(0, 0, 390, 844), [rect(33, 12, 345, 281), rect(0, 366, 390, 478)])).toEqual(NO_INSETS);
    expect(computePanelInsets(rect(0, 0, 390, 844), [rect(0, 0, 0, 0)])).toEqual(NO_INSETS);
  });
});
