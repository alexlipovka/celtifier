import type { Vec2 } from "../../math/index.ts";
import { clamp, isConvexPolygon, signedArea } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import { imageWorldSize } from "../imageField.ts";
import type { ImageRaster, ImageToneOptions, InkField } from "../imageField.ts";
import { assertNonNegativeFinite, assertPositiveFinite, assertPositiveInt } from "../validation.ts";
import { applyFills } from "./fills.ts";
import type { ZoneFill } from "./fills.ts";
import { coverageFor, findZones, zoneAt } from "./findZones.ts";
import type { PictureZones, ZoneOptions } from "./findZones.ts";
import { traceZone } from "./outline.ts";
import { PIXELS_PER_CELL, prepareZonePicture } from "./picture.ts";
import { weaveZone } from "./weaveZone.ts";
import type { ZoneCells, ZoneJob } from "./weaveZone.ts";

/** Ribbon width that the cells are sized for, in cells of the picture's grid. */
export const ZONE_RIBBON_WIDTH = 0.21;

export const MIN_ZONE_DETAIL = 4;
/** Times `PIXELS_PER_CELL`, this must stay below the size that pictures are reduced to. */
export const MAX_ZONE_DETAIL = 72;
export const DEFAULT_ZONE_DETAIL = 32;

const DEFAULT_CELL_SIZE = 50;

export interface ZoneWeaveOptions {
  /** Space between neighbouring zones, in ribbon widths. */
  readonly gap?: number;
  /** 0 gives every zone one cell size, 1 lets cells follow the tone inside it. */
  readonly shading?: number;
  /** How broad the tone changes are that cells follow, in cells. Every change of cell size costs a few irregular cells. */
  readonly smoothness?: number;
  /** Over how many cells sizes may drift from the tone to suit the way the weave turns, which spares irregular cells. */
  readonly drift?: number;
  /** Through about how many cells a row may be drawn or erased to be rid of one of its ends; 0 leaves ends alone. */
  readonly tidy?: number;
}

export const DEFAULT_ZONE_WEAVE_OPTIONS: Required<ZoneWeaveOptions> = {
  gap: 0.7,
  shading: 1,
  smoothness: 4,
  drift: 10,
  tidy: 15,
};

/** Which third of the tones being woven a zone is in. */
export type ZoneTone = "dark" | "middle" | "light";

export const ZONE_TONES: readonly ZoneTone[] = ["dark", "middle", "light"];

export type ZoneFills = Readonly<Record<ZoneTone, ZoneFill>>;

export const DEFAULT_ZONE_FILLS: ZoneFills = { dark: "plain", middle: "plain", light: "plain" };

export interface ZoneMeshOptions extends ImageToneOptions, ZoneOptions, ZoneWeaveOptions {
  /** Grid cells along the image's longer side. */
  readonly detail?: number;
  /** World size the whole image covers. */
  readonly width?: number;
  readonly height?: number;
  /** 0 gives all ribbons one width, 1 makes them thin in light tones and thick in dark ones. */
  readonly widthVariability?: number;
  /** Designs to repeat over the zones of each tone. */
  readonly fills?: ZoneFills;
}

/** Cell size, in ribbon widths, whose plain weave covers `share` of the paper. */
function cellForCoverage(share: number): number {
  return 4 / (2.83 - Math.sqrt(2.83 ** 2 - 8 * Math.min(0.95, share)));
}

export const SMALLEST_CELL = ZONE_RIBBON_WIDTH * cellForCoverage(0.76);
export const BIGGEST_CELL = 1.9;

export function assertZoneDetail(detail: number): number {
  if (assertPositiveInt(detail, "detail", MIN_ZONE_DETAIL) > MAX_ZONE_DETAIL) {
    throw new Error(`detail must be at most ${MAX_ZONE_DETAIL}, received ${detail}`);
  }
  return detail;
}

