/** Graded flow with two dials: how much cell size, and how much ribbon width, follow the picture's tone. */
import type { HalfEdgeMesh, ImageRaster, Vec2 } from "../../src/core/index.ts";
import { flowMesh } from "./flow.ts";
import { DIR, load } from "./inputs.ts";
import type { Input } from "./inputs.ts";
import { CELL, blur, fieldOf, strandDensity, toCell, toWorld } from "./lib.ts";
import type { Field } from "./lib.ts";
import { applyMotifs } from "./motifs.ts";
import type { Motif } from "./motifs.ts";
import { cellForInk, zoneLoops } from "./rows.ts";
import { adjustTone, findZones } from "./zones.ts";
import type { ZoneOptions, Zones } from "./zones.ts";

/** Cells along the picture's longer side, unless asked otherwise. */
export const DETAIL = 32;
/** Ribbon width in cells of the picture's grid. */
export const RIBBON = 0.21;

export interface Picture {
  readonly image: ImageRaster;
  readonly grid: Field;
  readonly zones: Zones;
  shown(zone: number): boolean;
  /** Wanted ink coverage of a zone, and at points in cells from the tone within about `reach` cells. */
  zoneInk(zone: number): number;
  inkWithin(reach: number): (p: Vec2) => number;
  /** Tone at a point in cells, from 0 in the lightest zone to 1 in the darkest. */
  toneAt(p: Vec2): number;
}

export async function readPicture(input: Input, opts: ZoneOptions, detail = DETAIL): Promise<Picture> {
  const image = await load(input);
  const grid = fieldOf(image, detail, adjustTone(input.tone, opts.brightness ?? 0, opts.contrast ?? 1));
  const zones = await findZones(`${DIR}/${input.file}`, image, detail, input.tone, opts);
  const low = Math.min(...zones.ink);
  const high = Math.max(...zones.ink, low + 1e-6);
  const cover = (ink: number): number => 0.28 + 0.48 * Math.min(1.15, Math.max(-0.3, (ink - low) / (high - low)));
  const soft = blur(Float64Array.from(grid.ink), grid.cols, grid.rows, 1.5);
  const read = (from: Float64Array, p: Vec2): number => from[Math.min(grid.rows - 1, Math.max(0, Math.floor(p.y))) * grid.cols + Math.min(grid.cols - 1, Math.max(0, Math.floor(p.x)))]!;
  return {
    image, grid, zones,
    shown: (zone) => zone >= 0 && (zones.forced.get(zone) ?? (zones.ink[zone]! - low) / (high - low) > 0.15),
    zoneInk: (zone) => cover(zones.ink[zone]!),
    inkWithin: (reach) => {
      const broad = blur(Float64Array.from(grid.ink), grid.cols, grid.rows, reach);
      return (p) => cover(read(broad, p));
    },
    toneAt: (p) => Math.min(1, Math.max(0, (read(soft, p) - low) / (high - low))),
  };
}

export interface WeaveOptions {
  /** 0 gives every zone one cell size, 1 lets cells follow the tone inside it. */
  readonly shading?: number;
  /** How broad the tone changes are that cells follow, in cells. Every change of cell size costs a few irregular cells. */
  readonly smoothness?: number;
  /** Over how many cells sizes may drift from the tone to suit the way the weave turns, which spares irregular cells. */
  readonly drift?: number;
  /** Through about how many cells a row may be drawn or erased to be rid of one of its ends; 0 leaves ends alone. */
  readonly tidy?: number;
  /** Space between neighbouring zones, in ribbon widths. */
  readonly gap?: number;
}

export const DEFAULT_GAP = 0.7;
export const DEFAULT_SMOOTHNESS = 4;
export const DEFAULT_DRIFT = 10;
export const DEFAULT_TIDY = 15;

