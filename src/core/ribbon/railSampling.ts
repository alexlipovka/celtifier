import { dist, lerp } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

const MIN_SPACING = 1e-9;

/** Closed polyline with the arc length at each point; `loopLen` includes the closing segment. */
export interface ArcLengthLoop {
  readonly points: readonly Vec2[];
  readonly arcLengths: readonly number[];
  readonly loopLen: number;
}

export interface ArcSample {
  readonly pt: Vec2;
  /** Continues past the loop's seam instead of wrapping back to 0. */
  readonly arcLen: number;
}

export function buildArcLengthLoop(points: readonly Vec2[]): ArcLengthLoop {
  const arcLengths: number[] = [];
  let loopLen = 0;
  points.forEach((pt, i) => {
    arcLengths.push(loopLen);
    loopLen += dist(pt, points[(i + 1) % points.length]!);
  });
  return { points, arcLengths, loopLen };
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

export function pointAtArcLen(loop: ArcLengthLoop, arcLen: number): Vec2 {
  const s = wrapArcLen(arcLen, loop.loopLen);
  const i = segmentIndexAt(loop.arcLengths, s);
  const a = loop.points[i]!;
  const b = loop.points[(i + 1) % loop.points.length]!;
  const segLen = dist(a, b);
  return segLen > 1e-12 ? lerp(a, b, Math.min(1, (s - loop.arcLengths[i]!) / segLen)) : a;
}

/** Both ends and every loop point between them, for at most one lap. */
export function sampleArcRange(loop: ArcLengthLoop, start: number, end: number): ArcSample[] {
  const { points, arcLengths, loopLen } = loop;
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
