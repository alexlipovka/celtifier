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
    expect(cutFolds({ points: square, folds: square.map(() => false), closed: true }, 10)).toEqual({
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
    const { points: cut, indexOf } = cutFolds({ points, folds: [false, true, false, false, false], closed: true }, 100);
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
    expect(cutFolds({ points: square, folds, closed: true }, 10)).toEqual({ points: [{ x: 2, y: 2 }], indexOf: [0, 0, 0, 0] });
  });

  describe("open path", () => {
    test("a fold is cut off where the paths beside it cross", () => {
      const points = [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 8, y: -2 },
        { x: 8, y: 10 },
      ];
      expect(cutFolds({ points, folds: [false, true, false, false], closed: false }, 100)).toEqual({
        points: [points[0]!, { x: 8, y: 0 }, points[3]!],
        indexOf: [0, 1, 1, 2],
      });
    });

    test.each([
      { name: "start", xs: [0, -1, 3, 6], folds: [true, false, false, false] },
      { name: "end", xs: [0, 3, 7, 6], folds: [false, false, true, false] },
    ])("a fold at the $name leaves both ends in place", ({ xs, folds }) => {
      const points = xs.map((x) => ({ x, y: 0 }));
      const { points: cut } = cutFolds({ points, folds, closed: false }, 10);
      expect(cut).toEqual([0, 3, 6].map((x) => ({ x, y: 0 })));
    });

    test("a fold with too little path left to turn runs straight to the end", () => {
      const points = [
        { x: 0, y: 0 },
        { x: 0, y: 10 },
        { x: 4, y: 6 },
        { x: 3, y: 6 },
      ];
      const { points: cut } = cutFolds({ points, folds: [false, true, false, false], closed: false }, 100);
      expect(cut).toEqual([points[0]!, points[3]!]);
    });

    test("its ends are never joined", () => {
      expect(cutFolds({ points: square, folds: [false, false, false, true], closed: false }, 10)).toEqual({
        points: square,
        indexOf: [0, 1, 2, 3],
      });
    });
  });
});
