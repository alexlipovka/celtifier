import { clamp, dist, lerp } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { wrapArcLen } from "../ribbon/index.ts";
import type { ArcLengthLoop } from "../ribbon/index.ts";
import { evalWave } from "./railWave.ts";
import type { Plateau } from "./railWave.ts";

/** A rail and the stretches where it holds its height. */
export interface RailWave {
  readonly rail: ArcLengthLoop;
  readonly plateaus: readonly Plateau[];
}

interface MovingWave extends RailWave {
  plateaus: readonly Plateau[];
}

/** A rail over one point of the plan: how far along it the point lies, and how far to its left. */
interface Cover {
  readonly wave: MovingWave;
  readonly arcLen: number;
  readonly across: number;
}

/** Two rails, or two stretches of one, over the same point of the plan. */
type Contact = readonly [Cover, Cover];

/** Spacing of the plan points checked, in rail half-widths. */
const POINT_SPACING = 1 / 3;
/** How far from its middle a rail is taken to reach, in half-widths; the excess catches overlaps thinner than the grid. */
const REACH = 1.12;
/** Covers of one rail closer together along it than this, in half-widths, are one stretch going round a bend. */
const SAME_STRETCH = 4;
/** Longest piece of rail whose bounding box is searched at once, in half-widths. */
const PIECE_LENGTH = 4;
/** Most plan points checked; above it they are spaced further apart. */
const MAX_POINTS = 4e6;
/** Height kept between rails beyond their thickness, as a share of it, because the swept surface is faceted. */
const CLEARANCE = 0.03;
const CENTERS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.12, 0.88];
const LENGTHS = [0.6, 0.4, 0.25, 0.15, 0.08];
/** Share of the run between two crossings that stays level beside each. */
const MIN_HOLD = 0.02;
/** Contacts a move has to clear; fewer are within the error of measuring rails as flat bands. */
const MIN_GAIN = 4;
const MAX_ROUNDS = 4;
/** Shortest change of height, in half-widths per unit of skew; rings that turn faster than this cross each other. */
const ROOM_PER_SKEW = (Math.PI / 2) * 0.7;
const RING_STEPS = 3;
/** Contacts that a steeper change of height has to clear, for each time it halves in length. */
const STEEPNESS_COST = 0.5;

/** Covers of the plan points of a grid, those of one point linked from `first` through `after`; -1 ends a list. */
class PlanCovers {
  readonly first: Int32Array;
  readonly after: number[] = [];
  readonly arcLen: number[] = [];
  readonly across: number[] = [];
  readonly distanceSq: number[] = [];
  readonly wave: MovingWave[] = [];

  constructor(size: number) {
    this.first = new Int32Array(size).fill(-1);
  }

  add(point: number, wave: MovingWave, arcLen: number, across: number, distanceSq: number, sameStretch: number): void {
    const { loopLen, closed } = wave.rail;
    for (let c = this.first[point]!; c >= 0 && this.wave[c] === wave; c = this.after[c]!) {
      const apart = Math.abs(this.arcLen[c]! - arcLen);
      if (apart >= sameStretch && !(closed && loopLen - apart < sameStretch)) continue;
      if (distanceSq < this.distanceSq[c]!) {
        this.arcLen[c] = arcLen;
        this.across[c] = across;
        this.distanceSq[c] = distanceSq;
      }
      return;
    }
    this.after.push(this.first[point]!);
    this.first[point] = this.arcLen.length;
    this.arcLen.push(arcLen);
    this.across.push(across);
    this.distanceSq.push(distanceSq);
    this.wave.push(wave);
  }

  contacts(): Contact[] {
    const contacts: Contact[] = [];
    for (let head of this.first) {
      if (head < 0 || this.after[head]! < 0) continue;
      const here: Cover[] = [];
      for (; head >= 0; head = this.after[head]!) {
        here.push({ wave: this.wave[head]!, arcLen: this.arcLen[head]!, across: this.across[head]! });
      }
      here.forEach((cover, i) => {
        for (let k = i + 1; k < here.length; k++) contacts.push([cover, here[k]!]);
      });
    }
    return contacts;
  }
}

