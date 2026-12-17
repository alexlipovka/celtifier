import Delaunator from "delaunator";
import type { Vec2 } from "../../math/index.ts";
import { dist, signedArea } from "../../math/index.ts";
import { mergeTriangles, orientCells, pairIntoQuads, splitHollowCells, trimOutline } from "./cells.ts";
import type { MergedFrom } from "./cells.ts";
import { Buckets, evenOutDirections, fitSizes, packLinks, settleLattice } from "./lattice.ts";
import type { Samples } from "./lattice.ts";
import { Ring, createInsideTest, insetLoops, spreadAlong } from "./outline.ts";
import { dropOverhangs, pullSidesInside, relaxCells } from "./relax.ts";
import type { Pull, RimPlace } from "./relax.ts";
import { moveRowEnds } from "./rowEnds.ts";
import type { RowMesh } from "./rowEnds.ts";

/** Everything that decides the cells of one zone, as plain data that can go to a worker. Lengths are in cells. */
export interface ZoneJob {
  /** The zone's outline, holes included. */
  readonly loops: readonly (readonly Vec2[])[];
  readonly size: number;
  /** Narrow zones get smaller cells than they ask for, down to this. */
  readonly smallest: number;
  /** Space between the cells of neighbouring zones. */
  readonly gap: number;
  /** Over how many cells sizes may drift from `grades` to suit the way the weave turns; 0 for none. */
  readonly drift: number;
  /** Through about how many cells a row may be drawn or erased to be rid of one of its ends; 0 leaves ends alone. */
  readonly tidy: number;
  /** Wished cell size over the zone's, by cell of the picture's grid from `left`, `top`. */
  readonly grades: { readonly left: number; readonly top: number; readonly cols: number; readonly values: readonly number[] };
}

/** Cells as loops of indices into `points`, which are in cells of the picture's grid. */
export interface ZoneCells {
  readonly points: readonly Vec2[];
  readonly cells: readonly (readonly number[])[];
}

/** While cells still merge: rounds them out. */
const SMOOTH: Pull = { shape: 1, area: 0 };
/** Last: gives every cell the same room, which looks calmer than regular corners and sides do. */
const EVEN: Pull = { shape: 0.5, area: 3 };
const EVEN_ROUNDS = 12;
const TIDY_PASSES = 8;
const MERGE_PASSES = 4;
/** How far outside its zone a cell may reach, in cells. */
const MOST_OVERHANG = 0.3;

/** Fill a zone with cells in rows that follow its outline. Returns none when it is too narrow for a strand. */
export function weaveZone(job: ZoneJob): ZoneCells {
  const outline = shrinkOutline(job);
  if (outline.length === 0) {
    return { points: [], cells: [] };
  }
  const size = chooseCellSize(outline, job);
  const rings = outline.map((loop) => new Ring(loop));
  const corners = rings.map((ring) => ring.corners(size));
  const isInside = createInsideTest(outline, size);
  const zone: Zone = { outline, rings, corners, size, isInside };

  const samples = sampleZone(zone);
  evenOutDirections(samples, 250);
  const wish = readGrades(job);
  const grades = fitSizes(samples, Float64Array.from(samples.x, (x, i) => wish({ x, y: samples.y[i]! })), job.drift * size);
  grades.forEach((grade, i) => {
    samples.size[i] = size * grade;
  });
  settleLattice(samples);
  return buildCells(zone, gatherPoints(samples, size), gradeBetween(samples, grades, zone, wish), job.tidy);
}

interface Zone {
  readonly outline: readonly Vec2[][];
  readonly rings: readonly Ring[];
  /** By ring: positions that cells should keep as corners. */
  readonly corners: readonly number[][];
  readonly size: number;
  isInside(p: Vec2): boolean;
}

function boundsOf(loops: readonly (readonly Vec2[])[]) {
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of loops.flat()) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, maxX, minY, maxY };
}

/** Evenly spaced points: plenty for the shape, and far quicker to inset. */
function respace(loops: readonly (readonly Vec2[])[], step = 0.2): Vec2[][] {
  return loops.map((loop) => {
    const ring = new Ring(loop);
    const n = Math.max(8, Math.round(ring.length / step));
    return Array.from({ length: n }, (_, i) => ring.at((i * ring.length) / n));
  });
}

