import { describe, expect, test } from "bun:test";
import { solveKnot } from "../../knot/index.ts";
import {
  COONS_PATCH_PRESETS,
  createCoonsPatchPreset,
  evaluateCoonsPatch,
  generateCoonsPatchMesh,
  validateCoonsPatch,
} from "../index.ts";
import type { CoonsPatchControls } from "../index.ts";

/** Straight-sided 300 x 200 rectangle at the origin, handles at thirds. */
const RECT: CoonsPatchControls = {
  corners: [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 300, y: 200 },
    { x: 0, y: 200 },
  ],
  handles: {
    top: [
      { x: 100, y: 0 },
      { x: 200, y: 0 },
    ],
    right: [
      { x: 300, y: 200 / 3 },
      { x: 300, y: 400 / 3 },
    ],
    bottom: [
      { x: 100, y: 200 },
      { x: 200, y: 200 },
    ],
    left: [
      { x: 0, y: 200 / 3 },
      { x: 0, y: 400 / 3 },
    ],
  },
};

const BAND = 6;

function withTopHandles(controls: CoonsPatchControls, a: { x: number; y: number }, b: { x: number; y: number }): CoonsPatchControls {
  return { ...controls, handles: { ...controls.handles, top: [a, b] } };
}

describe("evaluateCoonsPatch", () => {
  test("reproduces a bilinear rectangle for straight boundaries", () => {
    const p = evaluateCoonsPatch(RECT, 0.25, 0.5);
    expect(p.x).toBeCloseTo(75, 9);
    expect(p.y).toBeCloseTo(100, 9);
  });

  test("interpolates the boundary curves exactly", () => {
    const arched = withTopHandles(RECT, { x: 0, y: -120 }, { x: 300, y: -120 });
    // Top curve at t = 0.5: 0.375 * (p1 + p2) + 0.125 * (p0 + p3) -> y = 0.75 * -120 = -90
    const p = evaluateCoonsPatch(arched, 0.5, 0);
    expect(p.x).toBeCloseTo(150, 9);
    expect(p.y).toBeCloseTo(-90, 9);
    const corner = evaluateCoonsPatch(arched, 1, 1);
    expect(corner).toEqual({ x: 300, y: 200 });
  });

  test("blends a bent top edge halfway into the interior", () => {
    const arched = withTopHandles(RECT, { x: 0, y: -120 }, { x: 300, y: -120 });
    // Coons correction at v = 0.5 is half of the top-curve displacement (-90): 100 - 45.
    expect(evaluateCoonsPatch(arched, 0.5, 0.5).y).toBeCloseTo(55, 9);
  });
});

describe("generateCoonsPatchMesh", () => {
  test("builds a rows x cols quad mesh", () => {
    const mesh = generateCoonsPatchMesh({ rows: 2, cols: 3, controls: RECT });

    expect(mesh.getFaces()).toHaveLength(6);
    expect(mesh.getVertices()).toHaveLength(12);
    expect(mesh.getVertices().some((v) => Math.abs(v.x - 100) < 1e-9 && Math.abs(v.y - 100) < 1e-9)).toBe(true);
    expect(solveKnot(mesh).loopCount).toBe(1);
  });

  test("validates positive integer dimensions", () => {
    expect(() => generateCoonsPatchMesh({ rows: 0, cols: 3, controls: RECT })).toThrow(/rows/);
    expect(() => generateCoonsPatchMesh({ rows: 2, cols: 1.5, controls: RECT })).toThrow(/cols/);
    const bad = { ...RECT, corners: [{ x: Number.NaN, y: 0 }, RECT.corners[1], RECT.corners[2], RECT.corners[3]] } as CoonsPatchControls;
    expect(() => generateCoonsPatchMesh({ rows: 2, cols: 2, controls: bad })).toThrow(/finite/);
  });

  test("rejects a patch whose sub-quads go concave", () => {
    // Pull the top edge's handles deep below the bottom edge: cells fold over.
    const folded = withTopHandles(RECT, { x: 100, y: 600 }, { x: 200, y: 600 });

    const report = validateCoonsPatch({ rows: 4, cols: 4, controls: folded });

    expect(report.valid).toBe(false);
    expect(report.invalidCells.length).toBeGreaterThan(0);
    expect(() => generateCoonsPatchMesh({ rows: 4, cols: 4, controls: folded })).toThrow(/invalid/i);
  });

  test("reports overlapping cells even when each cell is convex", () => {
    // Top and bottom follow the same self-looping cubic, offset by a thin band: the strip
    // crosses over itself where the curve loops.
    const loop = (dy: number) =>
      [
        { x: 0, y: dy },
        { x: 600, y: 300 + dy },
        { x: -300, y: 300 + dy },
        { x: 300, y: dy },
      ] as const;
    const [t0, t1, t2, t3] = loop(0);
    const [b0, b1, b2, b3] = loop(BAND);
    const looped: CoonsPatchControls = {
      corners: [t0, t3, b3, b0],
      handles: {
        top: [t1, t2],
        right: [
          { x: 300, y: BAND / 3 },
          { x: 300, y: (2 * BAND) / 3 },
        ],
        bottom: [b1, b2],
        left: [
          { x: 0, y: BAND / 3 },
          { x: 0, y: (2 * BAND) / 3 },
        ],
      },
    };

    const report = validateCoonsPatch({ rows: 1, cols: 40, controls: looped });

    expect(report.valid).toBe(false);
    expect(report.invalidCells.some((c) => c.reason === "overlap")).toBe(true);
  });

  test("validation returns the sampled grid for previews", () => {
    const report = validateCoonsPatch({ rows: 2, cols: 3, controls: RECT });
    expect(report.valid).toBe(true);
    expect(report.invalidCells).toEqual([]);
    expect(report.points).toHaveLength(3);
    expect(report.points[0]).toHaveLength(4);
    expect(report.points[2]![3]!.x).toBeCloseTo(300, 9);
    expect(report.points[2]![3]!.y).toBeCloseTo(200, 9);
  });
});

describe("createCoonsPatchPreset", () => {
  test("lists the five presets", () => {
    expect([...COONS_PATCH_PRESETS]).toEqual(["rectangle", "arch", "wave", "lens", "banner"]);
  });

  test("rectangle preset spans the requested box", () => {
    const controls = createCoonsPatchPreset("rectangle", { width: 300, height: 200, origin: { x: 10, y: 20 } });
    expect(controls.corners).toEqual([
      { x: 10, y: 20 },
      { x: 310, y: 20 },
      { x: 310, y: 220 },
      { x: 10, y: 220 },
    ]);
    const p = evaluateCoonsPatch(controls, 0.5, 0.5);
    expect(p.x).toBeCloseTo(160, 9);
    expect(p.y).toBeCloseTo(120, 9);
  });

  test("every preset generates a valid mesh at a typical density", () => {
    for (const preset of COONS_PATCH_PRESETS) {
      const controls = createCoonsPatchPreset(preset, { width: 400, height: 300 });
      const mesh = generateCoonsPatchMesh({ rows: 4, cols: 6, controls });
      expect(mesh.getFaces()).toHaveLength(24);
    }
  });

  test("rejects non-positive preset dimensions and unknown presets", () => {
    expect(() => createCoonsPatchPreset("arch", { width: 0, height: 100 })).toThrow(/width/);
    expect(() => createCoonsPatchPreset("arch", { width: 100, height: -1 })).toThrow(/height/);
    expect(() => createCoonsPatchPreset("blob" as "arch", {})).toThrow(/preset/);
  });
});
