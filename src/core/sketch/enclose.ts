import { dist, isConvexPolygon, lerp, midpoint, sub } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import type { SketchStroke } from "./types.ts";

export interface SketchEnclosure {
  readonly mesh: HalfEdgeMesh;
  /** Per stroke, the vertex ids of the mesh edge its crossing sits on, with the stroke's start on its left. */
  readonly crossings: readonly (readonly [string, string])[];
}

/** A straight piece of a stroke, between two cell centres. */
interface Link {
  readonly a: number;
  readonly b: number;
}

/** Cell centres and the chain of them each stroke runs through. */
interface Layout {
  readonly centers: Vec2[];
  readonly chains: number[][];
  /** Centres below this index are stroke ends; the rest are bends and helpers. */
  readonly junctionCount: number;
}

/** Cell corner, and which neighbour lies across the side that starts there (-1 for the outline). */
interface CellCorner {
  readonly p: Vec2;
  readonly across: number;
}

const MAX_ROUNDS = 16;
/** Rounds that insist on a roomy wall for each link before settling for a narrow one. */
const STRICT_ROUNDS = 6;
const ROOMY_WALL_RATIO = 0.1;
const NARROW_WALL_RATIO = 0.03;
/** Helpers allowed before strokes count as too close; layouts that work need far fewer. */
const MAX_HELPERS_PER_STROKE = 4;
const MIN_HELPER_BUDGET = 40;
/** Walls shorter than this share of the neighbouring links only add a kink, so their ends merge. */
const SLIVER_RATIO = 0.3;

const pointKey = (p: Vec2): string => `${p.x},${p.y}`;

function createLayout(strokes: readonly SketchStroke[]): Layout {
  const centers: Vec2[] = [];
  const junctions = new Map<string, number>();
  const junctionAt = (p: Vec2): number => {
    let index = junctions.get(pointKey(p));
    if (index === undefined) {
      index = centers.push(p) - 1;
      junctions.set(pointKey(p), index);
    }
    return index;
  };
  const ends = strokes.map(({ points }) => [junctionAt(points[0]!), junctionAt(points.at(-1)!)] as const);
  const junctionCount = centers.length;
  const chains = strokes.map(({ points }, i) => [
    ends[i]![0],
    ...points.slice(1, -1).map((p) => centers.push(p) - 1),
    ends[i]![1],
  ]);
  return { centers, chains, junctionCount };
}

function linksOf(chain: readonly number[]): Link[] {
  return chain.slice(1).map((b, i) => ({ a: chain[i]!, b }));
}

/** The pieces of `chain` between the centres that were drawn; helper centres stay inside a piece. */
function drawnRuns(chain: readonly number[], drawnCount: number): number[][] {
  const runs: number[][] = [];
  let run = [chain[0]!];
  for (const center of chain.slice(1)) {
    run.push(center);
    if (center < drawnCount) {
      runs.push(run);
      run = [center];
    }
  }
  return runs;
}

/** The link holding the middle of the chain; the longer one when a bend sits right there. */
function crossingLink(chain: readonly number[], centers: readonly Vec2[]): Link {
  const links = linksOf(chain);
  const lengths = links.map(({ a, b }) => dist(centers[a]!, centers[b]!));
  const total = lengths.reduce((sum, l) => sum + l, 0);
  let best = links[0]!;
  let bestLength = -1;
  let start = 0;
  links.forEach((link, i) => {
    const end = start + lengths[i]!;
    const tol = total * 1e-6;
    if (start - tol <= total / 2 && total / 2 <= end + tol && lengths[i]! > bestLength + tol) {
      best = link;
      bestLength = lengths[i]!;
    }
    start = end;
  });
  return best;
}

/**
 * Empty sites around the graph that cut its outer cells off at about half a link, so bays and large
 * holes stay open. Straight sides and right angles get sites that leave a flat outline.
 */
