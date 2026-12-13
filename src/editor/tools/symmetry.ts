import { cosSinDeg, dist, meshToProjectData, projectDataToMesh } from "../../core/index.ts";
import type { EdgeQuarter, HalfEdgeMesh, PassQuarter, StrandPass, Vec2, Vertex } from "../../core/index.ts";
import { validateCandidateFace } from "./validateFace.ts";
import type { CandidateFacePoint } from "./validateFace.ts";

export type SymmetryMode = "off" | "d1" | "d2" | "cn" | "dn";

export interface SymmetryConfig {
  readonly mode: SymmetryMode;
  /** Rotation order `n` for `cn` / `dn`, in `2..16`. */
  readonly order: number;
  readonly origin: Vec2;
  /** Angle of the first mirror axis (or rotation ray), in degrees. */
  readonly angleDeg: number;
}

export interface SymmetryTransform {
  readonly kind: "identity" | "rotation" | "reflection";
  apply(p: Vec2): Vec2;
}

export interface SymmetryAxes {
  readonly mirrorAnglesDeg: readonly number[];
  readonly rayAnglesDeg: readonly number[];
  /** Rotation center that vertices are pinned to, or `null` when the mode has no rotations. */
  readonly center: Vec2 | null;
}

export const SYMMETRY_MODES: readonly SymmetryMode[] = ["off", "d1", "d2", "cn", "dn"];
export const MIN_SYMMETRY_ORDER = 2;
export const MAX_SYMMETRY_ORDER = 16;

export const DEFAULT_SYMMETRY_CONFIG: SymmetryConfig = {
  mode: "off",
  order: 6,
  origin: { x: 0, y: 0 },
  angleDeg: 0,
};

/** Merge a partial config with defaults, clamping `order` to `2..16`; throws on unknown modes or non-finite numbers. */
export function resolveSymmetryConfig(partial?: Partial<SymmetryConfig>): SymmetryConfig {
  const mode = partial?.mode ?? DEFAULT_SYMMETRY_CONFIG.mode;
  if (!SYMMETRY_MODES.includes(mode)) {
    throw new Error(`symmetry mode must be one of ${SYMMETRY_MODES.join(", ")}, received ${String(mode)}`);
  }
  const order = partial?.order ?? DEFAULT_SYMMETRY_CONFIG.order;
  if (typeof order !== "number" || !Number.isFinite(order)) {
    throw new Error(`symmetry order must be a finite number, received ${String(order)}`);
  }
  const origin = partial?.origin ?? DEFAULT_SYMMETRY_CONFIG.origin;
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) {
    throw new Error("symmetry origin must have finite coordinates");
  }
  const angleDeg = partial?.angleDeg ?? DEFAULT_SYMMETRY_CONFIG.angleDeg;
  if (typeof angleDeg !== "number" || !Number.isFinite(angleDeg)) {
    throw new Error(`symmetry angleDeg must be a finite number, received ${String(angleDeg)}`);
  }
  return {
    mode,
    order: Math.min(MAX_SYMMETRY_ORDER, Math.max(MIN_SYMMETRY_ORDER, Math.round(order))),
    origin: { x: origin.x, y: origin.y },
    angleDeg,
  };
}

function linearTransform(
  kind: SymmetryTransform["kind"],
  origin: Vec2,
  m: readonly [number, number, number, number],
): SymmetryTransform {
  const [a, b, c, d] = m;
  return {
    kind,
    apply: (p) => {
      const x = p.x - origin.x;
      const y = p.y - origin.y;
      return { x: origin.x + a * x + b * y, y: origin.y + c * x + d * y };
    },
  };
}

function rotation(origin: Vec2, deg: number): SymmetryTransform {
  if (deg === 0) {
    return { kind: "identity", apply: (p) => ({ x: p.x, y: p.y }) };
  }
  const [c, s] = cosSinDeg(deg);
  return linearTransform("rotation", origin, [c, -s, s, c]);
}

