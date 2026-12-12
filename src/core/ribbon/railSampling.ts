import { clamp, dist } from "../math/index.ts";
import { lerpRibbonPoint } from "./ribbonPoint.ts";
import type { RibbonPoint } from "./ribbonPoint.ts";

const MIN_SPACING = 1e-9;

/** Polyline with cumulative arc lengths; when `closed`, `loopLen` includes the closing segment. */
export interface ArcLengthLoop {
  readonly points: readonly RibbonPoint[];
  readonly arcLengths: readonly number[];
  readonly loopLen: number;
  readonly closed: boolean;
}

export interface ArcSample {
  readonly pt: RibbonPoint;
  /** Continues past the loop's seam instead of wrapping back to 0. */
  readonly arcLen: number;
}

export function buildArcLengthLoop(points: readonly RibbonPoint[], closed: boolean = true): ArcLengthLoop {
  const arcLengths: number[] = [];
  let loopLen = 0;
  points.forEach((pt, i) => {
    arcLengths.push(loopLen);
    if (closed || i + 1 < points.length) {
      loopLen += dist(pt, points[(i + 1) % points.length]!);
    }
  });
  return { points, arcLengths, loopLen, closed };
}

export function wrapArcLen(s: number, loopLen: number): number {
  if (loopLen <= 0) return 0;
  const r = s % loopLen;
  return r < 0 ? r + loopLen : r;
}

function segmentIndexAt(arcLengths: readonly number[], s: number): number {
  let lo = 0;
  let hi = arcLengths.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arcLengths[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function pointAtArcLen(loop: ArcLengthLoop, arcLen: number): RibbonPoint {
  if (loop.points.length === 0) {
    return { x: 0, y: 0 };
  }
  if (loop.points.length === 1) {
    return loop.points[0]!;
  }
  if (!loop.closed) {
    const s = clamp(arcLen, 0, loop.loopLen);
    const i = Math.min(segmentIndexAt(loop.arcLengths, s), loop.points.length - 2);
    const a = loop.points[i]!;
    const b = loop.points[i + 1]!;
    const segLen = dist(a, b);
    return segLen > 1e-12 ? lerpRibbonPoint(a, b, Math.min(1, (s - loop.arcLengths[i]!) / segLen)) : a;
  }
  const s = wrapArcLen(arcLen, loop.loopLen);
  const i = segmentIndexAt(loop.arcLengths, s);
  const a = loop.points[i]!;
  const b = loop.points[(i + 1) % loop.points.length]!;
  const segLen = dist(a, b);
  return segLen > 1e-12 ? lerpRibbonPoint(a, b, Math.min(1, (s - loop.arcLengths[i]!) / segLen)) : a;
}

/** Both ends and every point between them, for at most one lap (or clamped to `[0, loopLen]` when open). */
export function sampleArcRange(loop: ArcLengthLoop, start: number, end: number): ArcSample[] {
  const { points, arcLengths, loopLen, closed } = loop;
  if (!closed) {
    if (points.length === 0) {
      return [];
    }
    const s0 = Math.max(0, start);
    const s1 = Math.min(loopLen, end);
    if (s1 - s0 <= 1e-12) {
      return [];
    }
    const out: ArcSample[] = [{ pt: pointAtArcLen(loop, s0), arcLen: s0 }];
    for (let i = 1; i < points.length; i++) {
      const s = arcLengths[i]!;
      if (s <= s0 + MIN_SPACING) continue;
      if (s >= s1 - MIN_SPACING) break;
      if (s - out[out.length - 1]!.arcLen > MIN_SPACING) {
        out.push({ pt: points[i]!, arcLen: s });
      }
    }
    out.push({ pt: pointAtArcLen(loop, s1), arcLen: s1 });
    return out;
  }
  const span = Math.min(end - start, loopLen * 0.999999);
  if (span <= 1e-12) {
    return [];
  }
  const s0 = wrapArcLen(start, loopLen);
  const first = segmentIndexAt(arcLengths, s0);
  const out: ArcSample[] = [{ pt: pointAtArcLen(loop, s0), arcLen: start }];
  for (let k = 1; k <= points.length; k++) {
    const i = first + k;
    const ahead = arcLengths[i % points.length]! + (i >= points.length ? loopLen : 0) - s0;
    if (ahead >= span - MIN_SPACING) {
      break;
    }
    if (start + ahead - out[out.length - 1]!.arcLen > MIN_SPACING) {
      out.push({ pt: points[i % points.length]!, arcLen: start + ahead });
    }
  }
  out.push({ pt: pointAtArcLen(loop, s0 + span), arcLen: start + span });
  return out;
}
