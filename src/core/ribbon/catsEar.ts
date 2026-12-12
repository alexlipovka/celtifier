import {
  add,
  cubicBezierTangent,
  dist,
  dot,
  evalCubicBezier,
  lerp,
  normalize,
  perp,
  scale,
  signedArea,
  sub,
  widthScaleAt,
} from "../math/index.ts";
import type { CatsEar, CubicBezier, Vec2 } from "../math/index.ts";
import { cutFolds } from "./cutFolds.ts";

export type EarSegment = CubicBezier & { readonly ear: CatsEar };
/** A distance across the ribbon, by its width scale. */
type AcrossAt = (widthScale: number) => number;

export interface EarLine {
  readonly points: readonly Vec2[];
  /** For each sample, the index of its point: several share one where the line was cut back around the tip. */
  readonly indexOf: readonly number[];
  readonly tipSample: number;
}

const TIP = 0.5;
const MIN_REFINE_DEPTH = 2;
const MAX_REFINE_DEPTH = 8;
/** How far from the tip the two sides of an inset line may meet, in multiples of the inset. */
const MAX_FOLD_REACH = 12;

export function hasEar(segment: CubicBezier): segment is EarSegment {
  return segment.ear !== undefined;
}

function outward(segment: EarSegment, t: number): Vec2 {
  return scale(perp(cubicBezierTangent(segment, t)), segment.ear.side);
}

/**
 * The outline with its middle moved toward the vertex. The squared falloff to the ends leaves both sides nearly
 * straight; a linear one would bulge them into the walls.
 */
function sharpOutline(segment: EarSegment, halfWidth: number): (t: number) => Vec2 {
  const { vertex, reach } = segment.ear;
  const roundAt = (t: number): Vec2 => add(evalCubicBezier(segment, t), scale(outward(segment, t), halfWidth * widthScaleAt(segment, t)));
  const toVertex = sub(vertex, roundAt(TIP));
  const shift = dot(toVertex, outward(segment, TIP)) > 0 ? scale(toVertex, reach) : { x: 0, y: 0 };
  return (t) => add(roundAt(t), scale(shift, (1 - Math.abs(2 * t - 1)) ** 2));
}

/** Parameters at which to sample an ear on a ribbon `2 * halfWidth` wide at scale 1, the tip among them. */
export function sampleEar(segment: EarSegment, halfWidth: number, chordTolerance: number): number[] {
  const outline = sharpOutline(segment, halfWidth);
  const params = [0];
  const refine = (from: number, to: number, depth: number): void => {
    const mid = (from + to) / 2;
    const strays = dist(outline(mid), lerp(outline(from), outline(to), 0.5));
    if (depth < MAX_REFINE_DEPTH && (depth < MIN_REFINE_DEPTH || strays > chordTolerance)) {
      refine(from, mid, depth + 1);
      refine(mid, to, depth + 1);
    } else {
      params.push(to);
    }
  };
  refine(0, TIP, 0);
  refine(TIP, 1, 0);
  return params;
}

/** The outer outline of the ribbon along an ear at `params`, or the line `insetAt` inside it, with a sharp tip too. */
export function buildEarLine(
  segment: EarSegment,
  params: readonly number[],
  halfWidth: number,
  insetAt: AcrossAt = () => 0,
): EarLine {
  const outline = params.map(sharpOutline(segment, halfWidth));
  const tipSample = params.indexOf(TIP);
  const insets = params.map((t) => insetAt(widthScaleAt(segment, t)));
  if (insets.every((inset) => inset === 0)) {
    return { points: outline, indexOf: params.map((_, i) => i), tipSample };
  }
  const normals = outline.slice(1).map((pt, i) => scale(perp(normalize(sub(pt, outline[i]!))), segment.ear.side));
  const points: Vec2[] = [];
  const sampleOf: number[] = [];
  const pushInset = (sample: number, normal: Vec2): void => {
    points.push(sub(outline[sample]!, scale(normal, insets[sample]!)));
    sampleOf.push(sample);
  };
  params.forEach((t, i) => {
    const [before, after] = [normals[i - 1], normals[i]];
    if (!before || !after) {
      pushInset(i, outward(segment, t));
    } else if (i === tipSample) {
      pushInset(i, before);
      pushInset(i, after);
    } else {
      pushInset(i, normalize(add(before, after)));
    }
  });
  const folds = points.map((pt, i) => {
    const next = points[i + 1];
    if (!next) return false;
    const [from, to] = [sampleOf[i]!, sampleOf[i + 1]!];
    return from === to || dot(sub(next, pt), sub(outline[to]!, outline[from]!)) < 0;
  });
  const cut = cutFolds({ points, folds, closed: false }, MAX_FOLD_REACH * Math.max(...insets));
  return { points: cut.points, indexOf: params.map((_, i) => cut.indexOf[sampleOf.indexOf(i)]!), tipSample };
}

/** Where the outline of a ribbon `2 * halfWidth` wide at scale 1 comes to its point. */
export function earTip(segment: EarSegment, halfWidth: number): Vec2 {
  return sharpOutline(segment, halfWidth)(TIP);
}

/**
 * Counter-clockwise area between the curve and the sharpened edge of a paint layer. The edge keeps the layer's distance
 * from the ribbon's own outline, so that borders are equally thick all round the tip. Null where the layer runs out.
 */
export function buildEarPatch(
  segment: EarSegment,
  halfWidth: number,
  layerHalfWidthAt: AcrossAt,
  chordTolerance: number,
): Vec2[] | null {
  if ([0, TIP, 1].some((t) => layerHalfWidthAt(widthScaleAt(segment, t)) <= 0)) {
    return null;
  }
  const params = sampleEar(segment, halfWidth, chordTolerance);
  const { points } = buildEarLine(segment, params, halfWidth, (widthScale) => halfWidth * widthScale - layerHalfWidthAt(widthScale));
  const ring = [...params.map((t) => evalCubicBezier(segment, t)), ...points.toReversed()];
  return signedArea(ring) < 0 ? ring.reverse() : ring;
}
