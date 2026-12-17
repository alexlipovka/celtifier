import type { Vec2 } from "../../math/index.ts";
import { DEFAULT_IMAGE_TONE, sampleInkField } from "../imageField.ts";
import type { ImageRaster, ImageToneOptions, InkField } from "../imageField.ts";
import { assertNonNegativeFinite, assertPositiveFinite, assertPositiveInt } from "../validation.ts";
import { PIXELS_PER_CELL } from "./picture.ts";
import type { ZonePicture } from "./picture.ts";
import { findColourGroups, findToneSteps, nearestGroup } from "./split.ts";

/** What tells zones apart: steps of lightness, or groups of similar colour. */
export type ZoneSplit = "tone" | "colour";

/**
 * A change made by hand to the zone at a point. Points are fractions of the picture's width and height, so that edits
 * stay where they are when other settings change.
 */
export type ZoneEdit =
  | { readonly kind: "show" | "hide"; readonly at: Vec2 }
  /** Joins the zone at the point to the touching one at `to`. */
  | { readonly kind: "merge"; readonly at: Vec2; readonly to: Vec2 };

export interface ZoneOptions {
  readonly splitBy?: ZoneSplit;
  /** Number of tone steps or colour groups. */
  readonly steps?: number;
  /** Smallest zone kept, in cells; smaller ones join the neighbour they share most outline with. */
  readonly smallestZone?: number;
  /** Applied in order. */
  readonly edits?: readonly ZoneEdit[];
}

export const MIN_ZONE_STEPS = 2;
export const MAX_ZONE_STEPS = 9;

export const DEFAULT_ZONE_OPTIONS: Required<ZoneOptions> = { splitBy: "tone", steps: 3, smallestZone: 5, edits: [] };

/** A picture split into zones, each one connected piece. Plain data, so it can go to a worker. */
export interface PictureZones {
  /** Zone of each pixel. */
  readonly labels: Int32Array;
  readonly width: number;
  readonly height: number;
  /** By zone: whether it is woven, or left as paper. */
  readonly woven: readonly boolean[];
  /** By zone: the share of paper that its weave should cover. */
  readonly coverage: readonly number[];
  /** By zone: whether the picture is transparent there. Such zones are always paper. */
  readonly transparent: readonly boolean[];
  /** By zone: the zones it touches. */
  readonly touching: readonly (readonly number[])[];
  /** By zone: its point furthest from its outline, as fractions of the picture. */
  readonly middle: readonly Vec2[];
  /** Wanted ink by cell of the picture's grid, and its range over the zones. */
  readonly tone: InkField;
  readonly lightest: number;
  readonly darkest: number;
}

/** Zones in this lightest part of the tone range, or of all tones when there is only one, are left as paper. */
const PAPER_SHARE = 0.15;
/** Lightness that a full step of brightness adds before tones are split. */
const LIGHTNESS_PER_BRIGHTNESS = 60;

/** Share of paper to cover for `ink`, scaled so that the lightest and darkest zones can be told apart. */
export function coverageFor(ink: number, { lightest, darkest }: Pick<PictureZones, "lightest" | "darkest">): number {
  return 0.28 + 0.48 * Math.min(1.15, Math.max(-0.3, (ink - lightest) / Math.max(darkest - lightest, 1e-6)));
}

