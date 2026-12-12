import { lerp } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

/** A point of a flattened strand, rail or bridge; its ribbon has the global width when `widthScale` is omitted. */
export interface RibbonPoint extends Vec2 {
  readonly widthScale?: number;
  /** The ribbon's outer edge comes to a sharp point here, whatever the corner join. */
  readonly isTip?: boolean;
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
