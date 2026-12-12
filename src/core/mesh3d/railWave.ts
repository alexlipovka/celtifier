/** A stretch of rail held at one height while it crosses another at `center`; `skew` aligns it with that rail. */
export interface Plateau {
  readonly start: number;
  readonly end: number;
  /** Arc length of the crossing, or of the free end that the plateau holds at mid height. */
  readonly center: number;
  readonly z: number;
  readonly skew: number;
}

export function evalWave(
  plateaus: readonly Plateau[],
  loopLen: number,
  arcLen: number,
  closed: boolean,
): { z: number; skew: number } {
  const count = plateaus.length;
  if (count === 0) return { z: 0, skew: 0 };
  const s = closed && arcLen < plateaus[0]!.start ? arcLen + loopLen : arcLen;
  let i = 0;
  for (let hi = count - 1; i < hi; ) {
    const mid = (i + hi + 1) >> 1;
    if (plateaus[mid]!.start <= s) i = mid;
    else hi = mid - 1;
  }
  const from = plateaus[i]!;
  if (s <= from.end) return { z: from.z, skew: from.skew };
  if (!closed && i + 1 >= count) return { z: from.z, skew: from.skew };
  const to = plateaus[(i + 1) % count]!;
  const toStart = i + 1 < count ? to.start : to.start + loopLen;
  if (toStart <= from.end + 1e-12) return { z: to.z, skew: to.skew };
  const ease = 0.5 * (1 - Math.cos((Math.PI * (s - from.end)) / (toStart - from.end)));
  return {
    z: from.z + (to.z - from.z) * ease,
    skew: from.skew + (to.skew - from.skew) * ease,
  };
}
