import type { TriangleMesh } from "./types.ts";

/** Number of points of a plan grid above or below which two shells share space, or one shell overlaps itself. */
export function countOverlaps(shells: readonly TriangleMesh[], spacing: number): number {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bounds } of shells) {
    minX = Math.min(minX, bounds.minX);
    minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX);
    maxY = Math.max(maxY, bounds.maxY);
  }
  if (!(maxX > minX)) return 0;
  const rows = Math.floor((maxY - minY) / spacing) + 1;
  // Faces above each point, linked from `first` through `after`; -1 ends a list.
  const first = new Int32Array((Math.floor((maxX - minX) / spacing) + 1) * rows).fill(-1);
  const after: number[] = [];
  const heights: number[] = [];
  const enters: boolean[] = [];

  for (const { positions: p, indices } of shells) {
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t]! * 3;
      const b = indices[t + 1]! * 3;
      const c = indices[t + 2]! * 3;
      const [ax, ay] = [p[a]! - minX, p[a + 1]! - minY];
      const [bx, by] = [p[b]! - minX, p[b + 1]! - minY];
      const [cx, cy] = [p[c]! - minX, p[c + 1]! - minY];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-7) continue;
      const lastCol = Math.floor(Math.max(ax, bx, cx) / spacing);
      const firstRow = Math.ceil(Math.min(ay, by, cy) / spacing);
      const lastRow = Math.floor(Math.max(ay, by, cy) / spacing);
      for (let col = Math.ceil(Math.min(ax, bx, cx) / spacing); col <= lastCol; col++) {
        for (let row = firstRow; row <= lastRow; row++) {
          const x = col * spacing;
          const y = row * spacing;
          const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
          const v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
          const w = 1 - u - v;
          if (u < 0 || v < 0 || w < 0) continue;
          const point = col * rows + row;
          after.push(first[point]!);
          first[point] = heights.length;
          heights.push(u * p[a + 2]! + v * p[b + 2]! + w * p[c + 2]!);
          enters.push(area < 0);
        }
      }
    }
  }

  let count = 0;
  for (let point = 0; point < first.length; point++) {
    const faces: number[] = [];
    for (let f = first[point]!; f >= 0; f = after[f]!) faces.push(f);
    if (faces.length < 4) continue;
    faces.sort((f, g) => heights[f]! - heights[g]!);
    let depth = 0;
    if (faces.some((f) => (depth += enters[f]! ? 1 : -1) > 1)) count++;
  }
  return count;
}
