import { cubicBezierTangent, lerp } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { isCornerTurn } from "./outerCorner.ts";

/** A point of a flattened strand, rail or bridge; its ribbon has the global width when `widthScale` is omitted. */
export interface RibbonPoint extends Vec2 {
  readonly widthScale?: number;
  /** The ribbon's outer edge comes to a sharp point here, whatever the corner join. */
  readonly isTip?: boolean;
  /** Directions of the curve into and out of a corner here, which the chords of a flattened curve only come close to. */
  readonly corner?: { readonly tanIn: Vec2; readonly tanOut: Vec2 };
}

/** `point`, where `before` runs into `after`, with the directions of the two if they meet at a corner. */
export function withCorner(point: RibbonPoint, before: CubicBezier | undefined, after: CubicBezier | undefined): RibbonPoint {
  if (!before || !after) return point;
  const [tanIn, tanOut] = [cubicBezierTangent(before, 1), cubicBezierTangent(after, 0)];
  return isCornerTurn(tanIn, tanOut) ? { ...point, corner: { tanIn, tanOut } } : point;
}

export function ribbonPoint({ x, y }: Vec2, widthScale: number | undefined): RibbonPoint {
  return widthScale === undefined ? { x, y } : { x, y, widthScale };
}

export function lerpRibbonPoint(a: RibbonPoint, b: RibbonPoint, t: number): RibbonPoint {
  if (a.widthScale === undefined && b.widthScale === undefined) {
    return lerp(a, b, t);
  }
  const from = a.widthScale ?? 1;
  return ribbonPoint(lerp(a, b, t), from + ((b.widthScale ?? 1) - from) * t);
}