function spacerSites(centers: readonly Vec2[], links: readonly Link[]): Vec2[] {
  const neighbours: number[][] = centers.map(() => []);
  for (const { a, b } of links) {
    neighbours[a]!.push(b);
    neighbours[b]!.push(a);
  }
  const candidates: { readonly p: Vec2; readonly reach: number }[] = [];
  centers.forEach((c, i) => {
    const around = neighbours[i]!.map((n) => centers[n]!);
    const reach = around.reduce((sum, n) => sum + dist(c, n), 0) / around.length;
    const angles = around.map((n) => Math.atan2(n.y - c.y, n.x - c.x)).sort((x, y) => x - y);
    angles.forEach((from, k) => {
      const gap = (k + 1 < angles.length ? angles[k + 1]! : angles[0]! + 2 * Math.PI) - from;
      const parts = Math.round(gap / (Math.PI / 2) - 1e-6);
      for (let part = 1; part < parts; part++) {
        const angle = from + (gap * part) / parts;
        candidates.push({ p: { x: c.x + reach * Math.cos(angle), y: c.y + reach * Math.sin(angle) }, reach });
      }
    });
  });

  const free = candidates.filter(
    ({ p, reach }) =>
      centers.every((c) => dist(c, p) > 0.75 * reach) &&
      links.every(({ a, b }) => {
        const [from, to] = [centers[a]!, centers[b]!];
        return dist(p, midpoint(from, to)) > 0.6 * dist(from, to);
      }),
  );
  const clusters: { points: Vec2[]; readonly reach: number }[] = [];
  for (const { p, reach } of free) {
    const near = clusters.find((c) => dist(c.points[0]!, p) < 0.45 * Math.min(c.reach, reach));
    if (near) {
      near.points.push(p);
    } else {
      clusters.push({ points: [p], reach });
    }
  }
  return clusters.map(({ points }) => ({
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  }));
}

/** `cell` without the part past the line through `p`, on the side `normal` points to. */
function clipCell(cell: readonly CellCorner[], p: Vec2, normal: Vec2, across: number): CellCorner[] {
  const height = (q: Vec2): number => (q.x - p.x) * normal.x + (q.y - p.y) * normal.y;
  const out: CellCorner[] = [];
  cell.forEach((corner, i) => {
    const next = cell[(i + 1) % cell.length]!;
    const h = height(corner.p);
    const hNext = height(next.p);
    if (h <= 0) {
      out.push(corner);
    }
    if (h <= 0 !== hNext <= 0) {
      out.push({ p: lerp(corner.p, next.p, h / (h - hNext)), across: h <= 0 ? across : corner.across });
    }
  });
  return out;
}

/** Voronoi cell of site `index`, starting from the `outline` polygon. */
function voronoiCell(index: number, sites: readonly Vec2[], outline: readonly Vec2[]): CellCorner[] {
  const site = sites[index]!;
  const others = sites
    .map((p, i) => ({ p, i, d: dist(p, site) }))
    .filter(({ i }) => i !== index)
    .sort((a, b) => a.d - b.d);
  let cell: CellCorner[] = outline.map((p) => ({ p, across: -1 }));
  for (const { p, i, d } of others) {
    if (d > 2 * Math.max(...cell.map((corner) => dist(corner.p, site)))) {
      break;
    }
    cell = clipCell(cell, midpoint(p, site), sub(p, site), i);
  }
  return cell;
}

/** Counter-clockwise box around `sites`, far enough out to only matter where nothing else bounds a cell. */
function farOutline(sites: readonly Vec2[], margin: number): Vec2[] {
  const xs = sites.map((p) => p.x);
  const ys = sites.map((p) => p.y);
  const [x0, x1] = [Math.min(...xs) - margin, Math.max(...xs) + margin];
  const [y0, y1] = [Math.min(...ys) - margin, Math.max(...ys) + margin];
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

function layoutLinks({ chains }: Layout): Link[] {
  return chains.flatMap(linksOf);
}

/**
 * Where to split a blocked link, as a fraction of it. Two strokes meeting at a sharp angle block each
 * other until their helpers sit at equal distances from the junction, so split level with the blocker.
 */
function splitFraction({ a, b }: Link, { centers, junctionCount }: Layout): number {
  const [from, to] = [centers[a]!, centers[b]!];
  const length = dist(from, to);
  const middle = midpoint(from, to);
  let blocker: Vec2 | null = null;
  let nearest = length / 2;
  centers.forEach((c, i) => {
    const d = dist(c, middle);
    if (i !== a && i !== b && d < nearest) {
      blocker = c;
      nearest = d;
    }
  });
  if (blocker === null || (a >= junctionCount && b >= junctionCount)) {
    return 0.5;
  }
  const fromA = dist(blocker, from) / length;
  const fromB = dist(blocker, to) / length;
  const level = b >= junctionCount || (a < junctionCount && fromA <= fromB) ? fromA : 1 - fromB;
  return level >= 0.25 && level <= 0.75 ? level : 0.5;
}

function layoutCells({ centers }: Layout, links: readonly Link[]): CellCorner[][] {
  const sites = [...centers, ...spacerSites(centers, links)];
  const longest = Math.max(...links.map(({ a, b }) => dist(centers[a]!, centers[b]!)));
  const outline = farOutline(sites, longest);
  return centers.map((_, i) => voronoiCell(i, sites, outline));
}

function sharedWallLength(cell: readonly CellCorner[], neighbour: number): number {
  const i = cell.findIndex((corner) => corner.across === neighbour);
  return i < 0 ? 0 : dist(cell[i]!.p, cell[(i + 1) % cell.length]!.p);
}

/** Cells in which the two ends of every link share a wall, splitting links until that holds. */
function resolveCells(layout: Layout): CellCorner[][] {
  const { centers, chains } = layout;
  const maxCenters = centers.length + Math.max(MIN_HELPER_BUDGET, MAX_HELPERS_PER_STROKE * chains.length);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const links = layoutLinks(layout);
    const cells = layoutCells(layout, links);
    const minRatio = round < STRICT_ROUNDS ? ROOMY_WALL_RATIO : NARROW_WALL_RATIO;
    const blocked = new Set(
      links
        .filter(({ a, b }) => sharedWallLength(cells[a]!, b) < minRatio * dist(centers[a]!, centers[b]!))
        .map(({ a, b }) => `${a},${b}`),
    );
    if (blocked.size === 0) {
      return cells;
    }
    chains.forEach((chain, i) => {
      chains[i] = linksOf(chain).reduce<number[]>(
        (out, link) => {
          if (blocked.has(`${link.a},${link.b}`)) {
            out.push(centers.push(lerp(centers[link.a]!, centers[link.b]!, splitFraction(link, layout))) - 1);
          }
          out.push(link.b);
          return out;
        },
        [chain[0]!],
      );
    });
    if (centers.length > maxCenters) {
      break;
    }
  }
  throw new Error("Strokes are too close together to weave; leave more room between them");
}