/** Make room for half the gap. Then round off tips and drop parts too thin for a strand to turn in. */
function shrinkOutline({ loops, gap, smallest }: ZoneJob): Vec2[][] {
  const round = 0.42 * smallest;
  const opened = respace(insetLoops(insetLoops(respace(loops), gap / 2), round));
  return opened.length > 0 ? respace(insetLoops(opened, -round)) : [];
}

/** Cells too big for their zone would lose its shape; in a narrow one a whole number of them should fit across. */
function chooseCellSize(outline: readonly Vec2[][], { size: wanted, smallest }: ZoneJob): number {
  const { minX, maxX, minY, maxY } = boundsOf(outline);
  const rough = respace(outline, 0.5);
  let reach = 0;
  let beyond = Math.min(maxX - minX, maxY - minY) / 2;
  while (beyond - reach > 0.03) {
    const middle = (reach + beyond) / 2;
    if (insetLoops(rough, middle).length > 0) {
      reach = middle;
    } else {
      beyond = middle;
    }
  }
  const size = Math.min(wanted, Math.max(smallest, 0.7 * reach));
  const across = Math.max(1, Math.round((2 * reach) / size));
  return across <= 4 ? Math.min(1.25 * size, (2 * reach) / across) : size;
}

/** Samples along the outline, then in even rows inside, with directions blended from the outline's. */
function sampleZone({ outline, rings, corners, size, isInside }: Zone): Samples {
  const spacing = size / 3;
  const at: Vec2[] = [];
  /** Direction of the outline, or null at corners, which have none. */
  const edgeAngles: (number | null)[] = [];
  rings.forEach((ring, k) => {
    const n = Math.max(6, Math.round(ring.length / spacing));
    for (let i = 0; i < n; i++) {
      const t = (i * ring.length) / n;
      const a = ring.at(t - 0.35 * size);
      const b = ring.at(t + 0.35 * size);
      at.push(ring.at(t));
      const isCorner = corners[k]!.some((corner) => ring.between(corner, t) < 0.5 * spacing);
      edgeAngles.push(isCorner ? null : Math.atan2(b.y - a.y, b.x - a.x));
    }
  });
  const edgeCount = at.length;

  const taken = new Buckets(spacing);
  at.forEach((p, i) => taken.add(p, i));
  const { minX, minY, maxY } = boundsOf(outline);
  for (let row = 0, y = minY; y <= maxY; row++, y += spacing * 0.866) {
    const crossings = outline
      .flatMap((loop) =>
        loop.flatMap((a, i) => {
          const b = loop[(i + 1) % loop.length]!;
          return a.y > y !== b.y > y ? [a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)] : [];
        }),
      )
      .sort((a, b) => a - b);
    // The row is inside between its first and second crossing of the outline, its third and fourth, and so on.
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const first = minX + (row % 2) * spacing * 0.5 + spacing * Math.ceil((crossings[k]! - minX) / spacing);
      for (let x = first; x < crossings[k + 1]!; x += spacing) {
        const p = { x, y };
        if (taken.near(p).every((i) => i >= edgeCount || dist(at[i]!, p) > 0.6 * spacing)) {
          taken.add(p, at.length);
          at.push(p);
        }
      }
    }
  }

  const n = at.length;
  const reach = 1.7 * spacing;
  const near = new Buckets(reach);
  at.forEach((p, i) => near.add(p, i));
  const neighbours = at.map((p, i) => {
    const out = new Map<number, number>();
    for (const j of near.near(p)) {
      const q = at[j]!;
      if (i === j || dist(p, q) > reach) {
        continue;
      }
      // Across a notch in the outline, points are near without belonging together.
      if (i < edgeCount === j < edgeCount || isInside({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })) {
        out.set(j, 1);
      }
    }
    return out;
  });

  const c = new Float64Array(n);
  const s = new Float64Array(n);
  const edge = new Uint8Array(n);
  const guides = edgeAngles.flatMap((angle, i) =>
    i % 3 === 0 && angle !== null ? [{ ...at[i]!, c: Math.cos(4 * angle), s: Math.sin(4 * angle) }] : [],
  );
  const blend = (p: Vec2): number => {
    let sumC = 0;
    let sumS = 0;
    for (const guide of guides) {
      const d = (p.x - guide.x) ** 2 + (p.y - guide.y) ** 2 + 0.01;
      const weight = 1 / (d * Math.sqrt(d));
      sumC += weight * guide.c;
      sumS += weight * guide.s;
    }
    return Math.atan2(sumS, sumC);
  };
  // Blending once per patch is enough to start from.
  const blended = new Map<string, number>();
  at.forEach((p, i) => {
    const angle = edgeAngles[i] ?? null;
    if (angle !== null) {
      c[i] = Math.cos(4 * angle);
      s[i] = Math.sin(4 * angle);
      edge[i] = Math.abs(Math.cos(Math.atan2(s[i]!, c[i]!) / 4 - angle)) > 0.7 ? 1 : 2;
      return;
    }
    const patch = `${Math.floor(p.x / size)},${Math.floor(p.y / size)}`;
    const turn = blended.get(patch) ?? blend(p);
    blended.set(patch, turn);
    c[i] = Math.cos(turn);
    s[i] = Math.sin(turn);
  });
  const x = Float64Array.from(at, (p) => p.x);
  const y = Float64Array.from(at, (p) => p.y);
  return { x, y, c, s, size: new Float64Array(n).fill(size), edge, links: packLinks(neighbours), px: x.slice(), py: y.slice() };
}

