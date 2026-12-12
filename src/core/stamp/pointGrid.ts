import { dist } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";

/** Points bucketed into square cells, for radius queries over many points. */
export class PointGrid<T> {
  private readonly cells = new Map<string, { readonly point: Vec2; readonly item: T }[]>();
  private readonly cellSize: number;

  /** `cellSize` works best near the query radius; it need not match it. */
  constructor(items: Iterable<T>, pointOf: (item: T) => Vec2, cellSize: number) {
    this.cellSize = cellSize > 0 ? cellSize : 1;
    for (const item of items) {
      const point = pointOf(item);
      const key = `${this.cell(point.x)},${this.cell(point.y)}`;
      const bucket = this.cells.get(key);
      if (bucket) {
        bucket.push({ point, item });
      } else {
        this.cells.set(key, [{ point, item }]);
      }
    }
  }

  private cell(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  /** Items within `radius` (inclusive) of `p`. */
  near(p: Vec2, radius: number): { readonly item: T; readonly distance: number }[] {
    const hits: { item: T; distance: number }[] = [];
    for (let cx = this.cell(p.x - radius); cx <= this.cell(p.x + radius); cx++) {
      for (let cy = this.cell(p.y - radius); cy <= this.cell(p.y + radius); cy++) {
        for (const { point, item } of this.cells.get(`${cx},${cy}`) ?? []) {
          const distance = dist(point, p);
          if (distance <= radius) {
            hits.push({ item, distance });
          }
        }
      }
    }
    return hits;
  }
}