function assertShare(value: number, name: string): number {
  if (assertNonNegativeFinite(value, name) > 1) {
    throw new Error(`${name} must be at most 1, received ${value}`);
  }
  return value;
}

function blur({ cols, rows, ink }: InkField, sigma: number): Float64Array {
  const reach = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const pass = (from: Float64Array, dx: number, dy: number): Float64Array =>
    from.map((_, i) => {
      const x = i % cols;
      const y = Math.floor(i / cols);
      let sum = 0;
      let weights = 0;
      for (let d = -reach; d <= reach; d++) {
        const u = x + d * dx;
        const v = y + d * dy;
        if (u >= 0 && v >= 0 && u < cols && v < rows) {
          sum += from[v * cols + u]! * kernel[d + reach]!;
          weights += kernel[d + reach]!;
        }
      }
      return sum / weights;
    });
  return pass(pass(ink, 1, 0), 0, 1);
}

/** Read blurred tone at a point in cells; points outside take the nearest edge. */
function createToneReader(tone: InkField, sigma: number): (p: Vec2) => number {
  const values = blur(tone, sigma);
  return ({ x, y }) =>
    values[clamp(Math.floor(y), 0, tone.rows - 1) * tone.cols + clamp(Math.floor(x), 0, tone.cols - 1)]!;
}

/** One job for `weaveZone` per woven zone. */
export function planZones(zones: PictureZones, options: ZoneWeaveOptions = {}): ZoneJob[] {
  const { gap, shading, smoothness, drift, tidy } = { ...DEFAULT_ZONE_WEAVE_OPTIONS, ...options };
  assertNonNegativeFinite(gap, "gap");
  assertShare(shading, "shading");
  assertPositiveFinite(smoothness, "smoothness");
  assertNonNegativeFinite(drift, "drift");
  assertNonNegativeFinite(tidy, "tidy");
  const toneAt = createToneReader(zones.tone, smoothness);

  return zones.coverage.flatMap((coverage, zone): ZoneJob[] => {
    if (!zones.woven[zone]) {
      return [];
    }
    const cell = cellForCoverage(coverage);
    const loops = traceZone(zones, zone);
    const cols = loops.flat().map((p) => Math.floor(p.x));
    const rows = loops.flat().map((p) => Math.floor(p.y));
    const [left, right] = rangeOf(cols);
    const [top, bottom] = rangeOf(rows);
    const width = right - left + 1;
    const values = Array.from({ length: width * (bottom - top + 1) }, (_, i) => {
      const wanted = coverageFor(toneAt({ x: left + (i % width) + 0.5, y: top + Math.floor(i / width) + 0.5 }), zones);
      return clamp((cellForCoverage(wanted) / cell) ** shading, 0.8, 1.5);
    });
    return [
      {
        loops,
        size: Math.min(BIGGEST_CELL, ZONE_RIBBON_WIDTH * cell),
        smallest: SMALLEST_CELL,
        gap: gap * ZONE_RIBBON_WIDTH,
        drift,
        tidy,
        grades: { left, top, cols: width, values },
      },
    ];
  });
}

function rangeOf(values: readonly number[]): [number, number] {
  return values.reduce<[number, number]>(([low, high], v) => [Math.min(low, v), Math.max(high, v)], [Infinity, -Infinity]);
}

/** Keeps zones near the size that the other image styles allow, where editing stays responsive. */
export const MAX_ZONE_CELLS = 4000;

/** About how many cells `jobs` will give, usually within a tenth. */
export function estimateZoneCells(jobs: readonly ZoneJob[]): number {
  return Math.round(
    jobs.reduce((sum, { loops, size, grades: { values } }) => {
      const area = Math.abs(loops.reduce((total, loop) => total + signedArea(loop), 0));
      const perArea = values.reduce((total, grade) => total + grade ** -2, 0) / values.length / size ** 2;
      return sum + area * perArea;
    }, 0),
  );
}

