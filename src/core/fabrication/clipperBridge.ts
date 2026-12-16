import {
  Clipper64,
  ClipperOffset,
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PathType,
  PolyPath64,
  PolyTree64,
} from "clipper2-ts";
import type { Path64, Paths64 } from "clipper2-ts";
import { signedArea } from "../math/index.ts";
import type { BoundingBox, Vec2 } from "../math/index.ts";
import { plainLineJoin } from "../style/index.ts";
import { assertFiniteVec2 } from "./flatten.ts";
import type { CornerJoin, FabricationPolygon } from "./types.ts";

export const DEFAULT_CLIPPER_SCALE = 1e4;
/** Contours thinner than this, in units of the integer grid, are left over from flattening and rounding outlines that overlap. */
const SPECK_UNITS = 50;
const MAX_SCALED_COORD = 1e12;

/** Compute a fixed integer scale factor (`1e4` by default) clamped only to prevent int64 overflow. */
export function computeSafeScale(maxAbsWorldCoord: number): number {
  if (!Number.isFinite(maxAbsWorldCoord) || maxAbsWorldCoord <= 0) {
    return DEFAULT_CLIPPER_SCALE;
  }
  if (maxAbsWorldCoord * DEFAULT_CLIPPER_SCALE <= MAX_SCALED_COORD) {
    return DEFAULT_CLIPPER_SCALE;
  }
  const exponent = Math.floor(Math.log10(MAX_SCALED_COORD / maxAbsWorldCoord));
  return Math.max(1, Math.pow(10, exponent));
}

export function toJoinType(cornerJoin: CornerJoin): JoinType {
  return { round: JoinType.Round, miter: JoinType.Miter, bevel: JoinType.Bevel }[plainLineJoin(cornerJoin)];
}

export function toPath64(pts: readonly Vec2[], scale: number, closed: boolean): Path64 {
  const raw: Path64 = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i]!;
    assertFiniteVec2(pt);
    raw[i] = {
      x: Math.round(pt.x * scale),
      y: Math.round(pt.y * scale),
    };
  }
  // The standalone `stripDuplicates` export is undefined under Bun's dev server.
  return ClipperOffset.stripDuplicates(raw, closed);
}

export function fromPath64(path: Path64, invScale: number): Vec2[] {
  const pts: Vec2[] = new Array(path.length);
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!;
    pts[i] = { x: p.x * invScale, y: p.y * invScale };
  }
  return pts;
}

function ensureCCW(pts: Vec2[]): Vec2[] {
  return signedArea(pts) < 0 ? pts.reverse() : pts;
}

function ensureCW(pts: Vec2[]): Vec2[] {
  return signedArea(pts) > 0 ? pts.reverse() : pts;
}

export function polygonsToPaths64(
  polygons: readonly FabricationPolygon[],
  scale: number,
): Paths64 {
  const paths: Paths64 = [];
  for (const poly of polygons) {
    const outer = toPath64(poly.outer, scale, true);
    if (outer.length >= 3) {
      paths.push(outer);
    }
    for (const hole of poly.holes) {
      const holePath = toPath64(hole, scale, true);
      if (holePath.length >= 3) {
        paths.push(holePath);
      }
    }
  }
  return paths;
}

/** Whether the closed `path` is too thin to be a piece or a hole of its own. */
function isSpeck(path: Path64): boolean {
  let perimeter = 0;
  path.forEach((p, i) => {
    const next = path[(i + 1) % path.length]!;
    perimeter += Math.hypot(next.x - p.x, next.y - p.y);
  });
  return 2 * Math.abs(signedArea(path)) <= SPECK_UNITS * perimeter;
}

function collectPolyTreeNode(
  node: PolyPath64,
  invScale: number,
  out: FabricationPolygon[],
): void {
  for (let i = 0; i < node.count; i++) {
    const outerNode = node.child(i);
    const outerRaw = outerNode.poly;
    if (!outerRaw || outerRaw.length < 3 || isSpeck(outerRaw)) {
      continue;
    }
    const outer = ensureCCW(fromPath64(outerRaw, invScale));
    if (signedArea(outer) <= 1e-12) {
      continue;
    }

    const holes: Vec2[][] = [];
    for (let j = 0; j < outerNode.count; j++) {
      const holeNode = outerNode.child(j);
      const holeRaw = holeNode.poly;
      if (holeRaw && holeRaw.length >= 3 && !isSpeck(holeRaw)) {
        const hole = ensureCW(fromPath64(holeRaw, invScale));
        if (Math.abs(signedArea(hole)) > 1e-12) {
          holes.push(hole);
        }
      }
      if (holeNode.count > 0) {
        collectPolyTreeNode(holeNode, invScale, out);
      }
    }

    out.push({ outer, holes });
  }
}

export function collectTreePaths64(node: PolyPath64, out: Paths64): void {
  for (let i = 0; i < node.count; i++) {
    const child = node.child(i);
    if (child.poly && child.poly.length >= 3) {
      out.push(child.poly);
    }
    if (child.count > 0) {
      collectTreePaths64(child, out);
    }
  }
}

export function polyTreeToFabricationPolygons(
  tree: PolyTree64,
  scale: number,
): FabricationPolygon[] {
  const out: FabricationPolygon[] = [];
  collectPolyTreeNode(tree, 1 / scale, out);
  return out;
}

export function offsetPaths64(
  paths: Paths64,
  delta64: number,
  joinType: JoinType,
  endType: EndType,
  miterLimit: number,
): PolyTree64 {
  const tree = new PolyTree64();
  if (paths.length === 0) {
    return tree;
  }
  const co = new ClipperOffset(miterLimit, 0.0);
  co.addPaths(paths, joinType, endType);
  co.execute(delta64, tree);
  return tree;
}

export function booleanPaths64(
  clipType: ClipType,
  subject: Paths64,
  clip: Paths64 | null,
  fillRule: FillRule = FillRule.NonZero,
): PolyTree64 {
  const tree = new PolyTree64();
  if (subject.length === 0) {
    return tree;
  }
  const c = new Clipper64();
  c.addPaths(subject, PathType.Subject);
  if (clip !== null && clip.length > 0) {
    c.addPaths(clip, PathType.Clip);
  }
  c.execute(clipType, fillRule, tree);
  return tree;
}

export function unionPolygons(
  polygons: readonly FabricationPolygon[],
  scale: number,
): FabricationPolygon[] {
  if (polygons.length === 0) {
    return [];
  }
  const paths = polygonsToPaths64(polygons, scale);
  const tree = booleanPaths64(ClipType.Union, paths, null, FillRule.NonZero);
  return polyTreeToFabricationPolygons(tree, scale);
}

export function collectHairlineLoops(
  polygons: readonly FabricationPolygon[],
): (readonly Vec2[])[] {
  const loops: (readonly Vec2[])[] = [];
  for (const poly of polygons) {
    loops.push(poly.outer);
    for (const hole of poly.holes) {
      loops.push(hole);
    }
  }
  return loops;
}

export function computePolygonsBounds(
  polygonsList: readonly (readonly FabricationPolygon[])[],
): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasPoint = false;

  for (const polygons of polygonsList) {
    for (const poly of polygons) {
      for (const pt of poly.outer) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
        hasPoint = true;
      }
    }
  }

  return hasPoint ? { minX, minY, maxX, maxY } : null;
}