function findContacts(waves: readonly MovingWave[], halfWidth: number): Contact[] {
  const all = waves.flatMap(({ rail }) => rail.points);
  if (all.length === 0) return [];
  const widest = REACH * halfWidth * all.reduce((max, { widthScale = 1 }) => Math.max(max, widthScale), 1);
  const bounds = all.reduce(
    (box, { x, y }) => ({
      minX: Math.min(box.minX, x),
      minY: Math.min(box.minY, y),
      maxX: Math.max(box.maxX, x),
      maxY: Math.max(box.maxY, y),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
  const [originX, originY] = [bounds.minX - widest, bounds.minY - widest];
  const [width, height] = [bounds.maxX + widest - originX, bounds.maxY + widest - originY];
  const spacing = Math.max(halfWidth * POINT_SPACING, Math.sqrt((width * height) / MAX_POINTS));
  const rows = Math.floor(height / spacing) + 1;
  const covers = new PlanCovers((Math.floor(width / spacing) + 1) * rows);

  const coverPiece = (wave: MovingWave, a: Vec2, b: Vec2, arcLen: number, length: number, reach: number): void => {
    const dx = (b.x - a.x) / length;
    const dy = (b.y - a.y) / length;
    const [ax, ay] = [a.x - originX, a.y - originY];
    const [bx, by] = [b.x - originX, b.y - originY];
    const lastCol = Math.floor((Math.max(ax, bx) + reach) / spacing);
    const firstRow = Math.ceil((Math.min(ay, by) - reach) / spacing);
    const lastRow = Math.floor((Math.max(ay, by) + reach) / spacing);
    for (let col = Math.ceil((Math.min(ax, bx) - reach) / spacing); col <= lastCol; col++) {
      for (let row = firstRow; row <= lastRow; row++) {
        const px = col * spacing - ax;
        const py = row * spacing - ay;
        const along = clamp(px * dx + py * dy, 0, length);
        const offX = px - along * dx;
        const offY = py - along * dy;
        const distanceSq = offX * offX + offY * offY;
        if (distanceSq < reach * reach) {
          covers.add(col * rows + row, wave, arcLen + along, dx * py - dy * px, distanceSq, SAME_STRETCH * halfWidth);
        }
      }
    }
  };
  for (const wave of waves) {
    const { points, arcLengths, closed } = wave.rail;
    for (let k = 0; k < (closed ? points.length : points.length - 1); k++) {
      const a = points[k]!;
      const b = points[(k + 1) % points.length]!;
      const length = dist(a, b);
      if (length < 1e-9) continue;
      const reach = REACH * halfWidth * Math.max(a.widthScale ?? 1, b.widthScale ?? 1);
      const pieces = Math.ceil(length / (PIECE_LENGTH * halfWidth));
      for (let p = 0; p < pieces; p++) {
        const [from, to] = [lerp(a, b, p / pieces), lerp(a, b, (p + 1) / pieces)];
        coverPiece(wave, from, to, arcLengths[k]! + (length * p) / pieces, length / pieces, reach);
      }
    }
  }
  return covers.contacts();
}

/** The change of height from plateau `index` of a rail to the next one, between their centers `from` and `to`. */
interface Step {
  readonly wave: MovingWave;
  readonly index: number;
  readonly next: number;
  /** Added to arc lengths of the next plateau when it lies past the seam of a closed rail. */
  readonly lap: number;
  readonly from: number;
  readonly to: number;
  /** The contacts whose height the step may change. */
  readonly contacts: Contact[];
}

function buildSteps(wave: MovingWave): Step[] {
  const { rail, plateaus } = wave;
  const count = plateaus.length;
  if (count < 2) return [];
  return Array.from({ length: rail.closed ? count : count - 1 }, (_, index) => {
    const next = (index + 1) % count;
    const lap = next === 0 ? rail.loopLen : 0;
    return { wave, index, next, lap, from: plateaus[index]!.center, to: plateaus[next]!.center + lap, contacts: [] };
  });
}

/** Give `contact` to the steps of one of its rails that reach within `margin` of it. */
function assignContact(steps: readonly Step[], contact: Contact, { wave: { rail }, arcLen }: Cover, margin: number): void {
  const count = steps.length;
  if (count === 0) return;
  const s = rail.closed && arcLen < steps[0]!.from ? arcLen + rail.loopLen : arcLen;
  let at = 0;
  for (let hi = count - 1; at < hi; ) {
    const mid = (at + hi + 1) >> 1;
    if (steps[mid]!.from <= s) at = mid;
    else hi = mid - 1;
  }
  const assign = (index: number): void => {
    const step = steps[rail.closed ? (index + count) % count : index];
    if (step && step.contacts[step.contacts.length - 1] !== contact) step.contacts.push(contact);
  };
  assign(at);
  if (s - steps[at]!.from < margin) assign(at - 1);
  if (steps[at]!.to - s < margin) assign(at + 1);
}

function heightOf({ wave: { rail, plateaus }, arcLen, across }: Cover): number {
  const waveAt = (s: number) =>
    evalWave(plateaus, rail.loopLen, rail.closed ? wrapArcLen(s, rail.loopLen) : s, rail.closed);
  let ring = arcLen;
  for (let k = 0; k < RING_STEPS; k++) ring = arcLen - across * waveAt(ring).skew;
  return waveAt(ring).z;
}

/**
 * Move the changes of height along the rails so that fewer rails, taken as flat bands, run into each other. Rails with
 * nothing to gain are returned as they are.
 */
export function separateRails(
  original: readonly RailWave[],
  halfWidth: number,
  thickness: number,
  weaveHeight: number,
): readonly RailWave[] {
  const clearance = thickness * (1 + CLEARANCE);
  if (2 * weaveHeight < clearance) return original;
  const waves = original.map((wave): MovingWave => ({ ...wave }));
  const collision = ([a, b]: Contact): number => {
    const gap = Math.abs(heightOf(a) - heightOf(b));
    return gap < clearance ? 1 + (clearance - gap) / clearance : 0;
  };

  const stepsOf = new Map(waves.map((wave) => [wave, buildSteps(wave)]));
  const steps = [...stepsOf.values()].flat();
  for (const contact of findContacts(waves, halfWidth)) {
    for (const cover of contact) assignContact(stepsOf.get(cover.wave)!, contact, cover, halfWidth);
  }

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let moved = false;
    for (const { wave, index, next, lap, from, to, contacts } of steps) {
      const measure = (): number => contacts.reduce((sum, contact) => sum + collision(contact), 0);
      const before = measure();
      if (before < MIN_GAIN) continue;
      const span = to - from;
      const current = wave.plateaus;
      const lengthNow = current[next]!.start + lap - current[index]!.end;
      const steepness = (length: number): number => STEEPNESS_COST * Math.max(0, Math.log2((0.6 * span) / Math.max(length, 1e-9)));
      const minLength = ROOM_PER_SKEW * halfWidth * Math.abs(current[next]!.skew - current[index]!.skew);
      let best = current;
      let bestCost = before + steepness(lengthNow);
      for (const length of LENGTHS) {
        if (length * span < minLength) break;
        for (const center of CENTERS) {
          const [end, start] = [center - length / 2, center + length / 2];
          if (end < MIN_HOLD || start > 1 - MIN_HOLD) continue;
          const plateaus = current.slice();
          plateaus[index] = { ...plateaus[index]!, end: from + span * end };
          plateaus[next] = { ...plateaus[next]!, start: from + span * start - lap };
          wave.plateaus = plateaus;
          const after = measure();
          const cost = after + steepness(length * span);
          if (before - after >= MIN_GAIN && cost < bestCost - 1e-9) [best, bestCost] = [plateaus, cost];
        }
      }
      wave.plateaus = best;
      moved ||= best !== current;
    }
    if (!moved) break;
  }
  return waves.map((wave, i) => (wave.plateaus === original[i]!.plateaus ? original[i]! : wave));
}
