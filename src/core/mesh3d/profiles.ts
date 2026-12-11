import type { ExtrusionProfile } from "./types.ts";

export interface ProfileVertex2d {
  readonly u: number;
  readonly v: number;
}

/**
 * Build a closed CCW 2D cross-section profile in `(u, v)` coordinates:
 * `u` lies along the horizontal side normal `N`, `v` lies along the up normal `B`.
 * Total width spans `[-halfWidth, +halfWidth]` and height spans `[-halfThickness, +halfThickness]`.
 */
export function buildCrossSectionProfile(
  profile: ExtrusionProfile,
  halfWidth: number,
  halfThickness: number,
  radialSegments: number,
): ProfileVertex2d[] {
  const w = halfWidth;
  const h = halfThickness;

  if (profile === "flat") {
    return [
      { u: w, v: -h },
      { u: w, v: h },
      { u: -w, v: h },
      { u: -w, v: -h },
    ];
  }

  if (profile === "beveled") {
    const bu = Math.min(w * 0.22, h * 0.4);
    const bv = Math.min(h * 0.3, w * 0.4);
    const iw = Math.max(w * 0.1, w - bu);
    const ih = Math.max(h * 0.1, h - bv);
    return [
      { u: iw, v: -h },
      { u: w, v: -ih },
      { u: w, v: ih },
      { u: iw, v: h },
      { u: -iw, v: h },
      { u: -w, v: ih },
      { u: -w, v: -ih },
      { u: -iw, v: -h },
    ];
  }

  if (profile === "dome") {
    const segs = Math.max(4, radialSegments);
    const pts: ProfileVertex2d[] = [];
    for (let i = 0; i <= segs; i++) {
      const theta = (Math.PI * i) / segs;
      const u = w * Math.cos(theta);
      const v = i === 0 || i === segs ? -h : -h + 2 * h * Math.sin(theta);
      pts.push({ u, v });
    }
    return pts;
  }

  // "tube": closed full ellipse/circle
  const segs = Math.max(6, radialSegments);
  const pts: ProfileVertex2d[] = [];
  for (let i = 0; i < segs; i++) {
    const theta = (2 * Math.PI * i) / segs;
    pts.push({
      u: w * Math.cos(theta),
      v: h * Math.sin(theta),
    });
  }
  return pts;
}
