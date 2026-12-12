import { describe, expect, test } from "bun:test";
import { resolveRibbonStrokeStyle } from "../../../core/index.ts";
import { planKnotRibbonStrokes } from "../ribbonPlan.ts";
import type { KnotRibbonPlanInput } from "../ribbonPlan.ts";

const base: KnotRibbonPlanInput = {
  strands: [{ strandId: "s0" }, { strandId: "s1" }],
  bridges: [{ overStrandId: "s1" }],
  strandColors: ["#aa0000", "#00aa00"],
  ribbonWidth: 10,
  crossingGap: 2,
  stroke: resolveRibbonStrokeStyle(),
  inkColor: "#111111",
  haloColor: "#fafafa",
  highlightedStrandId: null,
  theme: "light",
};

function summarize(input: KnotRibbonPlanInput) {
  return planKnotRibbonStrokes(input).map((op) => `${op.pass}:${op.index}:${op.color}:${op.width}:${op.cap}:${op.alpha}`);
}

describe("planKnotRibbonStrokes", () => {
  test("solid: strands, then bridge halos, then bridge over-strokes", () => {
    expect(summarize(base)).toEqual([
      "strand:0:#aa0000:10:round:1",
      "strand:1:#00aa00:10:round:1",
      "halo:0:#fafafa:14:butt:1",
      "bridge:0:#00aa00:10:butt:1",
    ]);
  });

  test("outlined: every strand and bridge gets outline then fill, outer width locked to ribbonWidth", () => {
    const stroke = resolveRibbonStrokeStyle({ ribbonStyle: "outlined", outlineWidth: 2 });
    expect(summarize({ ...base, stroke })).toEqual([
      "strand:0:#111111:10:round:1",
      "strand:0:#aa0000:6:round:1",
      "strand:1:#111111:10:round:1",
      "strand:1:#00aa00:6:round:1",
      "halo:0:#fafafa:14:butt:1",
      "bridge:0:#111111:10:butt:1",
      "bridge:0:#00aa00:6:butt:1",
    ]);
  });

  test("double: rails then a slit in the canvas background color", () => {
    const stroke = resolveRibbonStrokeStyle({ ribbonStyle: "double", doubleGapRatio: 0.5 });
    expect(summarize({ ...base, strands: [{ strandId: "s0" }], bridges: [], stroke })).toEqual([
      "strand:0:#aa0000:10:round:1",
      "strand:0:#fafafa:5:round:1",
    ]);
  });

  test("a highlighted strand dims the others and gets a contrasting centerline on its strand and over-bridges", () => {
    const ops = planKnotRibbonStrokes({ ...base, highlightedStrandId: "s1" });
    expect(ops.map((op) => `${op.pass}:${op.index}:${op.alpha}`)).toEqual([
      "strand:0:0.22",
      "strand:1:1",
      "centerline:1:1",
      "halo:0:1",
      "bridge:0:1",
      "bridgeCenterline:0:1",
    ]);
    const centerline = ops.find((op) => op.pass === "centerline")!;
    expect(centerline.color).toBe("#38bdf8");
    expect(centerline.width).toBe(2.2);
  });

  test("the centerline switches to amber when the strand already uses the accent color", () => {
    const ops = planKnotRibbonStrokes({
      ...base,
      strandColors: ["#aa0000", "#38BDF8"],
      highlightedStrandId: "s1",
    });
    expect(ops.find((op) => op.pass === "centerline")!.color).toBe("#f59e0b");
  });
});

describe("planKnotRibbonStrokes — interlaced rails", () => {
  // railWidth=3, innerGap=4, effectiveGap=1.8 -> halo=6.6
  const interlacedBase: KnotRibbonPlanInput = {
    ...base,
    rails: [{ strandIndex: 0 }, { strandIndex: 0 }, { strandIndex: 1 }, { strandIndex: 1 }],
    bridges: [{ overStrandId: "s1" }, { overStrandId: "s0" }],
    crossingGap: 3,
    stroke: resolveRibbonStrokeStyle({ ribbonStyle: "interlaced", doubleGapRatio: 0.4 }),
  };

  test("emits rails, then bridge halos, then bridge rail over-strokes", () => {
    expect(summarize(interlacedBase)).toEqual([
      "rail:0:#aa0000:3:round:1",
      "rail:1:#aa0000:3:round:1",
      "rail:2:#00aa00:3:round:1",
      "rail:3:#00aa00:3:round:1",
      "halo:0:#fafafa:6.6:butt:1",
      "halo:1:#fafafa:6.6:butt:1",
      "bridge:0:#00aa00:3:butt:1",
      "bridge:1:#aa0000:3:butt:1",
    ]);
  });

  test("highlights a strand by dimming other rails/bridges and drawing a contrasting strand centerline", () => {
    const ops = planKnotRibbonStrokes({
      ...interlacedBase,
      highlightedStrandId: "s1",
    });
    expect(ops.map((op) => `${op.pass}:${op.index}:${op.alpha}`)).toEqual([
      "rail:0:0.22",
      "rail:1:0.22",
      "rail:2:1",
      "rail:3:1",
      "centerline:1:1",
      "halo:0:1",
      "halo:1:1",
      "bridge:0:1",
      "bridge:1:0.22",
    ]);
    const centerline = ops.find((op) => op.pass === "centerline")!;
    expect(centerline.color).toBe("#38bdf8");
    expect(centerline.width).toBe(2.2);
    expect(centerline.cap).toBe("round");

    const amberOps = planKnotRibbonStrokes({
      ...interlacedBase,
      strandColors: ["#aa0000", "#38BDF8"],
      highlightedStrandId: "s1",
    });
    expect(amberOps.find((op) => op.pass === "centerline")!.color).toBe("#f59e0b");
  });

  test("open strands and open rails honor endCap butt vs round while closed ones stay round", () => {
    const openInput: KnotRibbonPlanInput = {
      ...base,
      strands: [{ strandId: "s0", closed: false }, { strandId: "s1", closed: true }],
      stroke: resolveRibbonStrokeStyle({ endCap: "flat" }),
    };
    expect(summarize(openInput)).toEqual([
      "strand:0:#aa0000:10:butt:1",
      "strand:1:#00aa00:10:round:1",
      "halo:0:#fafafa:14:butt:1",
      "bridge:0:#00aa00:10:butt:1",
    ]);
    const roundOpen = planKnotRibbonStrokes({
      ...openInput,
      stroke: resolveRibbonStrokeStyle({ endCap: "round" }),
    });
    expect(roundOpen[0]!.cap).toBe("round");

    const openInterlaced = planKnotRibbonStrokes({
      ...interlacedBase,
      strands: [{ strandId: "s0", closed: false }, { strandId: "s1", closed: true }],
      rails: [
        { strandIndex: 0, closed: false },
        { strandIndex: 0, closed: false },
        { strandIndex: 1, closed: true },
        { strandIndex: 1, closed: true },
      ],
      stroke: resolveRibbonStrokeStyle({ ribbonStyle: "interlaced", doubleGapRatio: 0.4, endCap: "flat" }),
    });
    expect(openInterlaced.slice(0, 4).map((o) => o.cap)).toEqual(["butt", "butt", "round", "round"]);
  });
});