function reflection(origin: Vec2, axisDeg: number): SymmetryTransform {
  const [c, s] = cosSinDeg(2 * axisDeg);
  return linearTransform("reflection", origin, [c, s, s, -c]);
}

/** Mirror axis and rotation ray angles of the configured group, for overlays and constraints. */
export function getSymmetryAxes(config: SymmetryConfig): SymmetryAxes {
  const { mode, order: n, angleDeg: a, origin } = config;
  switch (mode) {
    case "off":
      return { mirrorAnglesDeg: [], rayAnglesDeg: [], center: null };
    case "d1":
      return { mirrorAnglesDeg: [a], rayAnglesDeg: [], center: null };
    case "d2":
      return { mirrorAnglesDeg: [a, a + 90], rayAnglesDeg: [], center: origin };
    case "cn":
      return { mirrorAnglesDeg: [], rayAnglesDeg: range(n).map((k) => a + (k * 360) / n), center: origin };
    case "dn":
      return { mirrorAnglesDeg: range(n).map((k) => a + (k * 180) / n), rayAnglesDeg: [], center: origin };
  }
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, k) => k);
}

/** All group elements of `config`, identity first. */
export function getSymmetryTransforms(config: SymmetryConfig): SymmetryTransform[] {
  const { mode, order: n, origin } = config;
  const axes = getSymmetryAxes(config);
  const identity = rotation(origin, 0);
  switch (mode) {
    case "off":
      return [identity];
    case "d1":
      return [identity, ...axes.mirrorAnglesDeg.map((deg) => reflection(origin, deg))];
    case "d2":
      return [identity, ...axes.mirrorAnglesDeg.map((deg) => reflection(origin, deg)), rotation(origin, 180)];
    case "cn":
      return range(n).map((k) => rotation(origin, (k * 360) / n));
    case "dn":
      return [
        ...range(n).map((k) => rotation(origin, (k * 360) / n)),
        ...axes.mirrorAnglesDeg.map((deg) => reflection(origin, deg)),
      ];
  }
}

function projectOntoAxis(origin: Vec2, axisDeg: number, p: Vec2): Vec2 {
  const [c, s] = cosSinDeg(axisDeg);
  const t = (p.x - origin.x) * c + (p.y - origin.y) * s;
  return { x: origin.x + t * c, y: origin.y + t * s };
}

/** Snap `p` onto the rotation center or the nearest mirror axis when within `tolerance`. */
export function snapToSymmetryElements(config: SymmetryConfig, p: Vec2, tolerance: number): Vec2 {
  const axes = getSymmetryAxes(config);
  if (axes.center !== null && dist(p, axes.center) <= tolerance) {
    return { x: axes.center.x, y: axes.center.y };
  }
  let best: Vec2 | null = null;
  let bestDist = tolerance;
  for (const deg of axes.mirrorAnglesDeg) {
    const q = projectOntoAxis(config.origin, deg, p);
    const d = dist(p, q);
    if (d <= bestDist) {
      bestDist = d;
      best = q;
    }
  }
  return best ?? p;
}

/**
 * Constrain a dragged vertex: one starting on the rotation center stays pinned there,
 * one starting on a mirror axis slides along that axis, any other moves freely.
 */
export function constrainSymmetricPosition(
  config: SymmetryConfig,
  originalPos: Vec2,
  proposedPos: Vec2,
  tolerance: number,
): Vec2 {
  const axes = getSymmetryAxes(config);
  if (axes.center !== null && dist(originalPos, axes.center) <= tolerance) {
    return { x: axes.center.x, y: axes.center.y };
  }
  for (const deg of axes.mirrorAnglesDeg) {
    if (dist(originalPos, projectOntoAxis(config.origin, deg, originalPos)) <= tolerance) {
      return projectOntoAxis(config.origin, deg, proposedPos);
    }
  }
  return proposedPos;
}