/** Throws when `jobs`, planned at `detail`, would give a mesh too big to edit. */
export function assertZoneCells(jobs: readonly ZoneJob[], detail: number): void {
  const cells = estimateZoneCells(jobs);
  if (cells > MAX_ZONE_CELLS) {
    const fitting = Math.max(MIN_ZONE_DETAIL, Math.floor(detail * Math.sqrt(MAX_ZONE_CELLS / cells)));
    throw new Error(`About ${cells} cells are too many to edit (${MAX_ZONE_CELLS} at most); lower Detail to ${fitting}`);
  }
}

export interface WorldSize {
  readonly width: number;
  readonly height: number;
}

/** Add woven cells to `mesh` with their points moved by `place`, and return the ids of the new faces. */
export function addZoneCells(mesh: HalfEdgeMesh, woven: readonly ZoneCells[], place: (p: Vec2) => Vec2): string[] {
  const faceIds: string[] = [];
  for (const { points, cells } of woven) {
    const ids = new Map<number, string>();
    for (const cell of cells) {
      const corners = cell.map((v) => points[v]!);
      if (!isConvexPolygon(corners)) {
        continue;
      }
      const loop = cell.map((v, i) => {
        let id = ids.get(v);
        if (id === undefined) {
          id = mesh.addVertex(place(corners[i]!)).id;
          ids.set(v, id);
        }
        return id;
      });
      try {
        faceIds.push(mesh.addFace(loop).id);
      } catch {
        // A cell that overlaps another leaves a small gap, which is better than no knot at all.
      }
    }
  }
  return faceIds;
}

/** Put woven zones into one mesh, with the middle of the picture at the world origin. */
function joinZones(zones: PictureZones, woven: readonly ZoneCells[], world: WorldSize): HalfEdgeMesh {
  const mesh = new HalfEdgeMesh();
  const scaleX = (world.width * PIXELS_PER_CELL) / zones.width;
  const scaleY = (world.height * PIXELS_PER_CELL) / zones.height;
  addZoneCells(mesh, woven, ({ x, y }) => ({ x: x * scaleX - world.width / 2, y: y * scaleY - world.height / 2 }));
  if (mesh.getFaces().length === 0) {
    throw new Error(
      zones.tone.ink.some((ink) => ink > 0)
        ? "Every zone is too narrow to weave; try more detail, fewer steps or less space between zones"
        : "The image is too light to build a knot from; lower Brightness or Background, or try Invert",
    );
  }
  return mesh;
}

/** Ribbon width at full variability, over the base width, in the lightest and darkest tones. */
const THIN = 0.35;
const THICK = 1.35;
/** Widest ribbon over the size of a cell that still leaves room for the ones beside it. */
const WIDEST_SHARE = 0.46;

/** Set ribbon widths by tone on top of cell size, as far as the cells leave room. */
function varyZoneWidths(mesh: HalfEdgeMesh, zones: PictureZones, variability: number, world: WorldSize): void {
  if (assertShare(variability, "widthVariability") === 0) {
    return;
  }
  const { cols, rows } = zones.tone;
  const toneAt = createToneReader(zones.tone, 1.5);
  const areas = new Map(mesh.getFaces().map(({ id }) => [id, Math.abs(signedArea(mesh.getFaceVertices(id)))]));
  const ribbon = ZONE_RIBBON_WIDTH * Math.max(world.width / cols, world.height / rows);
  for (const edge of mesh.getEdges()) {
    const side = mesh.getHalfEdge(edge.halfEdge)!;
    const beside = [side.face, mesh.getHalfEdge(side.twin)!.face].filter((face) => face !== null);
    const size = Math.sqrt(beside.reduce((sum, face) => sum + areas.get(face)!, 0) / beside.length);
    const { x, y } = mesh.getEdgeMidpoint(edge.id);
    const ink = toneAt({ x: (x / world.width + 0.5) * cols, y: (y / world.height + 0.5) * rows });
    const tone = clamp((ink - zones.lightest) / Math.max(zones.darkest - zones.lightest, 1e-6), 0, 1);
    const room = Math.max(1, (WIDEST_SHARE * size) / ribbon);
    const scale = Math.min(room, (THIN * (THICK / THIN) ** tone) ** variability);
    mesh.setEdgeWidthScales(edge.id, [scale, scale, scale, scale]);
  }
}

