import {
  cross,
  dist,
  dot,
  isConvexPolygon,
  isSelfIntersectingPolygon,
  len,
  pointInPolygon,
  pointToSegmentDistance,
  segmentSegmentIntersection,
  signedArea,
  sub,
} from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { isCornerStyle, isVertexCornerStyle } from "../curves/params.ts";
import type { CornerStyle, VertexCornerStyle } from "../curves/types.ts";
import {
  isCrossingChirality,
  isEdgeWidthScales,
  isTurnPosition,
  MAX_WIDTH_SCALE,
  MIN_WIDTH_SCALE,
  reverseEdgeWidthScales,
} from "./types.ts";
import type {
  CrossingChirality,
  Edge,
  EdgeQuarter,
  EdgeState,
  EdgeWidthScales,
  Face,
  HalfEdge,
  TurnPosition,
  TurnSide,
  Vertex,
} from "./types.ts";

const ANGLE_EPS = 1e-9;
const TWO_PI = 2 * Math.PI;

function assertFiniteVec2(pos: Vec2, label: string): void {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    throw new Error(`${label} must have finite coordinates`);
  }
}

function edgeAngle(origin: Vertex, dest: Vertex): number {
  const dx = dest.x - origin.x;
  const dy = dest.y - origin.y;
  return Math.atan2(dy === 0 ? 0 : dy, dx === 0 ? 0 : dx);
}