function findVertexNear(mesh: HalfEdgeMesh, p: Vec2, tolerance: number): Vertex | null {
  let best: Vertex | null = null;
  let bestDist = tolerance;
  for (const v of mesh.getVertices()) {
    const d = dist(v, p);
    if (d <= bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

function findFaceWithVertices(mesh: HalfEdgeMesh, vertexIds: readonly string[]): string | null {
  const wanted = new Set(vertexIds);
  for (const face of mesh.getFaces()) {
    const ids = mesh.getFaceVertices(face.id).map((v) => v.id);
    if (ids.length === wanted.size && ids.every((id) => wanted.has(id))) {
      return face.id;
    }
  }
  return null;
}

function allocateId(prefix: string, taken: (id: string) => boolean, start: number): string {
  let n = start;
  while (taken(`${prefix}${n}`)) {
    n += 1;
  }
  return `${prefix}${n}`;
}

export type SymmetricFacesResult =
  | { readonly ok: true; readonly faceIds: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** Weld distance used when vertex snap is off: only coincident points are merged. */
export const EXACT_WELD_TOLERANCE = 1e-6;

/**
 * Add `polygon` and its symmetric copies atomically: points snap onto axes/center within `tolerance`
 * and weld onto vertices within `weldTolerance`, copies matching an existing face are skipped, and
 * one invalid copy rejects them all.
 */
export function addSymmetricFaces(
  mesh: HalfEdgeMesh,
  polygon: readonly Vec2[],
  config: SymmetryConfig,
  tolerance: number,
  weldTolerance: number = tolerance,
): SymmetricFacesResult {
  const base = polygon.map((p) => snapToSymmetryElements(config, p, tolerance));
  const work = projectDataToMesh(meshToProjectData(mesh));
  const newVertices: Array<{ id: string; pos: Vec2 }> = [];
  const newFaces: Array<{ id: string; vertexIds: string[] }> = [];
  const taken = (id: string): boolean => work.getVertex(id) !== undefined;
  const faceTaken = (id: string): boolean => work.getFace(id) !== undefined;

  for (const transform of getSymmetryTransforms(config)) {
    const image = base.map((p) => transform.apply(p));
    const points: CandidateFacePoint[] = image.map((p) => {
      const hit = findVertexNear(work, p, weldTolerance);
      return hit ? { position: { x: hit.x, y: hit.y }, snappedVertexId: hit.id } : { position: p, snappedVertexId: null };
    });

    if (points.every((pt) => pt.snappedVertexId !== null)) {
      const existing = findFaceWithVertices(work, points.map((pt) => pt.snappedVertexId!));
      if (existing !== null) {
        continue;
      }
    }

    const validation = validateCandidateFace(work, points);
    if (!validation.valid) {
      return { ok: false, error: validation.reason };
    }

    const vertexIds = points.map((pt) => {
      if (pt.snappedVertexId !== null) {
        return pt.snappedVertexId;
      }
      const id = allocateId("v", taken, work.getVertices().length);
      work.addVertex(pt.position, 0, id);
      newVertices.push({ id, pos: pt.position });
      return id;
    });
    const faceId = allocateId("f", faceTaken, work.getFaces().length);
    work.addFace(vertexIds, faceId);
    newFaces.push({ id: faceId, vertexIds });
  }

  for (const v of newVertices) {
    mesh.addVertex(v.pos, 0, v.id);
  }
  for (const f of newFaces) {
    mesh.addFace(f.vertexIds, f.id);
  }
  return { ok: true, faceIds: newFaces.map((f) => f.id) };
}

/** The vertices at the images of `from` and `to`, in that order; null unless there are two different ones. */
function findEndImages(
  mesh: HalfEdgeMesh,
  from: Vec2,
  to: Vec2,
  transform: SymmetryTransform,
  tolerance: number,
): readonly [Vertex, Vertex] | null {
  const a = findVertexNear(mesh, transform.apply(from), tolerance);
  const b = findVertexNear(mesh, transform.apply(to), tolerance);
  return a === null || b === null || a.id === b.id ? null : [a, b];
}

/** The edge at the image of `edgeId`, and whether its ends are the other way round there. */
function findOrientedEdgeImage(
  mesh: HalfEdgeMesh,
  edgeId: string,
  transform: SymmetryTransform,
  tolerance: number,
): { readonly edgeId: string; readonly isTurned: boolean } | null {
  const ends = findEndImages(mesh, ...mesh.getEdgeEndpoints(edgeId), transform, tolerance);
  const image = ends && mesh.findEdgeBetween(ends[0].id, ends[1].id);
  return image ? { edgeId: image.id, isTurned: ends![0].id !== mesh.getEdgeEndpoints(image.id)[0].id } : null;
}

function findEdgeImage(
  mesh: HalfEdgeMesh,
  edgeId: string,
  transform: SymmetryTransform,
  tolerance: number,
): string | null {
  return findOrientedEdgeImage(mesh, edgeId, transform, tolerance)?.edgeId ?? null;
}

/** `edgeId` followed by the distinct edges at its symmetric images; images without a matching edge are skipped. */
export function findSymmetricEdges(
  mesh: HalfEdgeMesh,
  edgeId: string,
  config: SymmetryConfig,
  tolerance: number,
): string[] {
  const result: string[] = [edgeId];
  for (const transform of getSymmetryTransforms(config)) {
    const image = findEdgeImage(mesh, edgeId, transform, tolerance);
    if (image !== null && !result.includes(image)) {
      result.push(image);
    }
  }
  return result;
}

/** `pair` followed by its symmetric images, each under one transform; images missing an edge are skipped. */
export function findSymmetricEdgePairs(
  mesh: HalfEdgeMesh,
  pair: readonly [string, string],
  config: SymmetryConfig,
  tolerance: number,
): (readonly [string, string])[] {
  const result = [pair];
  for (const transform of getSymmetryTransforms(config)) {
    const a = findEdgeImage(mesh, pair[0], transform, tolerance);
    const b = findEdgeImage(mesh, pair[1], transform, tolerance);
    if (a !== null && b !== null) {
      result.push([a, b]);
    }
  }
  return result;
}

function findQuarterImage(
  mesh: HalfEdgeMesh,
  { edgeId, quarter }: PassQuarter,
  transform: SymmetryTransform,
  tolerance: number,
): PassQuarter | null {
  const image = findOrientedEdgeImage(mesh, edgeId, transform, tolerance);
  if (image === null) {
    return null;
  }
  // Turning an edge round swaps both its ends and its sides (0-3, 1-2); a reflection swaps the sides alone (0-2, 1-3).
  const swaps = (image.isTurned ? 3 : 0) ^ (transform.kind === "reflection" ? 2 : 0);
  return { edgeId: image.edgeId, quarter: (quarter ^ swaps) as EdgeQuarter };
}

/** `pass` and the matching strand's pass under every symmetry; those missing an edge are skipped. */
export function findSymmetricPasses(
  mesh: HalfEdgeMesh,
  pass: StrandPass,
  config: SymmetryConfig,
  tolerance: number,
): StrandPass[] {
  return getSymmetryTransforms(config).flatMap((transform) => {
    const image = pass.map((part) => findQuarterImage(mesh, part, transform, tolerance));
    return image.every((part) => part !== null) ? [image] : [];
  });
}

/** A turn matching another under a symmetry; a mirrored one has its distance along the edge negated. */
export interface SymmetricTurn {
  readonly halfEdgeId: string;
  readonly isMirrored: boolean;
}

/** The turn on the side of `halfEdgeId`, then its distinct symmetric images; `isOnAxis` when it mirrors onto itself. */
export function findSymmetricTurns(
  mesh: HalfEdgeMesh,
  halfEdgeId: string,
  config: SymmetryConfig,
  tolerance: number,
): { readonly turns: readonly SymmetricTurn[]; readonly isOnAxis: boolean } {
  const from = mesh.requireVertex(mesh.requireHalfEdge(halfEdgeId).origin);
  const to = mesh.getHalfEdgeDest(halfEdgeId);
  const turns: SymmetricTurn[] = [{ halfEdgeId, isMirrored: false }];
  let isOnAxis = false;
  for (const transform of getSymmetryTransforms(config)) {
    const ends = findEndImages(mesh, from, to, transform, tolerance);
    if (ends === null) {
      continue;
    }
    // A reflection turns the face over, so the image of the turn is on the half-edge running the other way.
    const isMirrored = transform.kind === "reflection";
    const [a, b] = isMirrored ? [ends[1], ends[0]] : ends;
    const image = mesh.findHalfEdgeBetween(a.id, b.id);
    if (image === null || image.face === null) {
      continue;
    }
    if (image.id === halfEdgeId) {
      isOnAxis ||= isMirrored;
    } else if (!turns.some((turn) => turn.halfEdgeId === image.id)) {
      turns.push({ halfEdgeId: image.id, isMirrored });
    }
  }
  return { turns, isOnAxis };
}

/**
 * Symmetric interior `"cross"` partners of `edgeId` across all transforms in `config`.
 * Crossing chirality is preserved across all symmetry partners (both rotations and reflections)
 * so alternating Celtic symmetry stays consistent under `D1`/`D2`/`Cn`/`Dn`.
 */
export function findSymmetricCrossEdges(
  mesh: HalfEdgeMesh,
  edgeId: string,
  config: SymmetryConfig,
  tolerance: number,
): string[] {
  return findSymmetricEdges(mesh, edgeId, config, tolerance).filter(
    (id) => mesh.getEffectiveEdgeState(id) === "cross",
  );
}

/** `vertexId` followed by the distinct vertices at its symmetric images; missing images are skipped. */
export function findSymmetricVertices(
  mesh: HalfEdgeMesh,
  vertexId: string,
  config: SymmetryConfig,
  tolerance: number,
): string[] {
  const vertex = mesh.requireVertex(vertexId);
  const result: string[] = [vertexId];
  for (const transform of getSymmetryTransforms(config)) {
    const hit = findVertexNear(mesh, transform.apply(vertex), tolerance);
    if (hit !== null && !result.includes(hit.id)) {
      result.push(hit.id);
    }
  }
  return result;
}

/** `faceId` followed by the distinct faces at its symmetric images; missing images are skipped. */
export function findSymmetricFaces(
  mesh: HalfEdgeMesh,
  faceId: string,
  config: SymmetryConfig,
  tolerance: number,
): string[] {
  const verts = mesh.getFaceVertices(faceId);
  const result: string[] = [faceId];
  for (const transform of getSymmetryTransforms(config)) {
    const ids: string[] = [];
    for (const v of verts) {
      const hit = findVertexNear(mesh, transform.apply(v), tolerance);
      if (hit === null) {
        break;
      }
      ids.push(hit.id);
    }
    if (ids.length !== verts.length) {
      continue;
    }
    const match = findFaceWithVertices(mesh, ids);
    if (match !== null && !result.includes(match)) {
      result.push(match);
    }
  }
  return result;
}

/**
 * Target positions for dragging `vertexId` to `proposedPos`: the dragged vertex (constrained on
 * axes and the center) plus every partner found at a symmetric image of its start position.
 */
export function computeSymmetricVertexMoves(
  mesh: HalfEdgeMesh,
  vertexId: string,
  proposedPos: Vec2,
  config: SymmetryConfig,
  tolerance: number,
): Map<string, Vec2> {
  const vertex = mesh.requireVertex(vertexId);
  const start: Vec2 = { x: vertex.x, y: vertex.y };
  const target = constrainSymmetricPosition(config, start, proposedPos, tolerance);
  const moves = new Map<string, Vec2>([[vertexId, target]]);
  for (const transform of getSymmetryTransforms(config)) {
    const partner = findVertexNear(mesh, transform.apply(start), tolerance);
    if (partner !== null && !moves.has(partner.id)) {
      moves.set(partner.id, transform.apply(target));
    }
  }
  return moves;
}
