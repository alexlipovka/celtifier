import {
  dot,
  evalCubicBezier,
  isConvexPolygon,
  isSelfIntersectingPolygon,
  perp,
  sub,
} from "../math/index.ts";
import type { CubicBezier, Vec2 } from "../math/index.ts";
import { HalfEdgeMesh } from "../mesh/index.ts";
import { addQuadGridFaces } from "./quadGrid.ts";
import { assertFiniteVec2, assertPositiveFinite, assertPositiveInt } from "./validation.ts";

/**
 * Four corners `[topLeft, topRight, bottomRight, bottomLeft]` plus two absolute Bezier
 * handles per side. Sides run top: TL -> TR, right: TR -> BR, bottom: BL -> BR, left: TL -> BL.
 */
export interface CoonsPatchControls {
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
  readonly handles: {
    readonly top: readonly [Vec2, Vec2];
    readonly right: readonly [Vec2, Vec2];
    readonly bottom: readonly [Vec2, Vec2];
    readonly left: readonly [Vec2, Vec2];
  };
}

export interface CoonsPatchMeshOptions {
  readonly rows: number;
  readonly cols: number;
  readonly controls: CoonsPatchControls;
}

export type CoonsCellProblem = "nonConvex" | "overlap";

export interface CoonsInvalidCell {
  readonly row: number;
  readonly col: number;
  readonly reason: CoonsCellProblem;
}

export interface CoonsPatchValidation {
  readonly valid: boolean;
  /** `(rows + 1) x (cols + 1)` sampled grid points, row-major from the top-left corner. */
  readonly points: readonly (readonly Vec2[])[];
  readonly invalidCells: readonly CoonsInvalidCell[];
}

export const COONS_PATCH_PRESETS = ["rectangle", "arch", "wave", "lens", "banner"] as const;
export type CoonsPatchPreset = (typeof COONS_PATCH_PRESETS)[number];

export interface CoonsPatchPresetOptions {
  readonly width?: number;
  readonly height?: number;
  /** Top-left corner (default `(0, 0)`). */
  readonly origin?: Vec2;
}

interface PatchCurves {
  readonly top: CubicBezier;
  readonly bottom: CubicBezier;
  readonly left: CubicBezier;
  readonly right: CubicBezier;
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
}

function toCurves(controls: CoonsPatchControls): PatchCurves {
  const [tl, tr, br, bl] = controls.corners;
  const { top, right, bottom, left } = controls.handles;
  const points: [Vec2, string][] = [
    [tl, "corners[0]"],
    [tr, "corners[1]"],
    [br, "corners[2]"],
    [bl, "corners[3]"],
    [top[0], "handles.top[0]"],
    [top[1], "handles.top[1]"],
    [right[0], "handles.right[0]"],
    [right[1], "handles.right[1]"],
    [bottom[0], "handles.bottom[0]"],
    [bottom[1], "handles.bottom[1]"],
    [left[0], "handles.left[0]"],
    [left[1], "handles.left[1]"],
  ];
  for (const [p, name] of points) {
    assertFiniteVec2(p, `Coons patch ${name}`);
  }
  return {
    top: { p0: tl, p1: top[0], p2: top[1], p3: tr },
    right: { p0: tr, p1: right[0], p2: right[1], p3: br },
    bottom: { p0: bl, p1: bottom[0], p2: bottom[1], p3: br },
    left: { p0: tl, p1: left[0], p2: left[1], p3: bl },
    corners: controls.corners,
  };
}

function evaluate(c: PatchCurves, u: number, v: number): Vec2 {
  const top = evalCubicBezier(c.top, u);
  const bottom = evalCubicBezier(c.bottom, u);
  const left = evalCubicBezier(c.left, v);
  const right = evalCubicBezier(c.right, v);
  const [tl, tr, br, bl] = c.corners;
  const blend = (k: "x" | "y"): number =>
    (1 - v) * top[k] +
    v * bottom[k] +
    (1 - u) * left[k] +
    u * right[k] -
    ((1 - u) * (1 - v) * tl[k] + u * (1 - v) * tr[k] + u * v * br[k] + (1 - u) * v * bl[k]);
  return { x: blend("x"), y: blend("y") };
}

/** Bilinearly blended Coons surface point at `u` (left -> right) and `v` (top -> bottom) in `[0, 1]`. */
export function evaluateCoonsPatch(controls: CoonsPatchControls, u: number, v: number): Vec2 {
  return evaluate(toCurves(controls), u, v);
}

/** Convex polygons overlap with positive area (touching edges or corners does not count). */
function convexPolygonsOverlap(a: readonly Vec2[], b: readonly Vec2[], eps: number): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const axis = perp(sub(poly[(i + 1) % poly.length]!, poly[i]!));
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const p of a) {
        const d = dot(p, axis);
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const p of b) {
        const d = dot(p, axis);
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      const axisLen = Math.hypot(axis.x, axis.y);
      if (Math.min(maxA, maxB) - Math.max(minA, minB) <= eps * axisLen) {
        return false;
      }
    }
  }
  return true;
}

