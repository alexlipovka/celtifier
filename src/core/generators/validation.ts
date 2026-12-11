import type { Vec2 } from "../math/index.ts";

/** Validates that `value` is a finite integer `>= min`. */
export function assertPositiveInt(value: number, name: string, min = 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}, received ${String(value)}`);
  }
  return value;
}

/** Validates that `value` is a finite number strictly greater than 0. */
export function assertPositiveFinite(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number, received ${String(value)}`);
  }
  return value;
}

/** Validates that `value` is a finite number greater than or equal to 0. */
export function assertNonNegativeFinite(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number, received ${String(value)}`);
  }
  return value;
}

/** Validates that a 2D point has finite coordinates. */
export function assertFiniteVec2(point: Vec2, name: string): Vec2 {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error(`${name} must have finite x and y coordinates`);
  }
  return point;
}

export interface RectGridOptions {
  readonly rows: number;
  readonly cols: number;
  readonly width?: number;
  readonly height?: number;
  readonly margin?: number;
  readonly origin?: Vec2;
}

export interface NormalizedRectGrid {
  readonly rows: number;
  readonly cols: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly startX: number;
  readonly startY: number;
}

const DEFAULT_WIDTH = 400;
const DEFAULT_HEIGHT = 400;

/** Validates rectangular grid options and computes inner dimensions and top-left start coordinates. */
export function normalizeRectGridOptions(opts: RectGridOptions): NormalizedRectGrid {
  const rows = assertPositiveInt(opts.rows, "rows", 1);
  const cols = assertPositiveInt(opts.cols, "cols", 1);
  const width = assertPositiveFinite(opts.width ?? DEFAULT_WIDTH, "width");
  const height = assertPositiveFinite(opts.height ?? DEFAULT_HEIGHT, "height");
  const margin = assertNonNegativeFinite(opts.margin ?? 0, "margin");
  const origin = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0) {
    throw new Error(`width - 2 * margin must be > 0 (got ${innerWidth})`);
  }
  if (innerHeight <= 0) {
    throw new Error(`height - 2 * margin must be > 0 (got ${innerHeight})`);
  }

  return {
    rows,
    cols,
    innerWidth,
    innerHeight,
    startX: origin.x + margin,
    startY: origin.y + margin,
  };
}
