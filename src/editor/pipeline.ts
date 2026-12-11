import {
  DEFAULT_RIBBON_PARAMS,
  buildKnotGeometry,
  cubicBezierBounds,
  dist,
  evalCubicBezier,
  generateMatrixMesh,
  meshToProjectData,
  pointToSegmentDistance,
  projectDataToMesh,
  solveKnot,
} from "../core/index.ts";
import type {
  BoundingBox,
  CornerStyle,
  EdgeState,
  HalfEdgeMesh,
  KnotGeometry,
  KnotTopology,
  ProjectCornerOverride,
  ProjectData,
  ProjectEdgeState,
  ProjectVertex,
  RibbonParams,
  StrandCurve,
  Vec2,
} from "../core/index.ts";
import { normalizeZero } from "./transientStore.ts";

const CURVE_SUBDIVISIONS = 12;
const VALID_EDGE_STATES: ReadonlySet<EdgeState> = new Set(["cross", "wall", "straight"]);

export interface StrandPolyline {
  readonly strandId: string;
  readonly points: readonly Vec2[];
  readonly bounds: BoundingBox;
}

export interface DerivedKnotState {
  readonly project: ProjectData;
  readonly mesh: HalfEdgeMesh;
  readonly topology: KnotTopology;
  readonly geometry: KnotGeometry;
  readonly strandPolylines: readonly StrandPolyline[];
  readonly bounds: BoundingBox | null;
  readonly meshVersion: number;
  readonly topologyVersion: number;
  readonly geometryVersion: number;
}

/** Create the initial centered 3x4 Matrix project (1 continuous strand). */
export function createInitialProject(): ProjectData {
  const mesh = generateMatrixMesh({
    rows: 3,
    cols: 4,
    width: 400,
    height: 300,
    margin: 0,
    origin: { x: -200, y: -150 },
  });
  return meshToProjectData(mesh, DEFAULT_RIBBON_PARAMS, {
    kind: "matrix",
    options: { rows: 3, cols: 4, width: 400, height: 300 },
  });
}