interface Cell {
  readonly row: number;
  readonly col: number;
  readonly quad: readonly Vec2[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Sample the patch and report every sub-quad that is not strictly convex or overlaps another. */
export function validateCoonsPatch(opts: CoonsPatchMeshOptions): CoonsPatchValidation {
  const rows = assertPositiveInt(opts.rows, "rows", 1);
  const cols = assertPositiveInt(opts.cols, "cols", 1);
  const curves = toCurves(opts.controls);

  const points: Vec2[][] = [];
  for (let r = 0; r <= rows; r++) {
    const row: Vec2[] = [];
    for (let c = 0; c <= cols; c++) {
      row.push(evaluate(curves, c / cols, r / rows));
    }
    points.push(row);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const row of points) {
    for (const p of row) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  const eps = 1e-9 * Math.max(1, Math.hypot(maxX - minX, maxY - minY));

  const invalid = new Map<string, CoonsInvalidCell>();
  const convexCells: Cell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const quad = [points[r]![c]!, points[r]![c + 1]!, points[r + 1]![c + 1]!, points[r + 1]![c]!];
      if (!isConvexPolygon(quad) || isSelfIntersectingPolygon(quad)) {
        invalid.set(`${r},${c}`, { row: r, col: c, reason: "nonConvex" });
        continue;
      }
      convexCells.push({
        row: r,
        col: c,
        quad,
        minX: Math.min(...quad.map((p) => p.x)),
        minY: Math.min(...quad.map((p) => p.y)),
        maxX: Math.max(...quad.map((p) => p.x)),
        maxY: Math.max(...quad.map((p) => p.y)),
      });
    }
  }

  for (let i = 0; i < convexCells.length; i++) {
    const a = convexCells[i]!;
    for (let j = i + 1; j < convexCells.length; j++) {
      const b = convexCells[j]!;
      if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) {
        continue;
      }
      if (convexPolygonsOverlap(a.quad, b.quad, eps)) {
        for (const cell of [a, b]) {
          invalid.set(`${cell.row},${cell.col}`, { row: cell.row, col: cell.col, reason: "overlap" });
        }
      }
    }
  }

  const invalidCells = [...invalid.values()].sort((x, y) => x.row - y.row || x.col - y.col);
  return { valid: invalidCells.length === 0, points, invalidCells };
}

/** Generate a `rows x cols` quad mesh interpolating the four cubic Bezier boundary curves. */
export function generateCoonsPatchMesh(opts: CoonsPatchMeshOptions): HalfEdgeMesh {
  const report = validateCoonsPatch(opts);
  if (!report.valid) {
    const first = report.invalidCells[0]!;
    throw new Error(
      `Coons patch has ${report.invalidCells.length} invalid sub-quad(s); first at row ${first.row}, col ${first.col} (${first.reason})`,
    );
  }
  const mesh = new HalfEdgeMesh();
  const grid = report.points.map((row) => row.map((p) => mesh.addVertex(p).id));
  addQuadGridFaces(mesh, grid);
  return mesh;
}

const DEFAULT_PRESET_WIDTH = 400;
const DEFAULT_PRESET_HEIGHT = 300;

/** Starter controls for a `width x height` box at `origin` (y down); curved handles may leave the box. */
export function createCoonsPatchPreset(
  preset: CoonsPatchPreset,
  opts: CoonsPatchPresetOptions = {},
): CoonsPatchControls {
  if (!(COONS_PATCH_PRESETS as readonly string[]).includes(preset)) {
    throw new Error(`Unknown Coons patch preset "${String(preset)}"`);
  }
  const w = assertPositiveFinite(opts.width ?? DEFAULT_PRESET_WIDTH, "width");
  const h = assertPositiveFinite(opts.height ?? DEFAULT_PRESET_HEIGHT, "height");
  const o = assertFiniteVec2(opts.origin ?? { x: 0, y: 0 }, "origin");

  const at = (fx: number, fy: number): Vec2 => ({ x: o.x + fx * w, y: o.y + fy * h });
  const third = 1 / 3;
  const twoThirds = 2 / 3;
  // Vertical offsets (in units of h) of the top and bottom handles.
  const bends: Record<CoonsPatchPreset, readonly [number, number, number, number]> = {
    rectangle: [0, 0, 0, 0],
    arch: [-0.5, -0.5, 0, 0],
    wave: [-0.25, 0.25, -0.25, 0.25],
    lens: [-0.4, -0.4, 0.4, 0.4],
    banner: [0.25, 0.25, 0.25, 0.25],
  };
  const [t1, t2, b1, b2] = bends[preset];

  return {
    corners: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)],
    handles: {
      top: [at(third, t1), at(twoThirds, t2)],
      right: [at(1, third), at(1, twoThirds)],
      bottom: [at(third, 1 + b1), at(twoThirds, 1 + b2)],
      left: [at(0, third), at(0, twoThirds)],
    },
  };
}