interface LabelGrid {
  readonly labels: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** Zone at a point given as fractions of the picture, or -1 outside it. */
export function zoneAt({ labels, width, height }: LabelGrid, { x, y }: Vec2): number {
  const [col, row] = [Math.floor(x * width), Math.floor(y * height)];
  return col >= 0 && row >= 0 && col < width && row < height ? labels[row * width + col]! : -1;
}

/** Split `picture`, which was prepared from `image`, into zones. */
export function findZones(
  image: ImageRaster,
  picture: ZonePicture,
  tone: ImageToneOptions = {},
  options: ZoneOptions = {},
): PictureZones {
  const { splitBy, steps, smallestZone, edits } = { ...DEFAULT_ZONE_OPTIONS, ...options };
  if (assertPositiveInt(steps, "steps", MIN_ZONE_STEPS) > MAX_ZONE_STEPS) {
    throw new Error(`steps must be at most ${MAX_ZONE_STEPS}, received ${steps}`);
  }
  assertNonNegativeFinite(smallestZone, "smallestZone");
  const { width, height, opaque } = picture;

  let labels = splitPixels(picture, splitBy, steps, { ...DEFAULT_IMAGE_TONE, ...tone });
  labels = roundOff(roundOff(labels, opaque, width, height), opaque, width, height);
  labels = mergeSmallPieces(labels, opaque, width, height, smallestZone * PIXELS_PER_CELL ** 2);
  const edited = applyEdits(labels, opaque, width, height, edits);
  labels = edited.labels;

  const count = labels.reduce((most, zone) => Math.max(most, zone), 0) + 1;
  const { ink } = sampleInkField(image, picture.detail * PIXELS_PER_CELL, { ...tone, background: 0 });
  const sums = new Float64Array(count);
  const areas = new Float64Array(count);
  const transparent = new Array<boolean>(count).fill(false);
  labels.forEach((zone, i) => {
    sums[zone]! += ink[i]!;
    areas[zone]!++;
    transparent[zone] = !opaque[i];
  });
  const inks = Array.from(sums, (sum, zone) => sum / areas[zone]!);
  const present = inks.filter((_, zone) => !transparent[zone]);
  const darkest = Math.max(...present, 0);
  const lightestPresent = Math.min(...present, darkest);
  const isSeeThrough = transparent.includes(true);
  const isFlat = !isSeeThrough && darkest - lightestPresent < 1e-6;
  // Tones are told apart from bare paper where it shows through, or when there is only one of them.
  const range = { lightest: isSeeThrough || isFlat ? 0 : lightestPresent, darkest };
  const background = tone.background ?? DEFAULT_IMAGE_TONE.background;
  const isDark = (value: number): boolean =>
    value > background && (value - range.lightest) / (isFlat ? 1 : Math.max(darkest - range.lightest, 1e-6)) > PAPER_SHARE;
  return {
    labels,
    width,
    height,
    woven: inks.map((value, zone) => !transparent[zone] && (edited.shown.get(zone) ?? isDark(value))),
    coverage: inks.map((value) => coverageFor(value, range)),
    transparent,
    touching: findTouching(labels, width).map((zones) => [...zones]),
    middle: findMiddles(labels, width, height, count),
    tone: sampleInkField(image, picture.detail, tone),
    ...range,
  };
}

/** Class of each pixel by tone or colour, with a class of its own for transparent ones. */
function splitPixels(
  picture: ZonePicture,
  splitBy: ZoneSplit,
  steps: number,
  { brightness, contrast, invert }: Required<ImageToneOptions>,
): Int32Array {
  assertPositiveFinite(contrast, "contrast");
  const { lab, opaque } = picture;
  const [L, A, B] = lab;
  let sum = 0;
  let count = 0;
  L.forEach((v, i) => {
    if (opaque[i]) {
      sum += v;
      count++;
    }
  });
  const mean = count === 0 ? 0 : sum / count;
  // In an inverted picture light paper comes from dark tones.
  const shift = LIGHTNESS_PER_BRIGHTNESS * (invert ? -brightness : brightness);
  const adjusted = brightness === 0 && contrast === 1 ? L : L.map((v) => (v - mean) * contrast + mean + shift);

  let labels: Int32Array;
  switch (splitBy) {
    case "tone": {
      // Steps come from the untouched picture, so that brightness and contrast move tones across them.
      const thresholds = findToneSteps(picture, steps);
      labels = Int32Array.from(adjusted, (v) => thresholds.filter((t) => v > t).length);
      break;
    }
    case "colour":
      labels = nearestGroup(adjusted, A, B, findColourGroups(picture, steps));
      break;
    default:
      throw new Error(`Invalid zone split "${String(splitBy)}"`);
  }
  return labels.map((label, i) => (opaque[i] ? label : steps));
}

const ROUNDING_RADIUS = 3;

/** Give each opaque pixel the most common label of the opaque ones around it, which rounds off ragged outlines. */
function roundOff(labels: Int32Array, opaque: Uint8Array, width: number, height: number): Int32Array {
  const votes = new Int32Array(labels.reduce((most, label) => Math.max(most, label), 0) + 1);
  const out = labels.slice();
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - ROUNDING_RADIUS);
    const bottom = Math.min(height - 1, y + ROUNDING_RADIUS);
    votes.fill(0);
    const count = (x: number, by: number): void => {
      if (x < 0 || x >= width) {
        return;
      }
      for (let v = top; v <= bottom; v++) {
        const i = v * width + x;
        if (opaque[i]) {
          votes[labels[i]!]! += by;
        }
      }
    };
    for (let x = 0; x < ROUNDING_RADIUS; x++) {
      count(x, 1);
    }
    for (let x = 0; x < width; x++) {
      count(x + ROUNDING_RADIUS, 1);
      count(x - ROUNDING_RADIUS - 1, -1);
      const i = y * width + x;
      if (!opaque[i]) {
        continue;
      }
      let best = labels[i]!;
      for (let label = 0; label < votes.length; label++) {
        if (votes[label]! > votes[best]!) {
          best = label;
        }
      }
      out[i] = best;
    }
  }
  return out;
}