export async function gradedMesh(pic: Picture, { shading = 1, smoothness = DEFAULT_SMOOTHNESS, drift = DEFAULT_DRIFT, tidy = DEFAULT_TIDY, gap = DEFAULT_GAP }: WeaveOptions = {}, signal?: AbortSignal): Promise<HalfEdgeMesh> {
  const inkAt = pic.inkWithin(smoothness);
  const { mesh } = await flowMesh(pic.zones, (p) => toWorld(pic.grid, p), {
    drift,
    tidy,
    gap: gap * RIBBON,
    smallest: RIBBON * cellForInk(0.76),
    sizeOf: (zone) => (pic.shown(zone) ? Math.min(1.9, RIBBON * cellForInk(pic.zoneInk(zone))) : 0),
    grade: (zone, p) => Math.min(1.5, Math.max(0.8, (cellForInk(inkAt(p)) / cellForInk(pic.zoneInk(zone))) ** shading)),
  }, signal);
  return mesh;
}

/** Motifs for zones in the darkest, middle and lightest third of the tones; plain weave where there is none. */
export type ToneMotifs = readonly [dark: Motif | null, middle: Motif | null, light: Motif | null];

export function weaveMotifs(mesh: HalfEdgeMesh, pic: Picture, motifs: ToneMotifs): number {
  const inks = pic.zones.ink.flatMap((_, zone) => (pic.shown(zone) ? [pic.zoneInk(zone)] : []));
  const [low, high] = [Math.min(...inks), Math.max(...inks)];
  return applyMotifs(mesh, (face) => {
    const { x, y } = toCell(pic.grid, mesh.getFaceCentroid(face));
    const zone = pic.zones.zoneAt(x, y);
    if (zone < 0) return null;
    const light = high === low ? 0 : (high - pic.zoneInk(zone)) / (high - low);
    return motifs[light < 1 / 3 ? 0 : light < 2 / 3 ? 1 : 2];
  });
}

/** The zones as flat greys, as dark as they will weave. Zones left as paper are white with a dashed outline. */
export function zonesView({ zones, grid, shown, zoneInk }: Picture): string {
  const about = (zone: number): string => {
    const { x, y } = zones.deepest[zone]!;
    return `data-zone="${zone}" data-x="${x.toFixed(2)}" data-y="${y.toFixed(2)}" data-touching="${[...zones.touching[zone]!].join(" ")}" data-shown="${shown(zone)}" role="button" tabindex="0" aria-label="Zone ${zone + 1}, ${shown(zone) ? "woven" : "left as paper"}"`;
  };
  const shapes = zones.ink.map((_, zone) => {
    const d = zoneLoops(zones, zone).map((l) => `M${l.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join("L")}Z`).join("");
    const grey = Math.round(255 * (1 - zoneInk(zone)));
    return shown(zone)
      ? `<path ${about(zone)} d="${d}" fill="rgb(${grey},${grey},${grey})" stroke="#ff9800" stroke-width=".14"/>`
      : `<path ${about(zone)} d="${d}" fill="#fff" stroke="#bbb" stroke-width=".08" stroke-dasharray=".5 .4"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid.cols} ${grid.rows}" fill-rule="evenodd"><rect width="100%" height="100%" fill="#fff"/>${shapes.join("")}</svg>`;
}

/** Ribbon width at full variability, over the base width, in the lightest and darkest tones. */
const THIN = 0.35;
const THICK = 1.35;

/**
 * Width by tone on top of cell size: `variability` 0 keeps one ribbon width, 1 runs from `THIN` in the lightest tones to
 * `THICK` in the darkest, as far as the cells there leave room.
 */
export function varyWidths(mesh: HalfEdgeMesh, pic: Picture, variability: number): void {
  const { area } = strandDensity(mesh);
  for (const edge of mesh.getEdges()) {
    if (variability === 0) {
      mesh.setEdgeWidthScales(edge.id, undefined);
      continue;
    }
    const he = mesh.getHalfEdge(edge.halfEdge)!;
    const faces = [he.face, mesh.getHalfEdge(he.twin)!.face].filter((f) => f !== null);
    const size = Math.sqrt(faces.reduce((s, f) => s + area.get(f)!, 0) / faces.length);
    const tone = pic.toneAt(toCell(pic.grid, mesh.getEdgeMidpoint(edge.id)));
    const room = Math.max(1, (0.46 * size) / (RIBBON * CELL));
    const scale = Math.min(room, (THIN * (THICK / THIN) ** tone) ** variability);
    mesh.setEdgeWidthScales(edge.id, [scale, scale, scale, scale]);
  }
}
