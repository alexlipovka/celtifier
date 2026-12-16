import type { StrandCurve } from "../curves/index.ts";
import { isFlatCubicBezier, splitCubicBezier } from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { ribbonPoint, withCorner } from "../ribbon/index.ts";
import type { RibbonPoint } from "../ribbon/index.ts";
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

function appendPointDeduplicated(out: RibbonPoint[], pt: RibbonPoint): void {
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
  out: RibbonPoint[],
): void {
  if (depth >= MAX_FLATTEN_DEPTH || isFlatCubicBezier(b, tolSq)) {
    appendPointDeduplicated(out, ribbonPoint(b.p3, b.taper?.[3]));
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

/** Adaptively flatten a sequence of connected cubic Bezier segments into a polyline that keeps their width scales. */
export function flattenBezierSegments(
  segments: readonly CubicBezier[],
  chordTolerance: number = DEFAULT_FABRICATION_CHORD_TOLERANCE,
  closed = false,
): RibbonPoint[] {
  validateChordTolerance(chordTolerance);
  if (segments.length === 0) {
    return [];
  }
  const tolSq = chordTolerance * chordTolerance;
  const out: RibbonPoint[] = [];
  const first = segments[0]!;
  assertFiniteBezier(first);
  out.push(ribbonPoint(first.p0, first.taper?.[0]));

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    assertFiniteBezier(seg);
    flattenBezierRecursive(seg, tolSq, 0, out);
    out.push(withCorner(out.pop()!, seg, segments[i + 1]));
  }

  if (closed && out.length > 1) {
    const firstPt = out[0]!;
    const lastPt = out[out.length - 1]!;
    const dx = firstPt.x - lastPt.x;
    const dy = firstPt.y - lastPt.y;
    if (dx * dx + dy * dy <= DUPLICATE_EPS_SQ) {
      out.pop();
    }
    out[0] = withCorner(out[0]!, segments.at(-1), first);
  }

  return out;
}

/** Adaptively flatten a `StrandCurve` into a polyline (without duplicate closing point when `strand.closed`). */
export function flattenStrandCurve(
  strand: StrandCurve,
  chordTolerance: number = DEFAULT_FABRICATION_CHORD_TOLERANCE,
): RibbonPoint[] {
  return flattenBezierSegments(strand.segments, chordTolerance, strand.closed);
}