function mergeBounds(a: BoundingBox | null, b: BoundingBox): BoundingBox {
  if (!a) {
    return b;
  }
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function flattenStrandCurve(strand: StrandCurve): StrandPolyline {
  const points: Vec2[] = [];
  let bounds: BoundingBox | null = null;

  for (let i = 0; i < strand.segments.length; i++) {
    const seg = strand.segments[i]!;
    bounds = mergeBounds(bounds, cubicBezierBounds(seg));
    if (i === 0) {
      points.push(evalCubicBezier(seg, 0));
    }
    for (let step = 1; step <= CURVE_SUBDIVISIONS; step++) {
      points.push(evalCubicBezier(seg, step / CURVE_SUBDIVISIONS));
    }
  }

  return {
    strandId: strand.strandId,
    points,
    bounds: bounds ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
}

function buildPolylinesAndBounds(geometry: KnotGeometry): {
  strandPolylines: readonly StrandPolyline[];
  bounds: BoundingBox | null;
} {
  const strandPolylines: StrandPolyline[] = [];
  let overallBounds: BoundingBox | null = null;

  for (const strand of geometry.strands) {
    const poly = flattenStrandCurve(strand);
    strandPolylines.push(poly);
    if (strand.segments.length > 0) {
      overallBounds = mergeBounds(overallBounds, poly.bounds);
    }
  }

  return { strandPolylines, bounds: overallBounds };
}

function hasSameStructure(a: ProjectData, b: ProjectData): boolean {
  if (a.vertices !== b.vertices) {
    if (a.vertices.length !== b.vertices.length) {
      return false;
    }
    for (let i = 0; i < a.vertices.length; i++) {
      if (a.vertices[i]!.id !== b.vertices[i]!.id) {
        return false;
      }
    }
  }

  if (a.faces !== b.faces) {
    if (a.faces.length !== b.faces.length) {
      return false;
    }
    for (let i = 0; i < a.faces.length; i++) {
      const fa = a.faces[i]!;
      const fb = b.faces[i]!;
      if (fa.id !== fb.id || fa.vertexIds.length !== fb.vertexIds.length) {
        return false;
      }
      for (let j = 0; j < fa.vertexIds.length; j++) {
        if (fa.vertexIds[j] !== fb.vertexIds[j]) {
          return false;
        }
      }
    }
  }

  return true;
}

function hasSameRibbon(a: RibbonParams, b: RibbonParams): boolean {
  if (a === b) {
    return true;
  }
  return (
    a.ribbonWidth === b.ribbonWidth &&
    a.crossingGap === b.crossingGap &&
    a.weaveAngleDeg === b.weaveAngleDeg &&
    a.tension === b.tension &&
    a.cornerStyle === b.cornerStyle
  );
}

function resolveDesiredEdgeStates(
  mesh: HalfEdgeMesh,
  edgeStates: readonly ProjectEdgeState[],
): Map<string, EdgeState> {
  const desired = new Map<string, EdgeState>();
  for (let i = 0; i < edgeStates.length; i++) {
    const entry = edgeStates[i]!;
    const [vA, vB] = entry.vertices;
    if (vA === vB) {
      throw new Error(`edgeStates[${i}].vertices must reference two distinct vertices`);
    }
    const edge = mesh.findEdgeBetween(vA, vB);
    if (!edge) {
      throw new Error(`edgeStates entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    if (mesh.isBoundaryEdge(edge.id)) {
      throw new Error(`edgeStates entry cannot target boundary edge [${vA}, ${vB}]`);
    }
    if (desired.has(edge.id)) {
      throw new Error(`Duplicate edgeStates entry for vertex pair [${vA}, ${vB}]`);
    }
    if (!VALID_EDGE_STATES.has(entry.state)) {
      throw new Error(`Invalid edge state "${String(entry.state)}" at edgeStates[${i}]`);
    }
    desired.set(edge.id, entry.state);
  }
  return desired;
}

function resolveDesiredCornerOverrides(
  mesh: HalfEdgeMesh,
  overrides: readonly ProjectCornerOverride[],
): Map<string, CornerStyle> {
  const desired = new Map<string, CornerStyle>();
  for (const entry of overrides) {
    const [vA, vB] = entry.vertices;
    const edge = mesh.findEdgeBetween(vA, vB);
    if (!edge) {
      throw new Error(`cornerOverrides entry references non-existent mesh edge [${vA}, ${vB}]`);
    }
    if (desired.has(edge.id)) {
      throw new Error(`Duplicate cornerOverrides entry for vertex pair [${vA}, ${vB}]`);
    }
    desired.set(edge.id, entry.cornerStyle);
  }
  return desired;
}

function cornerOverridesNeedUpdate(
  mesh: HalfEdgeMesh,
  desired: ReadonlyMap<string, CornerStyle>,
): boolean {
  for (const edge of mesh.getEdges()) {
    if (mesh.getEdgeCornerStyle(edge.id) !== desired.get(edge.id)) {
      return true;
    }
  }
  return false;
}

function collectCoordUpdates(
  mesh: HalfEdgeMesh,
  vertices: readonly ProjectVertex[],
): Array<{ id: string; nextX: number; nextY: number; prevX: number; prevY: number }> {
  const updates: Array<{
    id: string;
    nextX: number;
    nextY: number;
    prevX: number;
    prevY: number;
  }> = [];

  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]!;
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) {
      throw new Error(`vertices[${i}] (${v.id}) must have finite coordinates`);
    }
    const nextX = normalizeZero(v.x);
    const nextY = normalizeZero(v.y);
    const meshVertex = mesh.requireVertex(v.id);
    if (meshVertex.x !== nextX || meshVertex.y !== nextY) {
      updates.push({
        id: v.id,
        nextX,
        nextY,
        prevX: meshVertex.x,
        prevY: meshVertex.y,
      });
    }
  }

  return updates;
}

function edgeStatesNeedUpdate(
  mesh: HalfEdgeMesh,
  desired: ReadonlyMap<string, EdgeState>,
): boolean {
  for (const edge of mesh.getEdges()) {
    if (mesh.isBoundaryEdge(edge.id)) {
      continue;
    }
    const nextState = desired.get(edge.id) ?? "cross";
    if (edge.state !== nextState) {
      return true;
    }
  }
  return false;
}

function refreshCrossingMidpoints(
  mesh: HalfEdgeMesh,
  topology: KnotTopology,
): KnotTopology {
  if (topology.crossings.length === 0) {
    return topology;
  }
  return {
    ...topology,
    crossings: topology.crossings.map((c) => ({
      ...c,
      midpoint: mesh.getEdgeMidpoint(c.edgeId),
    })),
  };
}

/** Incremental knot evaluation pipeline caching mesh, topology, geometry, and flattened polylines. */
export class KnotPipeline {
  private lastState: DerivedKnotState | null = null;
  private meshVersion = 0;
  private topologyVersion = 0;
  private geometryVersion = 0;

  evaluate(project: ProjectData): DerivedKnotState {
    const prev = this.lastState;
    if (prev !== null && project === prev.project) {
      return prev;
    }

    if (prev === null || !hasSameStructure(prev.project, project)) {
      const mesh = projectDataToMesh(project);
      this.meshVersion += 1;

      const topology = solveKnot(mesh);
      this.topologyVersion += 1;

      const geometry = buildKnotGeometry(mesh, topology, project.ribbon);
      const { strandPolylines, bounds } = buildPolylinesAndBounds(geometry);
      this.geometryVersion += 1;

      const nextState: DerivedKnotState = {
        project,
        mesh,
        topology,
        geometry,
        strandPolylines,
        bounds,
        meshVersion: this.meshVersion,
        topologyVersion: this.topologyVersion,
        geometryVersion: this.geometryVersion,
      };
      this.lastState = nextState;
      return nextState;
    }

    const coordUpdates =
      project.vertices !== prev.project.vertices
        ? collectCoordUpdates(prev.mesh, project.vertices)
        : [];
    const coordsChanged = coordUpdates.length > 0;

    let desiredEdgeStates: Map<string, EdgeState> | null = null;
    let edgeStatesChanged = false;
    if (project.edgeStates !== prev.project.edgeStates) {
      desiredEdgeStates = resolveDesiredEdgeStates(prev.mesh, project.edgeStates);
      edgeStatesChanged = edgeStatesNeedUpdate(prev.mesh, desiredEdgeStates);
    }

    // setEdgeState drops overrides on edges leaving `wall`, so overrides are re-synced whenever either list changes.
    let desiredCorners: Map<string, CornerStyle> | null = null;
    let cornersChanged = false;
    if (project.cornerOverrides !== prev.project.cornerOverrides || edgeStatesChanged) {
      desiredCorners = resolveDesiredCornerOverrides(prev.mesh, project.cornerOverrides);
      cornersChanged = edgeStatesChanged || cornerOverridesNeedUpdate(prev.mesh, desiredCorners);
    }

    const ribbonChanged = !hasSameRibbon(prev.project.ribbon, project.ribbon);

    if (!coordsChanged && !edgeStatesChanged && !cornersChanged && !ribbonChanged) {
      const nextState: DerivedKnotState = {
        ...prev,
        project,
      };
      this.lastState = nextState;
      return nextState;
    }

    const prevEdgeStates: Array<{ id: string; state: EdgeState }> = [];
    const prevCorners: Array<{ id: string; style: CornerStyle }> = [];
    if (cornersChanged) {
      for (const edge of prev.mesh.getEdges()) {
        const style = prev.mesh.getEdgeCornerStyle(edge.id);
        if (style !== undefined) {
          prevCorners.push({ id: edge.id, style });
        }
      }
    }
    try {
      for (const u of coordUpdates) {
        const v = prev.mesh.requireVertex(u.id);
        v.x = u.nextX;
        v.y = u.nextY;
      }

      if (edgeStatesChanged && desiredEdgeStates !== null) {
        for (const edge of prev.mesh.getEdges()) {
          if (!prev.mesh.isBoundaryEdge(edge.id)) {
            prevEdgeStates.push({ id: edge.id, state: edge.state });
            prev.mesh.setEdgeState(edge.id, desiredEdgeStates.get(edge.id) ?? "cross");
          }
        }
      }

      if (cornersChanged && desiredCorners !== null) {
        for (const edge of prev.mesh.getEdges()) {
          const style = desiredCorners.get(edge.id);
          if (style === undefined) {
            prev.mesh.clearEdgeCornerStyle(edge.id);
          } else {
            prev.mesh.setEdgeCornerStyle(edge.id, style);
          }
        }
      }

      let topology = prev.topology;
      let nextTopologyVersion = this.topologyVersion;
      if (edgeStatesChanged) {
        topology = solveKnot(prev.mesh);
        nextTopologyVersion += 1;
      } else if (coordsChanged) {
        topology = refreshCrossingMidpoints(prev.mesh, prev.topology);
      }

      const geometry = buildKnotGeometry(prev.mesh, topology, project.ribbon);
      const { strandPolylines, bounds } = buildPolylinesAndBounds(geometry);
      this.topologyVersion = nextTopologyVersion;
      this.geometryVersion += 1;

      const nextState: DerivedKnotState = {
        project,
        mesh: prev.mesh,
        topology,
        geometry,
        strandPolylines,
        bounds,
        meshVersion: this.meshVersion,
        topologyVersion: this.topologyVersion,
        geometryVersion: this.geometryVersion,
      };
      this.lastState = nextState;
      return nextState;
    } catch (err) {
      for (const u of coordUpdates) {
        const v = prev.mesh.requireVertex(u.id);
        v.x = u.prevX;
        v.y = u.prevY;
      }
      for (const pe of prevEdgeStates) {
        prev.mesh.setEdgeState(pe.id, pe.state);
      }
      if (cornersChanged) {
        for (const edge of prev.mesh.getEdges()) {
          prev.mesh.clearEdgeCornerStyle(edge.id);
        }
        for (const pc of prevCorners) {
          prev.mesh.setEdgeCornerStyle(pc.id, pc.style);
        }
      }
      throw err;
    }
  }
}

/** Hit-test flattened strand polylines against `point` within `maxDistance` world units. */
export function hitTestStrand(
  polylines: readonly StrandPolyline[],
  point: Vec2,
  maxDistance: number,
): string | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error("Query point must have finite coordinates");
  }
  if (!Number.isFinite(maxDistance) || maxDistance < 0) {
    throw new Error("maxDistance must be a finite non-negative number");
  }

  let bestStrandId: string | null = null;
  let bestDistance = maxDistance;

  for (const polyline of polylines) {
    const pts = polyline.points;
    if (pts.length === 0) {
      continue;
    }

    const { minX, minY, maxX, maxY } = polyline.bounds;
    if (
      point.x < minX - bestDistance ||
      point.x > maxX + bestDistance ||
      point.y < minY - bestDistance ||
      point.y > maxY + bestDistance
    ) {
      continue;
    }

    if (pts.length === 1) {
      const d = dist(point, pts[0]!);
      if (d <= bestDistance) {
        bestDistance = d;
        bestStrandId = polyline.strandId;
      }
      continue;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const d = pointToSegmentDistance(point, pts[i]!, pts[i + 1]!);
      if (d <= bestDistance) {
        bestDistance = d;
        bestStrandId = polyline.strandId;
      }
    }
  }

  return bestStrandId;
}