function readGrades({ grades: { left, top, cols, values } }: ZoneJob): (p: Vec2) => number {
  const rows = values.length / cols;
  return (p) => {
    const row = Math.min(rows - 1, Math.max(0, Math.floor(p.y) - top));
    const col = Math.min(cols - 1, Math.max(0, Math.floor(p.x) - left));
    return values[row * cols + col]!;
  };
}

/**
 * Cell size over the zone's at any point, from the samples around it. Each crossing of a fine grid is worked out once,
 * when first needed, and blended in between.
 */
function gradeBetween(samples: Samples, grades: Float64Array, { outline, size }: Zone, wish: (p: Vec2) => number): (p: Vec2) => number {
  const step = size / 3;
  const near = new Buckets(1.7 * step);
  samples.x.forEach((x, i) => near.add({ x, y: samples.y[i]! }, i));
  const read = (p: Vec2): number => {
    let sum = 0;
    let weights = 0;
    for (const i of near.near(p)) {
      const weight = 1 / ((samples.x[i]! - p.x) ** 2 + (samples.y[i]! - p.y) ** 2 + 0.01 * step * step);
      sum += weight * grades[i]!;
      weights += weight;
    }
    return weights === 0 ? wish(p) : sum / weights;
  };

  const { minX, maxX, minY, maxY } = boundsOf(outline);
  const left = minX - size;
  const top = minY - size;
  const cols = Math.ceil((maxX + size - left) / step) + 2;
  const rows = Math.ceil((maxY + size - top) / step) + 2;
  const known = new Float64Array(cols * rows).fill(NaN);
  const at = (col: number, row: number): number => {
    const k = row * cols + col;
    if (Number.isNaN(known[k]!)) {
      known[k] = read({ x: left + col * step, y: top + row * step });
    }
    return known[k]!;
  };
  return (p) => {
    const x = Math.min(cols - 1.001, Math.max(0, (p.x - left) / step));
    const y = Math.min(rows - 1.001, Math.max(0, (p.y - top) / step));
    const col = Math.floor(x);
    const row = Math.floor(y);
    const u = x - col;
    const v = y - row;
    return (at(col, row) * (1 - u) + at(col + 1, row) * u) * (1 - v) + (at(col, row + 1) * (1 - u) + at(col + 1, row + 1) * u) * v;
  };
}