/** Number every connected piece of one label, in reading order. */
function splitPieces(labels: Int32Array, width: number): { readonly pieces: Int32Array; readonly sizes: number[] } {
  const pieces = new Int32Array(labels.length).fill(-1);
  const sizes: number[] = [];
  for (let first = 0; first < labels.length; first++) {
    if (pieces[first] !== -1) {
      continue;
    }
    const piece = sizes.push(0) - 1;
    const stack = [first];
    pieces[first] = piece;
    while (stack.length > 0) {
      const i = stack.pop()!;
      sizes[piece]!++;
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j >= 0 && j < labels.length && pieces[j] === -1 && labels[j] === labels[i]) {
          pieces[j] = piece;
          stack.push(j);
        }
      }
    }
  }
  return { pieces, sizes };
}

/** Number labels from 0 in the order they appear, after following `rename`. */
function renumber(labels: Int32Array, rename: (label: number) => number): { readonly labels: Int32Array; readonly names: Map<number, number> } {
  const names = new Map<number, number>();
  const out = labels.map((label) => {
    const target = rename(label);
    const name = names.get(target) ?? names.size;
    names.set(target, name);
    return name;
  });
  return { labels: out, names };
}

/** Split labels into connected pieces, then absorb the small ones, smallest first. Transparent pieces keep to themselves. */
function mergeSmallPieces(labels: Int32Array, opaque: Uint8Array, width: number, height: number, smallest: number): Int32Array {
  const { pieces, sizes } = splitPieces(labels, width);
  /** By piece: the pieces it can join, with the length of outline they share. */
  const borders: Map<number, number>[] = sizes.map(() => new Map());
  const touch = (i: number, j: number): void => {
    const [a, b] = [pieces[i]!, pieces[j]!];
    if (a !== b && opaque[i] && opaque[j]) {
      borders[a]!.set(b, (borders[a]!.get(b) ?? 0) + 1);
      borders[b]!.set(a, (borders[b]!.get(a) ?? 0) + 1);
    }
  };
  for (let i = 0; i < pieces.length; i++) {
    if (i % width < width - 1) {
      touch(i, i + 1);
    }
    if (i + width < width * height) {
      touch(i, i + width);
    }
  }
  const into = sizes.map((_, piece) => piece);
  for (;;) {
    let small = -1;
    sizes.forEach((size, piece) => {
      const canJoin = into[piece] === piece && size < smallest && borders[piece]!.size > 0;
      if (canJoin && (small < 0 || size < sizes[small]!)) {
        small = piece;
      }
    });
    if (small < 0) {
      break;
    }
    const [target] = [...borders[small]!].reduce((a, b) => (b[1] > a[1] ? b : a));
    into[small] = target;
    sizes[target]! += sizes[small]!;
    for (const [other, length] of borders[small]!) {
      borders[other]!.delete(small);
      if (other !== target) {
        borders[other]!.set(target, (borders[other]!.get(target) ?? 0) + length);
        borders[target]!.set(other, (borders[target]!.get(other) ?? 0) + length);
      }
    }
  }
  return renumber(pieces, (piece) => rootOf(into, piece)).labels;
}

