import { describe, expect, test } from "bun:test";
import { addSketchStroke, encloseSketch, findSketchStrokeAt, solveKnot } from "../../index.ts";
import type { SketchStroke, Vec2 } from "../../index.ts";

const TOL = 10;

const path = (...points: [number, number][]): Vec2[] => points.map(([x, y]) => ({ x, y }));

function sketch(...paths: Vec2[][]): readonly SketchStroke[] {
  return paths.reduce<readonly SketchStroke[]>((strokes, p) => addSketchStroke(strokes, p, TOL), []);
}

/** Strokes as sorted "x,y x,y" end pairs, ignoring direction. */
function ends(strokes: readonly SketchStroke[]): string[] {
  const name = (p: Vec2): string => `${Math.round(p.x)},${Math.round(p.y)}`;
  return strokes.map(({ points }) => [name(points[0]!), name(points.at(-1)!)].sort().join(" ")).sort();
}

describe("addSketchStroke", () => {
  test("strokes that cross are split where they meet", () => {
    const strokes = sketch(path([0, 0], [200, 0]), path([100, -100], [100, 100]));
    expect(ends(strokes)).toEqual(["0,0 100,0", "100,-100 100,0", "100,0 100,100", "100,0 200,0"]);
  });

  test("ends close to a junction join it, so a triangle need not be drawn perfectly", () => {
    const strokes = sketch(path([0, 0], [200, 4]), path([203, 0], [100, 150]), path([96, 153], [-5, 4]));
    expect(strokes).toHaveLength(3);
    expect(new Set(strokes.flatMap(({ points }) => points.map((p) => `${p.x},${p.y}`))).size).toBe(3);
    expect(solveKnot(encloseSketch(strokes).mesh).crossings).toHaveLength(3);
  });

  test("a small overshoot past another stroke is culled", () => {
    expect(ends(sketch(path([0, 0], [200, 0]), path([100, 100], [100, -6])))).toEqual([
      "0,0 100,0",
      "100,0 100,100",
      "100,0 200,0",
    ]);
  });

  test("a hand-drawn overshoot longer than the merge distance is culled too, on either stroke", () => {
    const crossed = ["0,0 100,0", "100,0 100,100", "100,0 200,0"];
    expect(ends(sketch(path([0, 0], [200, 0]), path([100, 100], [100, -18])))).toEqual(crossed);
    expect(ends(sketch(path([100, 100], [100, -18]), path([0, 0], [200, 0])))).toEqual(crossed);
  });

  test("a short end that another stroke hangs on is kept", () => {
    const strokes = sketch(path([100, 100], [100, -18]), path([100, -18], [200, -90]), path([0, 0], [200, 0]));
    expect(ends(strokes)).toContain("100,-18 100,0");
  });

  test("an end that stops just short of a stroke joins it", () => {
    expect(sketch(path([0, 0], [200, 0]), path([100, 100], [100, 6]))).toHaveLength(3);
  });

  test("a stroke passing close to a junction goes through it", () => {
    const strokes = sketch(path([0, 0], [100, 0]), path([100, 0], [200, 0]), path([104, -100], [104, 100]));
    expect(ends(strokes)).toEqual(["0,0 100,0", "100,0 104,-100", "100,0 104,100", "100,0 200,0"]);
  });

  test("a shaky but nearly straight freehand stroke becomes one straight edge", () => {
    const shaky = Array.from({ length: 41 }, (_, i) => ({ x: i * 5, y: 4 * Math.sin(i) }));
    expect(sketch(shaky)).toEqual([{ points: [shaky[0]!, shaky.at(-1)!] }]);
  });

  test("a clearly bent stroke keeps its bend and stays one edge", () => {
    const arc = Array.from({ length: 41 }, (_, i) => ({
      x: -100 * Math.cos((i * Math.PI) / 40),
      y: 100 * Math.sin((i * Math.PI) / 40),
    }));
    const strokes = sketch(arc);
    expect(strokes).toHaveLength(1);
    expect(Math.max(...strokes[0]!.points.map((p) => p.y))).toBeGreaterThan(90);
    expect(strokes[0]!.points.length).toBeLessThan(10);
  });

  test("two arcs between the same junctions are two edges", () => {
    const strokes = sketch(
      path([0, 0], [60, 50], [140, 50], [200, 0]),
      path([0, 0], [60, -50], [140, -50], [200, 0]),
    );
    expect(strokes).toHaveLength(2);
    expect(solveKnot(encloseSketch(strokes).mesh).strands).toHaveLength(2);
  });

  test("a freehand ring closes into a loop", () => {
    const ring = Array.from({ length: 61 }, (_, i) => ({
      x: 100 * Math.cos((i * 2 * Math.PI) / 60.5),
      y: 100 * Math.sin((i * 2 * Math.PI) / 60.5),
    }));
    const [loop, ...rest] = sketch(ring);
    expect(rest).toEqual([]);
    expect(loop!.points[0]).toEqual(loop!.points.at(-1)!);
    expect(solveKnot(encloseSketch([loop!]).mesh).crossings).toHaveLength(loop!.points.length - 1);
  });

  test("a stroke that crosses itself is split at its own crossing", () => {
    const strokes = sketch(path([0, 0], [200, 0], [200, 100], [100, 100], [100, -100]));
    expect(ends(strokes)).toEqual(["0,0 100,0", "100,-100 100,0", "100,0 100,0"]);
  });

  test("drawing over an existing stroke adds nothing, and drawing past its end adds only the rest", () => {
    const base = sketch(path([0, 0], [100, 0]));
    expect(addSketchStroke(base, path([0, 2], [100, -2]), TOL)).toEqual(base);
    expect(ends(addSketchStroke(base, path([40, 0], [180, 0]), TOL))).toEqual([
      "0,0 40,0",
      "100,0 180,0",
      "100,0 40,0",
    ]);
  });

  test("a click without a drag adds nothing", () => {
    expect(sketch(path([5, 5], [7, 6]))).toEqual([]);
    expect(sketch(path([5, 5]))).toEqual([]);
  });

  test("cutting across the narrow tip of a leaf leaves one edge there, not two on top of each other", () => {
    const leaf = sketch(path([0, 0], [200, 0]), path([0, 0], [100, 50], [200, 0]));
    const strokes = addSketchStroke(leaf, path([14, -80], [14, 80]), TOL);
    expect(strokes).toHaveLength(5);
  });

  test("both halves of a split stroke keep its state", () => {
    const [stroke] = sketch(path([0, 0], [200, 0]));
    const strokes = addSketchStroke([{ ...stroke!, state: "wall" }], path([100, 0], [100, 100]), TOL);
    expect(strokes.map((s) => s.state)).toEqual(["wall", "wall", undefined]);
  });

  test("an untouched stroke is returned as it was", () => {
    const base = sketch(path([0, 0], [100, 0]));
    expect(addSketchStroke(base, path([0, 50], [100, 50]), TOL)[0]).toBe(base[0]!);
  });
});

test("findSketchStrokeAt picks the nearest stroke within reach", () => {
  const strokes = sketch(path([0, 0], [100, 0]), path([0, 50], [100, 50]));
  expect(findSketchStrokeAt(strokes, { x: 50, y: 44 }, 10)).toBe(1);
  expect(findSketchStrokeAt(strokes, { x: 50, y: 25 }, 10)).toBeNull();
});