interface Cells {
  readonly corners: Vec2[];
  readonly loops: number[][];
}

/** Share the corners of neighbouring cells, which agree only up to rounding. */
function indexCells(cells: readonly (readonly CellCorner[])[], tolerance: number): Cells {
  const corners: Vec2[] = [];
  const buckets = new Map<string, number[]>();
  const cornerAt = (p: Vec2): number => {
    const bx = Math.floor(p.x / tolerance);
    const by = Math.floor(p.y / tolerance);
    for (let x = bx - 1; x <= bx + 1; x++) {
      for (let y = by - 1; y <= by + 1; y++) {
        const found = buckets.get(`${x},${y}`)?.find((i) => dist(corners[i]!, p) <= tolerance);
        if (found !== undefined) {
          return found;
        }
      }
    }
    const index = corners.push(p) - 1;
    const key = `${bx},${by}`;
    buckets.set(key, [...(buckets.get(key) ?? []), index]);
    return index;
  };
  return { corners, loops: cells.map((cell) => withoutRepeats(cell.map(({ p }) => cornerAt(p)))) };
}

function withoutRepeats(loop: readonly number[]): number[] {
  return loop.filter((v, i) => v !== loop[(i + 1) % loop.length]);
}

const sideKey = (u: number, v: number): string => (u < v ? `${u},${v}` : `${v},${u}`);

function cellsBySide(loops: readonly (readonly number[])[]): Map<string, number[]> {
  const sides = new Map<string, number[]>();
  loops.forEach((loop, cell) => {
    loop.forEach((v, i) => {
      const key = sideKey(v, loop[(i + 1) % loop.length]!);
      sides.set(key, [...(sides.get(key) ?? []), cell]);
    });
  });
  return sides;
}

