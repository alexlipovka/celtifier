export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** cos/sin of an angle in degrees, exact at multiples of 90 so right-angle turns and mirrors keep coordinates clean. */
export function cosSinDeg(deg: number): [number, number] {
  const d = ((deg % 360) + 360) % 360;
  if (d === 0) return [1, 0];
  if (d === 90) return [0, 1];
  if (d === 180) return [-1, 0];
  if (d === 270) return [0, -1];
  const rad = (d * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}