function rootOf(into: readonly number[], start: number): number {
  let i = start;
  while (into[i] !== i) {
    i = into[i]!;
  }
  return i;
}

function findTouching(labels: Int32Array, width: number): Set<number>[] {
  const out: Set<number>[] = [];
  const touch = (a: number, b: number): void => {
    if (a !== b) {
      (out[a] ??= new Set()).add(b);
      (out[b] ??= new Set()).add(a);
    }
  };
  labels.forEach((zone, i) => {
    out[zone] ??= new Set();
    if (i % width < width - 1) {
      touch(zone, labels[i + 1]!);
    }
    if (i + width < labels.length) {
      touch(zone, labels[i + width]!);
    }
  });
  return out;
}

function applyEdits(
  labels: Int32Array,
  opaque: Uint8Array,
  width: number,
  height: number,
  edits: readonly ZoneEdit[],
): { readonly labels: Int32Array; readonly shown: ReadonlyMap<number, boolean> } {
  if (edits.length === 0) {
    return { labels, shown: new Map() };
  }
  const touching = findTouching(labels, width);
  const into = touching.map((_, zone) => zone);
  const find = (point: Vec2): number | null => {
    const zone = zoneAt({ labels, width, height }, point);
    return zone < 0 || zoneAt({ labels: opaque, width, height }, point) === 0 ? null : rootOf(into, zone);
  };
  const shown = new Map<number, boolean>();
  for (const edit of edits) {
    const zone = find(edit.at);
    if (zone === null) {
      continue;
    }
    if (edit.kind !== "merge") {
      shown.set(zone, edit.kind === "show");
      continue;
    }
    const target = find(edit.to);
    if (target === null || target === zone || ![...touching[zone]!].some((other) => rootOf(into, other) === target)) {
      continue;
    }
    into[zone] = target;
    for (const other of touching[zone]!) {
      touching[target]!.add(other);
    }
    shown.delete(zone);
  }
  const { labels: merged, names } = renumber(labels, (zone) => rootOf(into, zone));
  return { labels: merged, shown: new Map([...shown].map(([zone, value]) => [names.get(zone)!, value])) };
}

/** The point of each zone furthest from its outline, by two sweeps of distances, one down and one up. */
function findMiddles(labels: Int32Array, width: number, height: number, count: number): Vec2[] {
  const depth = new Float64Array(labels.length).fill(Infinity);
  const deepest = new Float64Array(count).fill(-1);
  const at = new Int32Array(count);
  const reach = (i: number, dx: number, dy: number): void => {
    const x = (i % width) + dx;
    const y = Math.floor(i / width) + dy;
    const j = y * width + x;
    const isOutside = x < 0 || y < 0 || x >= width || y >= height || labels[j] !== labels[i];
    depth[i] = Math.min(depth[i]!, (isOutside ? 0 : depth[j]!) + Math.hypot(dx, dy));
  };
  for (let i = 0; i < depth.length; i++) {
    reach(i, -1, 0);
    reach(i, 0, -1);
    reach(i, -1, -1);
    reach(i, 1, -1);
  }
  for (let i = depth.length - 1; i >= 0; i--) {
    reach(i, 1, 0);
    reach(i, 0, 1);
    reach(i, 1, 1);
    reach(i, -1, 1);
    const zone = labels[i]!;
    if (depth[i]! > deepest[zone]!) {
      deepest[zone] = depth[i]!;
      at[zone] = i;
    }
  }
  return Array.from(at, (i) => ({ x: ((i % width) + 0.5) / width, y: (Math.floor(i / width) + 0.5) / height }));
}