/** Merge the ends of sliver walls that carry no link, wherever the cells around them stay convex. */
function collapseSlivers({ corners, loops }: Cells, linked: ReadonlySet<string>, cellSizes: readonly number[]): void {
  const sides = cellsBySide(loops);
  const outer = new Set([...sides].filter(([, cells]) => cells.length === 1).flatMap(([key]) => key.split(",")));
  const slivers = [...sides]
    .map(([key, cells]) => {
      const [u, v] = key.split(",").map(Number) as [number, number];
      return { u, v, cells, length: dist(corners[u]!, corners[v]!) };
    })
    .filter(
      ({ cells, length }) =>
        !linked.has(sideKey(cells[0]!, cells[1] ?? -1)) && length < SLIVER_RATIO * Math.min(...cells.map((c) => cellSizes[c]!)),
    )
    .sort((a, b) => a.length - b.length);

  const merged = new Map<number, number>();
  const current = (v: number): number => {
    const next = merged.get(v);
    return next === undefined ? v : current(next);
  };
  for (const sliver of slivers) {
    const u = current(sliver.u);
    const v = current(sliver.v);
    // Joining two outline corners across the inside would pinch the mesh at a point.
    if (u === v || (sliver.cells.length === 2 && outer.has(String(u)) && outer.has(String(v)))) {
      continue;
    }
    const target = midpoint(corners[u]!, corners[v]!);
    const touched = loops
      .map((loop, cell) => ({ loop, cell }))
      .filter(({ loop }) => loop.includes(u) || loop.includes(v))
      .map(({ loop, cell }) => ({ cell, next: withoutRepeats(loop.map((w) => (w === v ? u : w))) }));
    const place = (w: number): Vec2 => (w === u ? target : corners[w]!);
    if (!touched.every(({ next }) => new Set(next).size === next.length && isConvexPolygon(next.map(place)))) {
      continue;
    }
    corners[u] = target;
    merged.set(v, u);
    if (outer.has(String(v))) {
      outer.add(String(u));
    }
    for (const { cell, next } of touched) {
      loops[cell] = next;
    }
  }
}

/**
 * Embed a planar graph in a convex mesh: each junction gets a Voronoi cell, and the wall between a
 * stroke's two ends carries its crossing. Throws when strokes are too close together to fit one.
 */
export function encloseSketch(strokes: readonly SketchStroke[]): SketchEnclosure {
  const mesh = new HalfEdgeMesh();
  if (strokes.length === 0) {
    return { mesh, crossings: [] };
  }
  const layout = createLayout(strokes);
  const drawnCount = layout.centers.length;
  const rawCells = resolveCells(layout);
  const { centers, chains } = layout;
  const links = layoutLinks(layout);

  const lengths: number[][] = centers.map(() => []);
  for (const { a, b } of links) {
    const length = dist(centers[a]!, centers[b]!);
    lengths[a]!.push(length);
    lengths[b]!.push(length);
  }
  const cellSizes = lengths.map((l) => l.reduce((sum, x) => sum + x, 0) / l.length);
  const cells = indexCells(rawCells, 1e-5 * Math.min(...cellSizes));
  collapseSlivers(cells, new Set(links.map(({ a, b }) => sideKey(a, b))), cellSizes);

  const vertexIds = new Map<number, string>();
  const vertexAt = (corner: number): string => {
    let id = vertexIds.get(corner);
    if (id === undefined) {
      id = mesh.addVertex(cells.corners[corner]!).id;
      vertexIds.set(corner, id);
    }
    return id;
  };
  const faceIds = cells.loops.map((loop) => mesh.addFace(loop.map(vertexAt)).id);

  for (const edge of mesh.getEdges()) {
    mesh.setEdgeState(edge.id, "wall");
  }
  const wallBetween = new Map<string, readonly [number, number]>();
  for (const [key, sideCells] of cellsBySide(cells.loops)) {
    if (sideCells.length === 2) {
      wallBetween.set(sideKey(sideCells[0]!, sideCells[1]!), key.split(",").map(Number) as [number, number]);
    }
  }
  const edgeOf = ({ a, b }: Link): readonly [string, string] => {
    const [u, v] = wallBetween.get(sideKey(a, b))!;
    return [vertexAt(u), vertexAt(v)];
  };
  const crossings = strokes.map(({ state = "cross", chirality, widthScales }, i) => {
    const chain = chains[i]!;
    const runs = drawnRuns(chain, drawnCount);
    for (const link of linksOf(chain)) {
      mesh.setEdgeState(mesh.findEdgeBetween(...edgeOf(link))!.id, "straight");
    }
    for (const run of runs) {
      mesh.setEdgeState(mesh.findEdgeBetween(...edgeOf(crossingLink(run, centers)))!.id, "cross");
    }
    const middle = crossingLink(chain, centers);
    const link = crossingLink(runs.find((run) => linksOf(run).some(({ b }) => b === middle.b))!, centers);
    const [u, v] = edgeOf(link);
    const edgeId = mesh.findEdgeBetween(u, v)!.id;
    const { origin, face } = mesh.requireHalfEdge(mesh.getEdge(edgeId)!.halfEdge);
    const pair = (origin === u) === (face === faceIds[link.a]) ? ([u, v] as const) : ([v, u] as const);
    mesh.setEdgeWidthScales(edgeId, widthScales, pair[0]);
    mesh.setEdgeState(edgeId, state);
    if (state === "cross" && chirality === "right") {
      mesh.setEdgeChirality(edgeId, "right");
    }
    return pair;
  });
  return { mesh, crossings };
}