/** Samples that agree on a lattice point gather there; the fullest spots become points of the mesh. */
function gatherPoints({ px, py, size: sizes }: Samples, size: number): Vec2[] {
  const spots = Array.from(px, (x, i) => ({ x, y: py[i]! }));
  const near = new Buckets(0.8 * size);
  spots.forEach((p, i) => near.add(p, i));
  const crowd = spots.map((p, i) => near.near(p).filter((j) => dist(spots[j]!, p) < 0.2 * sizes[i]!).length);
  const used = new Uint8Array(spots.length);
  const out: Vec2[] = [];
  // No cell is bigger than this, so points further apart never have to be compared.
  const placed = new Buckets(2.5 * size);
  for (const i of spots.map((_, k) => k).sort((a, b) => crowd[b]! - crowd[a]!)) {
    if (used[i]) {
      continue;
    }
    const group = near.near(spots[i]!).filter((j) => !used[j] && dist(spots[j]!, spots[i]!) < 0.5 * sizes[i]!);
    for (const j of group) {
      used[j] = 1;
    }
    const mean = {
      x: group.reduce((sum, j) => sum + spots[j]!.x, 0) / group.length,
      y: group.reduce((sum, j) => sum + spots[j]!.y, 0) / group.length,
    };
    if (group.length >= 3 && placed.near(mean).every((k) => dist(out[k]!, mean) > 0.62 * sizes[i]!)) {
      placed.add(mean, out.length);
      out.push(mean);
    }
  }
  return out;
}

interface ZonePoints {
  /** Those on the outline come first. */
  readonly points: Vec2[];
  readonly rimCount: number;
  readonly ringOf: (number | undefined)[];
  readonly pinned: boolean[];
}

/** Spread points along the outline, in step with the `lattice` points that meet it, and keep those well inside. */
function placePoints({ rings, corners, size, isInside }: Zone, lattice: readonly Vec2[], grade: (p: Vec2) => number): ZonePoints {
  const inner: Vec2[] = [];
  const marks = corners.map((own) => [...own]);
  for (const p of lattice) {
    const hits = rings.map((ring, k) => ({ k, ...ring.project(p) })).sort((a, b) => a.d - b.d);
    const { k, t, d } = hits[0]!;
    if (d < 0.45 * size * grade(p)) {
      if (corners[k]!.every((corner) => rings[k]!.between(corner, t) > 0.55 * size)) {
        marks[k]!.push(t);
      }
    } else if (isInside(p)) {
      inner.push(p);
    }
  }

  const points: Vec2[] = [];
  const ringOf: (number | undefined)[] = [];
  const pinned: boolean[] = [];
  rings.forEach((ring, k) => {
    const local = measureInCells(ring, size, grade);
    for (const u of spreadAlong(local.length, marks[k]!.map(local.from), size)) {
      const t = local.to(u);
      points.push(ring.at(t));
      ringOf.push(k);
      pinned.push(corners[k]!.some((corner) => ring.between(corner, t) < 0.05 * size));
    }
  });
  const rimCount = points.length;
  const rim = new Buckets(2.5 * size);
  points.forEach((p, i) => rim.add(p, i));
  for (const p of inner) {
    if (rim.near(p).every((i) => dist(points[i]!, p) > 0.5 * size * grade(p))) {
      points.push(p);
      ringOf.push(undefined);
    }
  }
  return { points, rimCount, ringOf, pinned };
}

/** Distances along a ring with big cells counted as short, so that big cells inside meet big sides on the outline. */
function measureInCells(ring: Ring, size: number, grade: (p: Vec2) => number) {
  const steps = Math.ceil(ring.length / (0.2 * size));
  const sums = [0];
  for (let i = 0; i < steps; i++) {
    sums.push(sums[i]! + ring.length / steps / grade(ring.at(((i + 0.5) * ring.length) / steps)));
  }
  const length = sums[steps]!;
  return {
    length,
    from(t: number): number {
      const x = ((((t % ring.length) + ring.length) % ring.length) / ring.length) * steps;
      const i = Math.min(steps - 1, Math.floor(x));
      return sums[i]! + (x - i) * (sums[i + 1]! - sums[i]!);
    },
    to(u: number): number {
      const v = ((u % length) + length) % length;
      let i = 0;
      while (i < steps - 1 && sums[i + 1]! <= v) {
        i++;
      }
      return ((i + (v - sums[i]!) / (sums[i + 1]! - sums[i]!)) * ring.length) / steps;
    },
  };
}

