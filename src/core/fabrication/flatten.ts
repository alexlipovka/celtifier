import type { StrandCurve } from "../curves/index.ts";
import { splitCubicBezier } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { DEFAULT_FABRICATION_CHORD_TOLERANCE } from "./params.ts";

const MAX_FLATTEN_DEPTH = 14;
const DUPLICATE_EPS_SQ = 1e-18;

export function assertFiniteVec2(v: Vec2, context = "point"): void {
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) {
    throw new Error(`Non-finite coordinate in ${context}: (${String(v.x)}, ${String(v.y)})`);
  }
}

export function assertFiniteBezier(b: CubicBezier): void {
  assertFiniteVec2(b.p0, "cubic Bezier p0");
  assertFiniteVec2(b.p1, "cubic Bezier p1");
  assertFiniteVec2(b.p2, "cubic Bezier p2");
  assertFiniteVec2(b.p3, "cubic Bezier p3");
}

function validateChordTolerance(chordTolerance: number): void {
  if (
    typeof chordTolerance !== "number" ||
    !Number.isFinite(chordTolerance) ||
    chordTolerance <= 0
  ) {
    throw new Error(
      `chordTolerance must be a finite number > 0, received ${String(chordTolerance)}`,
    );
  }
}

/**
 * Exact parametric upper bound on squared deviation of `b` from the linear chord `(p0 -> p3)`:
 *   max_{t in [0, 1]} ||B(t) - lerp(p0, p3, t)|| <= (3/4) * max(||p1 - lerp(1/3)||, ||p2 - lerp(2/3)||).
 */
function maxDeviationSq(b: CubicBezier): number {
  const l1x = (2 * b.p0.x + b.p3.x) / 3;
  const l1y = (2 * b.p0.y + b.p3.y) / 3;
  const l2x = (b.p0.x + 2 * b.p3.x) / 3;
  const l2y = (b.p0.y + 2 * b.p3.y) / 3;

  const d1x = b.p1.x - l1x;
  const d1y = b.p1.y - l1y;
  const d2x = b.p2.x - l2x;
  const d2y = b.p2.y - l2y;

  return 0.5625 * Math.max(d1x * d1x + d1y * d1y, d2x * d2x + d2y * d2y);
}

function appendPointDeduplicated(out: Vec2[], pt: Vec2): void {
  const prev = out[out.length - 1];
  if (prev) {
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    if (dx * dx + dy * dy <= DUPLICATE_EPS_SQ) {
      return;
    }
  }
  out.push(pt);
}

function flattenBezierRecursive(
  b: CubicBezier,
  tolSq: number,
  depth: number,
  out: Vec2[],
): void {
  if (depth >= MAX_FLATTEN_DEPTH || maxDeviationSq(b) <= tolSq) {
    appendPointDeduplicated(out, b.p3);
    return;
  }
  const { left, right } = splitCubicBezier(b, 0.5);
  flattenBezierRecursive(left, tolSq, depth + 1, out);
  flattenBezierRecursive(right, tolSq, depth + 1, out);
}

/** Adaptively flatten a single cubic Bezier curve within `chordTolerance` world units. */
export function flattenCubicBezier(
  bezier: CubicBezier,
  chordTolerance: number = DEFAULT_FABRICATION_CHORD_TOLERANCE,
): Vec2[] {
  validateChordTolerance(chordTolerance);
  assertFiniteBezier(bezier);
  const out: Vec2[] = [bezier.p0];
  flattenBezierRecursive(bezier, chordTolerance * chordTolerance, 0, out);
  if (out.length === 1) {
    out.push(bezier.p3);
  }
  return out;
}

/** Adaptively flatten a sequence of connected cubic Bezier segments into a polyline. */
export function flattenBezierSegments(
  segments: readonly CubicBezier[],
  chordTolerance: number = DEFAULT_FABRICATION_CHORD_TOLERANCE,
  closed = false,
): Vec2[] {
  validateChordTolerance(chordTolerance);
  if (segments.length === 0) {
    return [];
  }
  const tolSq = chordTolerance * chordTolerance;
  const out: Vec2[] = [];
  const first = segments[0]!;
  assertFiniteBezier(first);
  out.push(first.p0);

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    assertFiniteBezier(seg);
    flattenBezierRecursive(seg, tolSq, 0, out);
  }

  if (closed && out.length > 1) {
    const firstPt = out[0]!;
    const lastPt = out[out.length - 1]!;
    const dx = firstPt.x - lastPt.x;
    const dy = firstPt.y - lastPt.y;
    if (dx * dx + dy * dy <= DUPLICATE_EPS_SQ) {
      out.pop();
    }
  }

  return out;
}

/** Adaptively flatten a closed `StrandCurve` into a closed polyline (without duplicate end point). */
export function flattenStrandCurve(
  strand: StrandCurve,
  chordTolerance: number = DEFAULT_FABRICATION_CHORD_TOLERANCE,
): Vec2[] {
  return flattenBezierSegments(strand.segments, chordTolerance, true);
}