function normalizeAngle0To2Pi(rad: number): number {
  const m = rad % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

function openAngularWedgesOverlap(a0: number, a1: number, b0: number, b1: number): boolean {
  const aLen = normalizeAngle0To2Pi(a1 - a0);
  const bStart = normalizeAngle0To2Pi(b0 - a0);
  const bLen = normalizeAngle0To2Pi(b1 - b0);
  const bEnd = bStart + bLen;
  if (Math.min(aLen, bEnd) > Math.max(0, bStart) + ANGLE_EPS) {
    return true;
  }
  if (Math.min(aLen, bEnd - TWO_PI) > Math.max(0, bStart - TWO_PI) + ANGLE_EPS) {
    return true;
  }
  return false;
}

function polygonCentroid(pts: readonly Vec2[]): Vec2 {
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

function incidentEdgeOverlapsNonIncidentEdge(
  movedPos: Vec2,
  u: Vertex,
  a: Vertex,
  b: Vertex,
): boolean {
  if (u.id === a.id || u.id === b.id) {
    const other = u.id === a.id ? b : a;
    const duPos = sub(movedPos, u);
    const duOther = sub(other, u);
    const lenPos = len(duPos);
    const lenOther = len(duOther);
    return (
      lenPos > 0 &&
      lenOther > 0 &&
      Math.abs(cross(duPos, duOther)) <= ANGLE_EPS * lenPos * lenOther &&
      dot(duPos, duOther) > 0
    );
  }

  if (segmentSegmentIntersection(movedPos, u, a, b) !== null) {
    return true;
  }
  const tol = ANGLE_EPS * Math.max(len(sub(u, movedPos)), len(sub(b, a)));
  return (
    pointToSegmentDistance(a, movedPos, u) <= tol ||
    pointToSegmentDistance(b, movedPos, u) <= tol ||
    pointToSegmentDistance(movedPos, a, b) <= tol ||
    pointToSegmentDistance(u, a, b) <= tol
  );
}

/** Polygon-agnostic Doubly-Connected Edge List (Half-Edge Mesh). */
export class HalfEdgeMesh {
  private readonly vertices = new Map<string, Vertex>();
  private readonly halfEdges = new Map<string, HalfEdge>();
  private readonly edges = new Map<string, Edge>();
  private readonly faces = new Map<string, Face>();
  private readonly outgoingMap = new Map<string, Map<string, string>>();

  private nextVertexCounter = 0;
  private nextHalfEdgeCounter = 0;
  private nextEdgeCounter = 0;
  private nextFaceCounter = 0;

  private allocateId(prefix: string, map: ReadonlyMap<string, unknown>, getNext: () => number): string {
    let id = `${prefix}${getNext()}`;
    while (map.has(id)) {
      id = `${prefix}${getNext()}`;
    }
    return id;
  }

  requireVertex(id: string): Vertex {
    const v = this.vertices.get(id);
    if (!v) {
      throw new Error(`Unknown vertex "${id}"`);
    }
    return v;
  }

  requireHalfEdge(id: string): HalfEdge {
    const he = this.halfEdges.get(id);
    if (!he) {
      throw new Error(`Unknown half-edge "${id}"`);
    }
    return he;
  }

  private requireEdge(id: string): Edge {
    const edge = this.edges.get(id);
    if (!edge) {
      throw new Error(`Unknown edge "${id}"`);
    }
    return edge;
  }

  private requireFace(id: string): Face {
    const face = this.faces.get(id);
    if (!face) {
      throw new Error(`Unknown face "${id}"`);
    }
    return face;
  }

  private findDirectedHalfEdge(originId: string, destId: string): HalfEdge | undefined {
    const heId = this.outgoingMap.get(originId)?.get(destId);
    return heId !== undefined ? this.halfEdges.get(heId) : undefined;
  }

  private registerDirectedHalfEdge(originId: string, destId: string, heId: string): void {
    let destMap = this.outgoingMap.get(originId);
    if (!destMap) {
      destMap = new Map<string, string>();
      this.outgoingMap.set(originId, destMap);
    }
    destMap.set(destId, heId);
  }

  private unregisterDirectedHalfEdge(originId: string, destId: string): void {
    const destMap = this.outgoingMap.get(originId);
    if (!destMap) {
      return;
    }
    destMap.delete(destId);
    if (destMap.size === 0) {
      this.outgoingMap.delete(originId);
    }
  }

  private pruneInvalidVertexCornerStyles(vertexIds: Iterable<string>): void {
    for (const vid of vertexIds) {
      const vertex = this.vertices.get(vid);
      if (vertex && vertex.cornerStyle !== undefined && !this.hasWallCornerAtVertex(vid)) {
        delete vertex.cornerStyle;
      }
    }
  }

  private repairBoundaryPointersAtVertex(vertexId: string): void {
    const origin = this.requireVertex(vertexId);
    const outMap = this.outgoingMap.get(vertexId);
    if (!outMap || outMap.size === 0) {
      origin.incidentEdge = null;
      return;
    }

    const outgoing: { he: HalfEdge; angle: number }[] = [];
    for (const heId of outMap.values()) {
      const he = this.requireHalfEdge(heId);
      const dest = this.getHalfEdgeDest(he.id);
      outgoing.push({ he, angle: edgeAngle(origin, dest) });
    }
    outgoing.sort((a, b) => a.angle - b.angle);

    if (origin.incidentEdge === null || !this.halfEdges.has(origin.incidentEdge)) {
      origin.incidentEdge = outgoing[0]!.he.id;
    }

    const k = outgoing.length;
    for (let i = 0; i < k; i++) {
      const currentOut = outgoing[i]!.he;
      const prevCcwOut = outgoing[(i - 1 + k) % k]!.he;
      const incoming = this.requireHalfEdge(currentOut.twin);
      if (incoming.face === null) {
        incoming.next = prevCcwOut.id;
        prevCcwOut.prev = incoming.id;
      }
    }
  }

  /**
   * Add a vertex at `pos`, optionally merging with the nearest existing vertex
   * within `mergeTolerance` (> 0).
   */
  addVertex(pos: Vec2, mergeTolerance?: number, id?: string): Vertex {
    assertFiniteVec2(pos, "Vertex position");

    if (mergeTolerance !== undefined && (!Number.isFinite(mergeTolerance) || mergeTolerance < 0)) {
      throw new Error("mergeTolerance must be a finite non-negative number");
    }

    const tol = mergeTolerance !== undefined && mergeTolerance > 0 ? mergeTolerance : 0;

    if (id !== undefined) {
      const existing = this.vertices.get(id);
      if (existing) {
        if (dist(pos, existing) <= tol) {
          return existing;
        }
        throw new Error(`Vertex "${id}" already exists with different coordinates`);
      }
    }

    if (tol > 0) {
      let best: Vertex | null = null;
      let bestDist = Infinity;
      for (const v of this.vertices.values()) {
        const d = dist(pos, v);
        if (d <= tol && d < bestDist) {
          best = v;
          bestDist = d;
        }
      }
      if (best) {
        if (id !== undefined) {
          throw new Error(
            `Cannot add vertex "${id}": position is within mergeTolerance (${tol}) of existing vertex "${best.id}"`,
          );
        }
        return best;
      }
    }

    const vertexId = id ?? this.allocateId("v", this.vertices, () => this.nextVertexCounter++);
    const vertex: Vertex = {
      id: vertexId,
      x: pos.x,
      y: pos.y,
      incidentEdge: null,
    };
    this.vertices.set(vertexId, vertex);
    return vertex;
  }

  /**
   * Add a strictly convex, non-self-intersecting polygon face over `vertexIds`.
   * Automatically normalizes winding to counter-clockwise (signedArea > 0).
   */
  addFace(vertexIds: readonly string[], id?: string): Face {
    if (id !== undefined && this.faces.has(id)) {
      throw new Error(`Face "${id}" already exists`);
    }
    if (vertexIds.length < 3) {
      throw new Error("A face requires at least 3 vertices");
    }
    if (new Set(vertexIds).size !== vertexIds.length) {
      throw new Error("Face vertices must be distinct");
    }

    const pts = vertexIds.map((vid) => {
      const v = this.requireVertex(vid);
      assertFiniteVec2(v, `Vertex "${vid}"`);
      return { x: v.x, y: v.y };
    });

    if (isSelfIntersectingPolygon(pts) || !isConvexPolygon(pts)) {
      throw new Error("Face must be a strictly convex, non-self-intersecting polygon");
    }

    const area = signedArea(pts);
    const orderedIds = area < 0 ? [...vertexIds].reverse() : [...vertexIds];
    const n = orderedIds.length;

    // Validate no duplicate/overlapping directed interior half-edges and no overlapping wedges before mutating
    const existingDirected: (HalfEdge | undefined)[] = [];
    for (let i = 0; i < n; i++) {
      const u = orderedIds[i]!;
      const v = orderedIds[(i + 1) % n]!;
      const existing = this.findDirectedHalfEdge(u, v);
      if (existing && existing.face !== null) {
        throw new Error(`Directed interior half-edge ${u} -> ${v} is already occupied by face "${existing.face}"`);
      }
      existingDirected.push(existing);

      const prevId = orderedIds[(i - 1 + n) % n]!;
      const uVert = this.requireVertex(u);
      const newA0 = edgeAngle(uVert, this.requireVertex(v));
      const newA1 = edgeAngle(uVert, this.requireVertex(prevId));
      const outMap = this.outgoingMap.get(u);
      if (outMap) {
        for (const heId of outMap.values()) {
          const he = this.requireHalfEdge(heId);
          if (he.face === null) {
            continue;
          }
          const hePrev = this.requireHalfEdge(he.prev);
          const existA0 = edgeAngle(uVert, this.getHalfEdgeDest(he.id));
          const existA1 = edgeAngle(uVert, this.requireVertex(hePrev.origin));
          if (openAngularWedgesOverlap(existA0, existA1, newA0, newA1)) {
            throw new Error(`New face overlaps existing face "${he.face}" around vertex "${u}"`);
          }
        }
      }
    }

    const faceId = id ?? this.allocateId("f", this.faces, () => this.nextFaceCounter++);
    const faceHalfEdges: HalfEdge[] = [];

    for (let i = 0; i < n; i++) {
      const u = orderedIds[i]!;
      const v = orderedIds[(i + 1) % n]!;
      let he = existingDirected[i];
      if (he) {
        he.face = faceId;
        const edge = this.requireEdge(he.edge);
        if (edge.state !== "wall" || edge.cornerStyle === "arc") {
          delete edge.cornerStyle;
        }
        if (edge.state !== "wall") {
          delete edge.turnPositions;
        }
        this.unlinkEdge(edge.id);
        delete edge.cut;
      } else {
        const heId = this.allocateId("he", this.halfEdges, () => this.nextHalfEdgeCounter++);
        const twinId = this.allocateId("he", this.halfEdges, () => this.nextHalfEdgeCounter++);
        const edgeId = this.allocateId("e", this.edges, () => this.nextEdgeCounter++);

        he = {
          id: heId,
          origin: u,
          twin: twinId,
          next: "",
          prev: "",
          face: faceId,
          edge: edgeId,
        };
        const twin: HalfEdge = {
          id: twinId,
          origin: v,
          twin: heId,
          next: "",
          prev: "",
          face: null,
          edge: edgeId,
        };
        const edge: Edge = {
          id: edgeId,
          halfEdge: heId,
          state: "cross",
        };

        this.halfEdges.set(heId, he);
        this.halfEdges.set(twinId, twin);
        this.edges.set(edgeId, edge);
        this.registerDirectedHalfEdge(u, v, heId);
        this.registerDirectedHalfEdge(v, u, twinId);

        const uVert = this.requireVertex(u);
        if (uVert.incidentEdge === null) {
          uVert.incidentEdge = heId;
        }
        const vVert = this.requireVertex(v);
        if (vVert.incidentEdge === null) {
          vVert.incidentEdge = twinId;
        }
      }
      faceHalfEdges.push(he);
    }

    for (let i = 0; i < n; i++) {
      const cur = faceHalfEdges[i]!;
      const next = faceHalfEdges[(i + 1) % n]!;
      const prev = faceHalfEdges[(i - 1 + n) % n]!;
      cur.next = next.id;
      cur.prev = prev.id;
    }

    const face: Face = {
      id: faceId,
      outerEdge: faceHalfEdges[0]!.id,
    };
    this.faces.set(faceId, face);

    for (const vid of orderedIds) {
      this.repairBoundaryPointersAtVertex(vid);
    }
    this.pruneInvalidVertexCornerStyles(orderedIds);

    return face;
  }

  /**
   * Move vertex `id` to `pos`. Validates that all incident faces remain strictly
   * convex, positive-area (same winding), non-self-intersecting, and do not
   * overlap or intersect any non-incident edges or faces; rolls back on failure.
   */
  moveVertex(id: string, pos: Vec2): void {
    const vertex = this.requireVertex(id);
    assertFiniteVec2(pos, "Vertex position");

    const incidentFaceIds = new Set<string>();
    const incidentEdgeNeighbors = new Map<string, Vertex>();
    for (const he of this.getVertexHalfEdges(id)) {
      if (he.face !== null) {
        incidentFaceIds.add(he.face);
      }
      incidentEdgeNeighbors.set(he.edge, this.getHalfEdgeDest(he.id));
    }

    const oldX = vertex.x;
    const oldY = vertex.y;
    vertex.x = pos.x;
    vertex.y = pos.y;

    try {
      const incidentFaces: {
        pts: Vertex[];
        vertIds: Set<string>;
        centroid: Vec2;
      }[] = [];

      for (const faceId of incidentFaceIds) {
        const pts = this.getFaceVertices(faceId);
        if (signedArea(pts) <= 0 || isSelfIntersectingPolygon(pts) || !isConvexPolygon(pts)) {
          throw new Error(`Moving vertex "${id}" makes incident face "${faceId}" invalid`);
        }
        incidentFaces.push({
          pts,
          vertIds: new Set(pts.map((v) => v.id)),
          centroid: polygonCentroid(pts),
        });
      }

      if (incidentFaceIds.size >= 2) {
        const wedges: { a0: number; a1: number }[] = [];
        for (const he of this.getVertexHalfEdges(id)) {
          if (he.face === null) {
            continue;
          }
          const prev = this.requireHalfEdge(he.prev);
          const a0 = edgeAngle(vertex, this.getHalfEdgeDest(he.id));
          const a1 = edgeAngle(vertex, this.requireVertex(prev.origin));
          for (const w of wedges) {
            if (openAngularWedgesOverlap(w.a0, w.a1, a0, a1)) {
              throw new Error(`Moving vertex "${id}" causes incident faces to overlap`);
            }
          }
          wedges.push({ a0, a1 });
        }
      }

      for (const edge of this.edges.values()) {
        if (incidentEdgeNeighbors.has(edge.id)) {
          continue;
        }
        const [a, b] = this.getEdgeEndpoints(edge.id);
        for (const u of incidentEdgeNeighbors.values()) {
          if (incidentEdgeOverlapsNonIncidentEdge(vertex, u, a, b)) {
            throw new Error(
              `Moving vertex "${id}" causes an incident edge to cross or overlap non-incident edge "${edge.id}"`,
            );
          }
        }
      }

      for (const face of this.faces.values()) {
        if (incidentFaceIds.has(face.id)) {
          continue;
        }
        const nonPts = this.getFaceVertices(face.id);
        if (pointInPolygon(vertex, nonPts)) {
          throw new Error(
            `Moving vertex "${id}" places it inside or on non-incident face "${face.id}"`,
          );
        }
        const nonCentroid = polygonCentroid(nonPts);
        for (const inc of incidentFaces) {
          for (const w of nonPts) {
            if (!inc.vertIds.has(w.id) && pointInPolygon(w, inc.pts)) {
              throw new Error(
                `Moving vertex "${id}" causes an incident face to overlap non-incident face "${face.id}"`,
              );
            }
          }
          if (pointInPolygon(nonCentroid, inc.pts) || pointInPolygon(inc.centroid, nonPts)) {
            throw new Error(
              `Moving vertex "${id}" causes an incident face to overlap non-incident face "${face.id}"`,
            );
          }
        }
      }
    } catch (err) {
      vertex.x = oldX;
      vertex.y = oldY;
      throw err;
    }
  }

  /**
   * Delete `faceId`, clearing its half-edges' face reference, removing edges whose
   * twin faces are both null, pruning isolated vertices, and repairing boundary loops.
   */
  deleteFace(faceId: string): void {
    const faceHalfEdges = this.getFaceHalfEdges(faceId);
    const affectedVertexIds = new Set<string>();

    this.faces.delete(faceId);
    for (const he of faceHalfEdges) {
      affectedVertexIds.add(he.origin);
      he.face = null;
    }

    for (const he of faceHalfEdges) {
      if (!this.edges.has(he.edge)) {
        continue;
      }
      const twin = this.requireHalfEdge(he.twin);
      if (he.face === null && twin.face === null) {
        this.unlinkEdge(he.edge);
        this.edges.delete(he.edge);
        this.halfEdges.delete(he.id);
        this.halfEdges.delete(twin.id);
        this.unregisterDirectedHalfEdge(he.origin, twin.origin);
        this.unregisterDirectedHalfEdge(twin.origin, he.origin);
      } else {
        delete this.requireEdge(he.edge).seam;
        this.writeTurnPosition(he, undefined);
      }
    }

    for (const vid of affectedVertexIds) {
      const outMap = this.outgoingMap.get(vid);
      if (!outMap || outMap.size === 0) {
        this.vertices.delete(vid);
      } else {
        this.repairBoundaryPointersAtVertex(vid);
      }
    }
    this.pruneInvalidVertexCornerStyles(affectedVertexIds);
  }

  getVertex(id: string): Vertex | undefined {
    return this.vertices.get(id);
  }

  getHalfEdge(id: string): HalfEdge | undefined {
    return this.halfEdges.get(id);
  }

  getEdge(id: string): Edge | undefined {
    return this.edges.get(id);
  }

  getFace(id: string): Face | undefined {
    return this.faces.get(id);
  }

  getVertices(): Vertex[] {
    return Array.from(this.vertices.values());
  }

  getHalfEdges(): HalfEdge[] {
    return Array.from(this.halfEdges.values());
  }

  getEdges(): Edge[] {
    return Array.from(this.edges.values());
  }

  getFaces(): Face[] {
    return Array.from(this.faces.values());
  }

  getHalfEdgeDest(heId: string): Vertex {
    const he = this.requireHalfEdge(heId);
    const twin = this.requireHalfEdge(he.twin);
    return this.requireVertex(twin.origin);
  }

  getEdgeEndpoints(edgeId: string): [Vertex, Vertex] {
    const edge = this.requireEdge(edgeId);
    const he = this.requireHalfEdge(edge.halfEdge);
    return [this.requireVertex(he.origin), this.getHalfEdgeDest(he.id)];
  }

  getEdgeMidpoint(edgeId: string): Vec2 {
    const [a, b] = this.getEdgeEndpoints(edgeId);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  getFaceHalfEdges(faceId: string): HalfEdge[] {
    const face = this.requireFace(faceId);
    const result: HalfEdge[] = [];
    const startId = face.outerEdge;
    let curId = startId;
    const limit = this.halfEdges.size + 1;
    for (let i = 0; i < limit; i++) {
      const he = this.requireHalfEdge(curId);
      result.push(he);
      curId = he.next;
      if (curId === startId) {
        return result;
      }
    }
    throw new Error(`Corrupt half-edge loop for face "${faceId}"`);
  }

  getFaceVertices(faceId: string): Vertex[] {
    return this.getFaceHalfEdges(faceId).map((he) => this.requireVertex(he.origin));
  }

  getFaceCentroid(faceId: string): Vec2 {
    return polygonCentroid(this.getFaceVertices(faceId));
  }

  getVertexHalfEdges(vertexId: string): HalfEdge[] {
    const vertex = this.requireVertex(vertexId);
    if (vertex.incidentEdge === null) {
      return [];
    }
    const result: HalfEdge[] = [];
    const startId = vertex.incidentEdge;
    let curId = startId;
    const limit = this.halfEdges.size + 1;
    for (let i = 0; i < limit; i++) {
      const he = this.requireHalfEdge(curId);
      result.push(he);
      const prev = this.requireHalfEdge(he.prev);
      curId = prev.twin;
      if (curId === startId) {
        return result;
      }
    }
    throw new Error(`Corrupt half-edge star around vertex "${vertexId}"`);
  }

  getVertexEdges(vertexId: string): Edge[] {
    return this.getVertexHalfEdges(vertexId).map((he) => this.requireEdge(he.edge));
  }

  isBoundaryEdge(edgeId: string): boolean {
    const edge = this.requireEdge(edgeId);
    const he = this.requireHalfEdge(edge.halfEdge);
    const twin = this.requireHalfEdge(he.twin);
    return he.face === null || twin.face === null;
  }

  getEffectiveEdgeState(edgeId: string): EdgeState {
    const edge = this.requireEdge(edgeId);
    return this.isBoundaryEdge(edgeId) ? "wall" : edge.state;
  }

  setEdgeState(edgeId: string, state: EdgeState): void {
    const edge = this.requireEdge(edgeId);
    if (this.isBoundaryEdge(edgeId)) {
      return;
    }
    edge.state = state;
    if (state !== "cross") {
      delete edge.chirality;
    }
    if (state !== "wall") {
      delete edge.cornerStyle;
      delete edge.turnPositions;
      const [a, b] = this.getEdgeEndpoints(edgeId);
      this.pruneInvalidVertexCornerStyles([a.id, b.id]);
    }
  }

  toggleEdgeState(edgeId: string): EdgeState {
    const edge = this.requireEdge(edgeId);
    if (this.isBoundaryEdge(edgeId)) {
      return "wall";
    }
    this.setEdgeState(edgeId, edge.state === "cross" ? "wall" : "cross");
    return edge.state;
  }

  getEdgeChirality(edgeId: string): CrossingChirality {
    return this.requireEdge(edgeId).chirality ?? "left";
  }

  /** Set crossing chirality on an interior `"cross"` edge (`"left"` omits the optional field). */
  setEdgeChirality(edgeId: string, chirality: CrossingChirality): void {
    const edge = this.requireEdge(edgeId);
    if (!isCrossingChirality(chirality)) {
      throw new Error(`Invalid crossing chirality "${String(chirality)}"`);
    }
    if (this.getEffectiveEdgeState(edgeId) !== "cross") {
      throw new Error(
        `Crossing chirality requires an interior "cross" edge; edge "${edgeId}" is "${this.getEffectiveEdgeState(edgeId)}"`,
      );
    }
    if (chirality === "right") {
      edge.chirality = "right";
    } else {
      delete edge.chirality;
    }
  }

  /** Flip an interior `"cross"` edge between `"left"` and `"right"` and return the new chirality. */
  flipEdgeChirality(edgeId: string): CrossingChirality {
    const next: CrossingChirality = this.getEdgeChirality(edgeId) === "left" ? "right" : "left";
    this.setEdgeChirality(edgeId, next);
    return next;
  }

  isEdgeCut(edgeId: string): boolean {
    return this.requireEdge(edgeId).cut === true && this.isBoundaryEdge(edgeId);
  }

  /** Mark or unmark a boundary edge as a strand cut; setting `cut` on an interior edge throws. */
  setEdgeCut(edgeId: string, cut: boolean): void {
    const edge = this.requireEdge(edgeId);
    if (!cut) {
      this.unlinkEdge(edgeId);
      delete edge.cut;
      return;
    }
    if (!this.isBoundaryEdge(edgeId)) {
      throw new Error(`A strand cut requires a boundary edge; edge "${edgeId}" is interior`);
    }
    edge.cut = true;
    delete edge.cornerStyle;
    delete edge.turnPositions;
    const [a, b] = this.getEdgeEndpoints(edgeId);
    this.pruneInvalidVertexCornerStyles([a.id, b.id]);
  }

  /** Toggle a boundary edge's cut flag and return the new cut state (returns `false` on interior edges). */
  toggleEdgeCut(edgeId: string): boolean {
    if (!this.isBoundaryEdge(edgeId)) {
      return false;
    }
    const next = !this.isEdgeCut(edgeId);
    this.setEdgeCut(edgeId, next);
    return next;
  }

  /** The edge whose free ends are joined to those of cut edge `edgeId`, or null. */
  getLinkedEdge(edgeId: string): string | null {
    return this.requireEdge(edgeId).link ?? null;
  }

  /** Every pair of linked edges, once each. */
  getLinks(): [string, string][] {
    const links: [string, string][] = [];
    const seen = new Set<string>();
    for (const { id, link } of this.edges.values()) {
      if (link !== undefined && !seen.has(link)) {
        seen.add(id);
        links.push([id, link]);
      }
    }
    return links;
  }

  /** Cut two boundary edges and join both free ends of one to those of the other. */
  linkEdges(edgeIdA: string, edgeIdB: string): void {
    if (edgeIdA === edgeIdB) {
      throw new Error(`Edge "${edgeIdA}" cannot be linked to itself`);
    }
    for (const id of [edgeIdA, edgeIdB]) {
      if (!this.isBoundaryEdge(id)) {
        throw new Error(`A strand link requires boundary edges; edge "${id}" is interior`);
      }
      if (this.getLinkedEdge(id) !== null) {
        throw new Error(`Edge "${id}" is already linked`);
      }
    }
    this.setEdgeCut(edgeIdA, true);
    this.setEdgeCut(edgeIdB, true);
    this.requireEdge(edgeIdA).link = edgeIdB;
    this.requireEdge(edgeIdB).link = edgeIdA;
  }

  /** Remove the link at `edgeId`, if any; both edges stay cut. */
  unlinkEdge(edgeId: string): void {
    const edge = this.requireEdge(edgeId);
    if (edge.link !== undefined) {
      delete this.requireEdge(edge.link).link;
      delete edge.link;
    }
  }

  /** The half-edge of boundary edge `edgeId` that has a face. */
  getInnerHalfEdge(edgeId: string): HalfEdge {
    const he = this.requireHalfEdge(this.requireEdge(edgeId).halfEdge);
    return he.face !== null ? he : this.requireHalfEdge(he.twin);
  }

  /** Mark or unmark an interior edge as a welded seam; marking a boundary edge throws. */
  setEdgeSeam(edgeId: string, seam: boolean): void {
    const edge = this.requireEdge(edgeId);
    if (!seam) {
      delete edge.seam;
      return;
    }
    if (this.isBoundaryEdge(edgeId)) {
      throw new Error(`A seam requires an interior edge; edge "${edgeId}" is on the boundary`);
    }
    edge.seam = true;
  }

  getEdgeCornerStyle(edgeId: string): CornerStyle | undefined {
    return this.requireEdge(edgeId).cornerStyle;
  }

  /** Override the global corner style on a boundary edge or interior wall; throws on non-wall edges or interior "arc". */
  setEdgeCornerStyle(edgeId: string, cornerStyle: CornerStyle): void {
    const edge = this.requireEdge(edgeId);
    if (!isCornerStyle(cornerStyle)) {
      throw new Error(`Invalid cornerStyle "${String(cornerStyle)}"`);
    }
    if (this.getEffectiveEdgeState(edgeId) !== "wall") {
      throw new Error(`Corner overrides require a wall edge; edge "${edgeId}" is "${edge.state}"`);
    }
    if (this.isEdgeCut(edgeId)) {
      throw new Error(`Corner overrides cannot be set on cut boundary edge "${edgeId}"`);
    }
    if (cornerStyle === "arc" && !this.isBoundaryEdge(edgeId)) {
      throw new Error(`Corner style "arc" is only allowed on boundary edges; edge "${edgeId}" is interior`);
    }
    edge.cornerStyle = cornerStyle;
  }

  clearEdgeCornerStyle(edgeId: string): void {
    delete this.requireEdge(edgeId).cornerStyle;
  }

  /** Scales in the order of `getEdgeEndpoints(edgeId)`. */
  getEdgeWidthScales(edgeId: string): EdgeWidthScales | undefined {
    return this.requireEdge(edgeId).widthScales;
  }

  /** Set the width scales of an edge, listed from its endpoint `fromVertexId`; `undefined` or all 1 clears them. */
  setEdgeWidthScales(
    edgeId: string,
    scales: EdgeWidthScales | undefined,
    fromVertexId: string = this.getEdgeEndpoints(edgeId)[0].id,
  ): void {
    const edge = this.requireEdge(edgeId);
    if (scales !== undefined && !isEdgeWidthScales(scales)) {
      throw new Error(
        `Edge width scales must be four numbers in [${MIN_WIDTH_SCALE}, ${MAX_WIDTH_SCALE}], received ${String(scales)}`,
      );
    }
    if (scales === undefined || scales.every((s) => s === 1)) {
      delete edge.widthScales;
    } else {
      edge.widthScales = fromVertexId === this.getEdgeEndpoints(edgeId)[0].id ? scales : reverseEdgeWidthScales(scales);
    }
  }

  /** The moved turn on the side of `halfEdgeId`, or `undefined` when it is at its rest position. */
  getTurnPosition(halfEdgeId: string): TurnPosition | undefined {
    const he = this.requireHalfEdge(halfEdgeId);
    return this.requireEdge(he.edge).turnPositions?.[this.turnSideOf(he)];
  }

  /** Move the turn on the side of `halfEdgeId`, or reset it with `undefined`; throws unless that side is an uncut wall with a face. */
  setTurnPosition(halfEdgeId: string, position: TurnPosition | undefined): void {
    const he = this.requireHalfEdge(halfEdgeId);
    if (position === undefined) {
      this.writeTurnPosition(he, undefined);
      return;
    }
    if (!isTurnPosition(position)) {
      throw new Error(`A turn position needs finite "along" and "inward" numbers, received ${JSON.stringify(position)}`);
    }
    if (he.face === null) {
      throw new Error(`A turn position requires a side with a face; half-edge "${halfEdgeId}" has none`);
    }
    if (this.getEffectiveEdgeState(he.edge) !== "wall") {
      throw new Error(`Turn positions require a wall edge; edge "${he.edge}" is "${this.requireEdge(he.edge).state}"`);
    }
    if (this.isEdgeCut(he.edge)) {
      throw new Error(`Turn positions cannot be set on cut boundary edge "${he.edge}"`);
    }
    this.writeTurnPosition(he, { along: position.along, inward: position.inward });
  }

  clearEdgeTurnPositions(edgeId: string): void {
    delete this.requireEdge(edgeId).turnPositions;
  }

  private turnSideOf(he: HalfEdge): TurnSide {
    return this.requireEdge(he.edge).halfEdge === he.id ? "left" : "right";
  }

  private writeTurnPosition(he: HalfEdge, position: TurnPosition | undefined): void {
    const edge = this.requireEdge(he.edge);
    const next = { ...edge.turnPositions, [this.turnSideOf(he)]: position };
    if (next.left === undefined && next.right === undefined) {
      delete edge.turnPositions;
    } else {
      edge.turnPositions = next;
    }
  }

  /** The quarter of its edge on the side of `halfEdgeId`, near its destination (`dir` 1) or its origin (-1). */
  getEdgeQuarter(halfEdgeId: string, dir: 1 | -1): EdgeQuarter {
    const he = this.requireHalfEdge(halfEdgeId);
    if (this.requireEdge(he.edge).halfEdge === he.id) {
      return dir === 1 ? 1 : 0;
    }
    return dir === 1 ? 2 : 3;
  }

  /** True when `vertexId` participates in at least one face-local `wall -> wall` corner. */
  hasWallCornerAtVertex(vertexId: string): boolean {
    this.requireVertex(vertexId);
    for (const he of this.getVertexHalfEdges(vertexId)) {
      if (he.face === null) {
        continue;
      }
      const prev = this.requireHalfEdge(he.prev);
      if (
        this.getEffectiveEdgeState(he.edge) === "wall" &&
        this.getEffectiveEdgeState(prev.edge) === "wall" &&
        !this.isEdgeCut(he.edge) &&
        !this.isEdgeCut(prev.edge)
      ) {
        return true;
      }
    }
    return false;
  }

  getVertexCornerStyle(vertexId: string): VertexCornerStyle | undefined {
    return this.requireVertex(vertexId).cornerStyle;
  }

  /** Override the vertex corner style at a vertex with at least one `wall -> wall` corner. */
  setVertexCornerStyle(vertexId: string, cornerStyle: VertexCornerStyle): void {
    const vertex = this.requireVertex(vertexId);
    if (!isVertexCornerStyle(cornerStyle)) {
      throw new Error(`Invalid vertex cornerStyle "${String(cornerStyle)}"`);
    }
    if (!this.hasWallCornerAtVertex(vertexId)) {
      throw new Error(`Vertex corner overrides require a wall->wall corner at vertex "${vertexId}"`);
    }
    vertex.cornerStyle = cornerStyle;
  }

  clearVertexCornerStyle(vertexId: string): void {
    delete this.requireVertex(vertexId).cornerStyle;
  }

  findHalfEdgeBetween(fromVertexId: string, toVertexId: string): HalfEdge | null {
    return this.findDirectedHalfEdge(fromVertexId, toVertexId) ?? null;
  }

  findEdgeBetween(v0: string, v1: string): Edge | null {
    const he = this.findDirectedHalfEdge(v0, v1) ?? this.findDirectedHalfEdge(v1, v0);
    return he ? this.requireEdge(he.edge) : null;
  }

  findNearestEdge(point: Vec2, maxDistance?: number): { edge: Edge; distance: number } | null {
    assertFiniteVec2(point, "Query point");
    if (maxDistance !== undefined && (!Number.isFinite(maxDistance) || maxDistance < 0)) {
      throw new Error("maxDistance must be a finite non-negative number");
    }

    let bestEdge: Edge | null = null;
    let bestDistance = Infinity;
    for (const edge of this.edges.values()) {
      const [a, b] = this.getEdgeEndpoints(edge.id);
      const d = pointToSegmentDistance(point, a, b);
      if (d < bestDistance) {
        bestDistance = d;
        bestEdge = edge;
      }
    }

    if (!bestEdge) {
      return null;
    }
    if (maxDistance !== undefined && bestDistance > maxDistance) {
      return null;
    }
    return { edge: bestEdge, distance: bestDistance };
  }
}
