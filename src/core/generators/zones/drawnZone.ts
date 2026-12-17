import { ClipType, EndType, JoinType } from "clipper2-ts";
import type { Paths64 } from "clipper2-ts";
import {
  booleanPaths64,
  collectTreePaths64,
  computeSafeScale,
  offsetPaths64,
  polyTreeToFabricationPolygons,
  toPath64,
} from "../../fabrication/clipperBridge.ts";
import type { Vec2 } from "../../math/index.ts";
import { clamp, signedArea } from "../../math/index.ts";
import type { HalfEdgeMesh } from "../../mesh/index.ts";
import { assertNonNegativeFinite, assertPositiveFinite } from "../validation.ts";
import { applyFills } from "./fills.ts";
import type { ZoneFill } from "./fills.ts";
import type { ZoneCells, ZoneJob } from "./weaveZone.ts";
import {
  BIGGEST_CELL,
  DEFAULT_ZONE_WEAVE_OPTIONS,
  MAX_ZONE_CELLS,
  SMALLEST_CELL,
  ZONE_RIBBON_WIDTH,
  addZoneCells,
  estimateZoneCells,
} from "./zoneMesh.ts";
import type { ZoneWeaveOptions } from "./zoneMesh.ts";

/** How a zone with a hand-drawn outline is woven. */
export interface DrawnZoneOptions extends Required<Pick<ZoneWeaveOptions, "gap" | "drift" | "tidy">> {
  /** In ribbon widths. Narrow zones get smaller cells. */
  readonly cellSize: number;
  readonly fill: ZoneFill;
}

/** In ribbon widths; smaller cells have no room for their strands. */
export const MIN_DRAWN_CELL_SIZE = 3;
export const MAX_DRAWN_CELL_SIZE = 9;

export const DEFAULT_DRAWN_ZONE_OPTIONS: DrawnZoneOptions = {
  cellSize: 5,
  gap: DEFAULT_ZONE_WEAVE_OPTIONS.gap,
  /** Less than for pictures: with no tones to follow, sizes that stray look uneven. */
  drift: 2,
  tidy: DEFAULT_ZONE_WEAVE_OPTIONS.tidy,
  fill: "plain",
};

export interface ZoneArea {
  readonly outer: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
}

/** A ring this much inside the area so far, as a share of its own size, cuts a hole. */
const INSIDE_SHARE = 0.99;

function areaOf(paths: Paths64): number {
  return Math.abs(paths.reduce((sum, path) => sum + signedArea(path), 0));
}

function combine(type: ClipType, subject: Paths64, clip: Paths64 | null): Paths64 {
  const out: Paths64 = [];
  collectTreePaths64(booleanPaths64(type, subject, clip), out);
  return out;
}

/**
 * What drawn rings enclose: nested ones cut holes and islands, overlapping ones join up. Each of `rings` lists its
 * symmetric copies. `taken` polygons are left out with `margin` around them.
 */
export function findDrawnAreas(
  rings: readonly (readonly (readonly Vec2[])[])[],
  taken: readonly (readonly Vec2[])[] = [],
  margin = 0,
): ZoneArea[] {
  const reach = [...rings.flat(2), ...taken.flat()].reduce((max, { x, y }) => Math.max(max, Math.abs(x), Math.abs(y)), 0);
  const scale = computeSafeScale(reach + margin);
  // Copies are cleaned one by one first: mirrored ones wind the other way and would cancel out where they overlap.
  const clean = (loop: readonly Vec2[]): Paths64 => combine(ClipType.Union, [toPath64(loop, scale, true)], null);
  const shapes = rings
    .map((copies) => combine(ClipType.Union, copies.flatMap(clean), null))
    .filter((shape) => shape.length > 0)
    .sort((a, b) => areaOf(b) - areaOf(a));

  let area: Paths64 = [];
  for (const shape of shapes) {
    const isInside = areaOf(combine(ClipType.Intersection, shape, area)) > INSIDE_SHARE * areaOf(shape);
    area = combine(isInside ? ClipType.Difference : ClipType.Union, area.length > 0 ? area : shape, area.length > 0 ? shape : null);
  }
  if (taken.length > 0 && area.length > 0) {
    const faces = combine(ClipType.Union, taken.flatMap(clean), null);
    const kept: Paths64 = [];
    collectTreePaths64(offsetPaths64(faces, margin * scale, JoinType.Round, EndType.Polygon, 2), kept);
    area = combine(ClipType.Difference, area, kept);
  }
  return polyTreeToFabricationPolygons(booleanPaths64(ClipType.Union, area, null), scale);
}

/** World length of the unit that jobs and their cells are in. */
export function drawnZoneUnit(ribbonWidth: number): number {
  return assertPositiveFinite(ribbonWidth, "ribbonWidth") / ZONE_RIBBON_WIDTH;
}

/** One job for `weaveZone` per area, with cells to suit a ribbon of `ribbonWidth`. Throws when they would be too many. */
export function planDrawnZone(
  areas: readonly ZoneArea[],
  ribbonWidth: number,
  { cellSize, gap, drift, tidy }: DrawnZoneOptions,
): ZoneJob[] {
  assertNonNegativeFinite(gap, "gap");
  assertNonNegativeFinite(drift, "drift");
  assertNonNegativeFinite(tidy, "tidy");
  const unit = drawnZoneUnit(ribbonWidth);
  const wanted = clamp(assertPositiveFinite(cellSize, "cellSize"), MIN_DRAWN_CELL_SIZE, MAX_DRAWN_CELL_SIZE);
  const jobs = areas.map(
    ({ outer, holes }): ZoneJob => ({
      loops: [outer, ...holes].map((loop) => loop.map(({ x, y }) => ({ x: x / unit, y: y / unit }))),
      size: Math.min(BIGGEST_CELL, wanted * ZONE_RIBBON_WIDTH),
      smallest: SMALLEST_CELL,
      gap: gap * ZONE_RIBBON_WIDTH,
      drift,
      tidy,
      grades: { left: 0, top: 0, cols: 1, values: [1] },
    }),
  );
  const cells = estimateZoneCells(jobs);
  if (cells > MAX_ZONE_CELLS) {
    throw new Error(
      `About ${cells} cells are too many to edit (${MAX_ZONE_CELLS} at most); raise Cell Size or the ribbon Width, or draw a smaller zone`,
    );
  }
  return jobs;
}

export interface DrawnZoneResult {
  readonly faceIds: readonly string[];
  /** Whether the fill found room; true for a plain weave. */
  readonly isFilled: boolean;
}

/** Add a woven zone to `mesh`, beside what is there. Throws when it has no room for a strand. */
export function addDrawnZone(
  mesh: HalfEdgeMesh,
  woven: readonly ZoneCells[],
  ribbonWidth: number,
  fill: ZoneFill,
): DrawnZoneResult {
  const unit = drawnZoneUnit(ribbonWidth);
  const faceIds = addZoneCells(mesh, woven, ({ x, y }) => ({ x: x * unit, y: y * unit }));
  if (faceIds.length === 0) {
    throw new Error("The zone is too narrow to weave; draw it bigger, or lower the ribbon Width or Spacing");
  }
  if (fill === "plain") {
    return { faceIds, isFilled: true };
  }
  const added = new Set(faceIds);
  const pieces = applyFills(mesh, (faceId) => (added.has(faceId) ? fill : "plain"));
  return { faceIds, isFilled: pieces.some(({ filled }) => filled > 0) };
}
