import type { ImageToneOptions } from "../../src/core/generators/imageField.ts";
import { loadRaster } from "./lib.ts";
import type { ZoneOptions } from "./zones.ts";

export const DIR = process.env.IMG_DIR ?? `${import.meta.dir}/img`;

const FISH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400" width="900"><rect width="600" height="400" fill="#fff"/>
<g fill="none" stroke="#000" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
<path d="M60 200 C140 70 330 60 450 190 C480 170 520 120 560 100 C540 170 540 230 560 300 C520 280 480 230 450 210 C330 340 140 330 60 200Z"/>
<path d="M190 105 C240 160 240 240 190 298"/><path d="M280 88 C320 160 320 240 280 312"/><path d="M365 118 C392 170 392 230 365 280"/>
<path d="M200 98 C250 20 340 30 390 130"/><circle cx="128" cy="180" r="20"/></g></svg>`;
const SPHERE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="800"><defs><radialGradient id="g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#f0f0f0"/><stop offset=".6" stop-color="#909090"/><stop offset="1" stop-color="#101010"/></radialGradient></defs><rect width="400" height="400" fill="#fff"/><circle cx="200" cy="200" r="185" fill="url(#g)"/></svg>`;

export async function ensureInputs(): Promise<void> {
  await Bun.write(`${DIR}/fish.svg`, FISH);
  await Bun.write(`${DIR}/sphere.svg`, SPHERE);
  for (const n of ["fish", "sphere"]) await Bun.$`rsvg-convert ${DIR}/${n}.svg -o ${DIR}/${n}.png`;
}

export interface Input {
  readonly name: string;
  readonly file: string;
  readonly tone: ImageToneOptions;
  /** Where its lines are: brightness steps, or the dark strokes themselves. */
  readonly lines: "edges" | "strokes";
  /** Share of line pixels too weak to start a line, and too weak to continue one. */
  readonly cut?: readonly [number, number];
}

export const INPUTS: readonly Input[] = [
  { name: "sphere", file: "sphere.png", tone: {}, lines: "edges" },
  { name: "fish", file: "fish.png", tone: { background: 0.1 }, lines: "strokes", cut: [0.5, 0.3] },
  { name: "pearl", file: "pearl.jpg", tone: { invert: true, contrast: 1.3, brightness: -0.3, background: 0.2 }, lines: "edges" },
  { name: "face", file: "face.jpg", tone: { invert: true, contrast: 1.3, brightness: -0.3, background: 0.2 }, lines: "edges" },
  { name: "wave", file: "wave.jpg", tone: { contrast: 1.4, brightness: 0.12, background: 0.03 }, lines: "strokes" },
  { name: "cat", file: "cat.jpg", tone: { contrast: 2.5, brightness: 0.5, background: 0.05 }, lines: "edges" },
];

const rasters = new Map<string, ReturnType<typeof loadRaster>>();

export function load({ file }: Input): ReturnType<typeof loadRaster> {
  let raster = rasters.get(file);
  if (!raster) rasters.set(file, (raster = loadRaster(`${DIR}/${file}`)));
  return raster;
}

export const FINDERS: Record<string, ZoneOptions> = {
  "tone3": { method: "tone", levels: 3 },
  "tone5": { method: "tone", levels: 5 },
  "local": { method: "local" },
  "tone+local": { method: "tone+local", levels: 4 },
  "colour": { method: "colour", levels: 7 },
};