/** By zone: its tone, or null for zones left as paper. */
export function getZoneTones({ coverage, woven }: Pick<PictureZones, "coverage" | "woven">): (ZoneTone | null)[] {
  const [lightest, darkest] = rangeOf(coverage.filter((_, zone) => woven[zone]));
  return coverage.map((value, zone) => {
    if (!woven[zone]) {
      return null;
    }
    const lightness = darkest > lightest ? (darkest - value) / (darkest - lightest) : 0;
    return lightness < 1 / 3 ? "dark" : lightness < 2 / 3 ? "middle" : "light";
  });
}

/** Fill the zones of `mesh` and return the tones that have zones, but none with room for its fill. */
function fillZones(mesh: HalfEdgeMesh, zones: PictureZones, fills: ZoneFills, world: WorldSize): ZoneTone[] {
  if (ZONE_TONES.every((tone) => fills[tone] === "plain")) {
    return [];
  }
  const tones = getZoneTones(zones);
  const toneOf = (faceId: string): ZoneTone | null => {
    const { x, y } = mesh.getFaceCentroid(faceId);
    return tones[zoneAt(zones, { x: x / world.width + 0.5, y: y / world.height + 0.5 })] ?? null;
  };
  const pieces = applyFills(mesh, (faceId) => {
    const tone = toneOf(faceId);
    return tone === null ? "plain" : fills[tone];
  }).map(({ faceId, filled }) => ({ tone: toneOf(faceId), filled }));
  return ZONE_TONES.filter((tone) => {
    const own = pieces.filter((piece) => piece.tone === tone);
    return fills[tone] !== "plain" && own.length > 0 && own.every(({ filled }) => filled === 0);
  });
}

export interface ZoneAssembly {
  readonly mesh: HalfEdgeMesh;
  /** Tones whose fill did not fit into any of their zones. */
  readonly unfilled: readonly ZoneTone[];
}

/** Put woven zones into one mesh of size `world`, and give it its fills and widths. Throws when nothing was woven. */
export function assembleZones(
  zones: PictureZones,
  woven: readonly ZoneCells[],
  world: WorldSize,
  { fills = DEFAULT_ZONE_FILLS, widthVariability = 0 }: Pick<ZoneMeshOptions, "fills" | "widthVariability"> = {},
): ZoneAssembly {
  const mesh = joinZones(zones, woven, world);
  const unfilled = fillZones(mesh, zones, fills, world);
  varyZoneWidths(mesh, zones, widthVariability, world);
  return { mesh, unfilled };
}

/**
 * Split `image` into zones of similar tone or colour and weave each as a knot of its own, in rows that follow its outline,
 * with smaller cells where the image is darker. The middle of the image lands on the world origin.
 */
export function generateZoneMesh(image: ImageRaster, options: ZoneMeshOptions = {}): HalfEdgeMesh {
  const detail = assertZoneDetail(options.detail ?? DEFAULT_ZONE_DETAIL);
  const fallback = imageWorldSize(image, detail * DEFAULT_CELL_SIZE);
  const world = {
    width: assertPositiveFinite(options.width ?? fallback.width, "width"),
    height: assertPositiveFinite(options.height ?? fallback.height, "height"),
  };
  const zones = findZones(image, prepareZonePicture(image, detail), options, options);
  const jobs = planZones(zones, options);
  assertZoneCells(jobs, detail);
  return assembleZones(zones, jobs.map(weaveZone), world, options).mesh;
}
