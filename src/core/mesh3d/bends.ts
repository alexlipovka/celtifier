import { add, cross, dot, lerp, lineLineIntersection, perp, scale, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

/** A sharp corner of a strand's centerline; the tangents are unit vectors along travel. */
export interface Bend {
  readonly point: Vec2;
  readonly tangentIn: Vec2;
  readonly tangentOut: Vec2;
}

/** A ribbon cross-section at a bend, from `center - lateral * halfWidth` on the right to `center + lateral * halfWidth`. */
export interface BendSection {
  readonly center: Vec2;
  readonly lateral: Vec2;
  /** Whether the next bend's section is in the same fan, so that nothing fits between the two. */
  readonly fansToNext: boolean;
}

/** The stretch of centerline that leads up to a corner from the corner before it. */
export interface BendRun {
  readonly length: number;
  /** Lengths at either end that the corner there needs for itself when it is not a bend with a section. */
  readonly reservedAtStart: number;
  readonly reservedAtEnd: number;
}

/** Spacing, relative to the ribbon width, that keeps neighbouring sections from touching. */
const MIN_SECTION_GAP_RATIO = 0.02;

export function miterSection({ point, tangentIn, tangentOut }: Bend): BendSection {
  const normals = add(perp(tangentIn), perp(tangentOut));
  const denom = 1 + dot(tangentIn, tangentOut);
  return { center: point, lateral: { x: normals.x / denom, y: normals.y / denom }, fansToNext: false };
}

/**
 * Sections for bends too close to turn one by one: each keeps its own outer corner, and all meet where the inner edges
 * of the ribbon before and after them cross. Null when the bends turn opposite ways or those edges never cross.
 */
function fanSections(bends: readonly Bend[], halfWidth: number): BendSection[] | null {
  const first = bends[0]!;
  const last = bends[bends.length - 1]!;
  const side = Math.sign(cross(first.tangentIn, first.tangentOut));
  const turnsOneWay = [...bends.map((b) => cross(b.tangentIn, b.tangentOut)), cross(first.tangentIn, last.tangentOut)];
  if (turnsOneWay.some((turn) => turn * side <= 0)) {
    return null;
  }
  const innerBefore = add(first.point, scale(perp(first.tangentIn), side * halfWidth));
  const innerAfter = add(last.point, scale(perp(last.tangentOut), side * halfWidth));
  const apex = lineLineIntersection(innerBefore, add(innerBefore, first.tangentIn), innerAfter, add(innerAfter, last.tangentOut));
  if (!apex) {
    return null;
  }
  const gap = 2 * halfWidth * MIN_SECTION_GAP_RATIO;
  const innerStart = sub(apex, scale(first.tangentIn, gap));
  const innerEnd = add(apex, scale(last.tangentOut, gap));
  return bends.map((bend, i) => {
    const outer = sub(bend.point, scale(miterSection(bend).lateral, side * halfWidth));
    const inner = lerp(innerStart, innerEnd, i / (bends.length - 1));
    const lateral = scale(sub(inner, outer), side / (2 * halfWidth));
    return { center: lerp(outer, inner, 0.5), lateral, fansToNext: i < bends.length - 1 };
  });
}

/**
 * Cross-sections that carry a closed ribbon around its bends without crossing each other. `bends[i]` is null for a
 * corner that is not a bend, `runs[i]` leads up to corner `i`, and the ribbon is `2 * halfWidths[i]` wide there. Bends
 * with no room for a section stay null.
 */
export function planBendSections(
  bends: readonly (Bend | null)[],
  runs: readonly BendRun[],
  halfWidths: readonly number[],
): (BendSection | null)[] {
  const n = bends.length;
  const sections = bends.map((bend) => bend && miterSection(bend));
  // Corner indices that share a fan; a bend on its own is a group of one.
  const groups = bends.map((_, i) => [i]);

  /** Room the section at `i` takes up of the run after it (`travel` 1) or before it (-1), along one edge of the ribbon. */
  const reach = (i: number, travel: 1 | -1, edge: 1 | -1): number => {
    const { center, lateral } = sections[i]!;
    const bend = bends[i]!;
    const corner = add(center, scale(lateral, edge * halfWidths[i]!));
    return travel * dot(sub(corner, bend.point), travel === 1 ? bend.tangentOut : bend.tangentIn);
  };
  const fits = (prev: number, i: number): boolean => {
    const { length, reservedAtStart, reservedAtEnd } = runs[i]!;
    const minGap = 2 * Math.max(halfWidths[prev]!, halfWidths[i]!) * MIN_SECTION_GAP_RATIO;
    return ([1, -1] as const).every((edge) => {
      const start = sections[prev] ? reach(prev, 1, edge) : reservedAtStart;
      const end = sections[i] ? reach(i, -1, edge) : reservedAtEnd;
      return length - start - end >= minGap;
    });
  };

  for (let i = 0, settled = 0; settled < n; i = (i + 1) % n) {
    const prev = (i - 1 + n) % n;
    if ((!sections[prev] && !sections[i]) || groups[prev] === groups[i] || fits(prev, i)) {
      settled++;
      continue;
    }
    settled = 0;
    const group = [...groups[prev]!, ...groups[i]!];
    const isMergeable = sections[prev] !== null && sections[i] !== null;
    const widest = Math.max(...group.map((k) => halfWidths[k]!));
    const fan = isMergeable ? fanSections(group.map((k) => bends[k]!), widest) : null;
    group.forEach((k, at) => {
      if (fan) {
        groups[k] = group;
        sections[k] = fan[at]!;
      } else {
        groups[k] = [k];
        sections[k] = null;
      }
    });
  }
  return sections;
}