/** Delaunay triangles over `points` that lie in the zone and are not slivers. */
function triangulate(points: readonly Vec2[], { rings, size, isInside }: Zone): number[][] {
  const isCovered = (corners: readonly Vec2[]): boolean => {
    const center = {
      x: (corners[0]!.x + corners[1]!.x + corners[2]!.x) / 3,
      y: (corners[0]!.y + corners[1]!.y + corners[2]!.y) / 3,
    };
    return (
      isInside(center) &&
      corners.every((a, i) => {
        const b = corners[(i + 1) % 3]!;
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return isInside(middle) || rings.some((ring) => ring.project(middle).d < MOST_OVERHANG * size);
      })
    );
  };
  const { triangles } = Delaunator.from([...points], (p) => p.x, (p) => p.y);
  const out: number[][] = [];
  for (let i = 0; i < triangles.length; i += 3) {
    const triangle = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!];
    const corners = triangle.map((v) => points[v]!);
    const longest = Math.max(...corners.map((p, k) => dist(p, corners[(k + 1) % 3]!)));
    if (Math.abs(signedArea(corners)) > 0.05 * longest ** 2 && isCovered(corners)) {
      out.push(triangle);
    }
  }
  return out;
}

function buildCells(zone: Zone, lattice: readonly Vec2[], grade: (p: Vec2) => number, tidy: number): ZoneCells {
  const { rings, size, isInside } = zone;
  const { points, rimCount, ringOf, pinned } = placePoints(zone, lattice, grade);
  if (points.length < 3) {
    return { points: [], cells: [] };
  }
  const sizeAt = (p: Vec2): number => size * grade(p);
  const rimOf = (v: number): RimPlace | null =>
    ringOf[v] === undefined ? null : { ring: rings[ringOf[v]]!, pinned: pinned[v] ?? false };
  const smooth = (over: readonly number[][], rounds: number): void =>
    relaxCells(points, over, { rimOf, sizeAt, rounds, pull: SMOOTH });

  const parts: MergedFrom = new Map();
  let cells = pairIntoQuads(points, triangulate(points, zone));
  // Relaxing rounds merged cells out, which opens the way for triangles that had no good partner before.
  for (let pass = 0; pass < MERGE_PASSES; pass++) {
    const merged = mergeTriangles(points, cells, parts, rimCount);
    if (pass > 0 && merged.length === cells.length) {
      break;
    }
    cells = merged;
    smooth(cells, 20);
  }
  cells = splitHollowCells(points, cells, parts);
  smooth(cells, 30);

  if (tidy > 0) {
    const mesh: RowMesh = { points, cells: orientCells(points, cells), ringOf, pinned };
    for (let pass = 0; pass < TIDY_PASSES; pass++) {
      const had = points.length;
      if (moveRowEnds(mesh, { spot: (p) => Math.sqrt(grade(p)), size: sizeAt, perCell: 1 / tidy }) === 0) {
        break;
      }
      for (let v = had; v < points.length; v++) {
        const rim = rimOf(v);
        if (rim) {
          points[v] = rim.ring.at(rim.ring.project(points[v]!).t);
        }
      }
      smooth(mesh.cells, 40);
    }
    cells = mesh.cells;
  }
  // Outline points stay put: moving them makes slivers in narrow necks, which are then trimmed and break the strand.
  const keepRim = (v: number): RimPlace | null => {
    const rim = rimOf(v);
    return rim && { ...rim, pinned: true };
  };
  relaxCells(points, cells, { rimOf: keepRim, sizeAt, rounds: EVEN_ROUNDS, pull: EVEN });
  pullSidesInside(points, cells, (v) => ringOf[v] !== undefined, rings, isInside);
  return { points, cells: trimOutline(points, dropOverhangs(points, cells, rings, isInside, MOST_OVERHANG * size)) };
}
