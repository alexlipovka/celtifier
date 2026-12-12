import { describe, expect, test } from "bun:test";
import { cutFolds } from "../cutFolds.ts";

describe("cutFolds", () => {
  const square = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 4 },
    { x: 0, y: 4 },
  ];

  test("a path without folds stays as it is", () => {
    expect(cutFolds({ points: square, folds: square.map(() => false) }, 10)).toEqual({
      points: square,
      indexOf: [0, 1, 2, 3],
    });
  });

  test("a fold is cut off where the paths beside it cross", () => {
    // Overshoots the corner at (8, 0) and comes back below it.
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 8, y: -2 },
      { x: 8, y: 10 },
      { x: 0, y: 10 },
    ];
    const { points: cut, indexOf } = cutFolds({ points, folds: [false, true, false, false, false] }, 100);
    expect(cut).toEqual([
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 10 },
      { x: 0, y: 10 },
    ]);
    expect(indexOf).toEqual([0, 1, 1, 2, 3]);
  });

  test.each([
    { name: "every stretch is a fold", folds: [true, true, true, true] },
    { name: "all but one stretch is a fold", folds: [true, true, false, true] },
  ])("a path shrinks to its middle when $name", ({ folds }) => {
    expect(cutFolds({ points: square, folds }, 10)).toEqual({ points: [{ x: 2, y: 2 }], indexOf: [0, 0, 0, 0] });
  });
});
