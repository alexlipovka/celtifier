import { lerp } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { buildEarLine } from "../ribbon/index.ts";
import type { EarLine, EarSegment } from "../ribbon/index.ts";
import type { SweepRing } from "./sweep.ts";

/** Where a ring lies along a cat's ear: at `params[index]` of its segment. */
export interface EarSample {
  readonly segment: EarSegment;
  readonly params: readonly number[];
  readonly index: number;
}

export interface ShellSection {
  readonly halfWidth: number;
  readonly uOffset: number;
}

export interface EarShell {
  readonly rings: readonly SweepRing[];
  /** Position of the cross-section point at lateral offset `u`, or null where an ear does not move it. */
  readonly placeAt: (ring: SweepRing, u: number) => Vec2 | null;
}

/** Stretch the part of a shell on the outer side of each ear up to the sharpened outline. */
export function fitShellToEars(
  rings: readonly SweepRing[],
  ribbonHalfWidth: number,
  { halfWidth, uOffset }: ShellSection,
): EarShell {
  const linesOf = new Map<EarSegment, { readonly outer: EarLine; readonly inner: EarLine | null } | null>();
  const spanOn = (side: 1 | -1): { near: number; far: number } => ({
    near: Math.max(0, side * uOffset - halfWidth),
    far: side * uOffset + halfWidth,
  });
  const getLines = ({ segment, params }: EarSample) => {
    let lines = linesOf.get(segment);
    if (lines === undefined) {
      const { near, far } = spanOn(segment.ear.side);
      const lineAt = (lateral: number): EarLine =>
        buildEarLine(segment, params, ribbonHalfWidth, (widthScale) => (ribbonHalfWidth - lateral) * widthScale);
      lines = far > 0 ? { outer: lineAt(far), inner: near > 0 ? lineAt(near) : null } : null;
      linesOf.set(segment, lines);
    }
    return lines;
  };
  // Rings that share a point of the inner line would leave triangles without area.
  const isKept = ({ ear }: SweepRing): boolean => {
    const inner = ear && getLines(ear)?.inner;
    if (!inner || ear.index === inner.tipSample) return true;
    const point = inner.indexOf[ear.index]!;
    return point !== inner.indexOf[inner.tipSample] && inner.indexOf.indexOf(point) === ear.index;
  };
  return {
    rings: rings.filter(isKept),
    placeAt: ({ ear, cx, cy }, u) => {
      const lines = ear && getLines(ear);
      const lateral = ear ? ear.segment.ear.side * u : 0;
      if (!lines || lateral <= 0) return null;
      const { near, far } = spanOn(ear.segment.ear.side);
      const pointOn = ({ points, indexOf }: EarLine): Vec2 => points[indexOf[ear.index]!]!;
      const from = lines.inner ? pointOn(lines.inner) : { x: cx, y: cy };
      return lerp(from, pointOn(lines.outer), (lateral - near) / (far - near));
    },
  };
}
