import type { FabricationPolygon } from "../fabrication/index.ts";
import { signedArea } from "../math/index.ts";
import type { Vec2 } from "../math/index.ts";
import { computeBounds3d } from "./sweep.ts";
import type { TriangleMesh } from "./types.ts";

interface PolyNode {
  readonly origId: number;
  readonly x: number;
  readonly y: number;
  prev: PolyNode;
  next: PolyNode;
}

function cross2d(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function cleanLoop(pts: readonly Vec2[], wantCCW: boolean, minStep: number): Vec2[] {
  if (pts.length < 3) {
    return [];
  }
  const minStepSq = minStep * minStep;
  const deduped: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const prev = deduped[deduped.length - 1];
    if (!prev || (p.x - prev.x) * (p.x - prev.x) + (p.y - prev.y) * (p.y - prev.y) > minStepSq) {
      deduped.push({ x: p.x, y: p.y });
    }
  }
  while (deduped.length > 2) {
    const first = deduped[0]!;
    const last = deduped[deduped.length - 1]!;
    if ((first.x - last.x) * (first.x - last.x) + (first.y - last.y) * (first.y - last.y) <= minStepSq) {
      deduped.pop();
    } else {
      break;
    }
  }
  if (deduped.length < 3) {
    return [];
  }

  // Remove nearly-collinear intermediate points along straight edges
  let changed = true;
  let current = deduped;
  while (changed && current.length >= 4) {
    changed = false;
    const filtered: Vec2[] = [];
    const n = current.length;
    for (let i = 0; i < n; i++) {
      const a = current[(i - 1 + n) % n]!;
      const b = current[i]!;
      const c = current[(i + 1) % n]!;
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const bcx = c.x - b.x;
      const bcy = c.y - b.y;
      const lenAB = Math.hypot(abx, aby);
      const lenBC = Math.hypot(bcx, bcy);
      const area2 = Math.abs(abx * bcy - aby * bcx);
      const dotP = abx * bcx + aby * bcy;
      if (lenAB > 0 && lenBC > 0 && dotP > 0 && area2 <= minStep * (lenAB + lenBC)) {
        changed = true;
        continue;
      }
      filtered.push(b);
    }
    current = filtered;
  }

  if (current.length < 3) {
    return [];
  }

  const area = signedArea(current);
  if (Math.abs(area) <= minStepSq) {
    return [];
  }
  if ((wantCCW && area < 0) || (!wantCCW && area > 0)) {
    current.reverse();
  }
  return current;
}

function makeCircularList(verts: readonly { origId: number; x: number; y: number }[]): PolyNode {
  const nodes: PolyNode[] = [];
  for (const v of verts) {
    const node: PolyNode = {
      origId: v.origId,
      x: v.x,
      y: v.y,
      prev: undefined as unknown as PolyNode,
      next: undefined as unknown as PolyNode,
    };
    node.prev = node;
    node.next = node;
    nodes.push(node);
  }
  const n = nodes.length;
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    node.prev = nodes[(i - 1 + n) % n]!;
    node.next = nodes[(i + 1) % n]!;
  }
  return nodes[0]!;
}

function pointInTri(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  eps: number,
): boolean {
  const c1 = cross2d(ax, ay, bx, by, px, py);
  const c2 = cross2d(bx, by, cx, cy, px, py);
  const c3 = cross2d(cx, cy, ax, ay, px, py);
  return c1 >= -eps && c2 >= -eps && c3 >= -eps;
}

function isReflex(node: PolyNode): boolean {
  return cross2d(node.prev.x, node.prev.y, node.x, node.y, node.next.x, node.next.y) < 0;
}

function findHoleBridge(holeStart: PolyNode, outerStart: PolyNode): PolyNode {
  // Find rightmost (maxX, tie-break maxY) vertex of the hole
  let m = holeStart;
  let cur = holeStart.next;
  while (cur !== holeStart) {
    if (cur.x > m.x || (cur.x === m.x && cur.y > m.y)) {
      m = cur;
    }
    cur = cur.next;
  }

  // Cast +X ray from M to find closest intersection with an upward-going outer edge (interior on left)
  let qx = Infinity;
  let p = outerStart;

  let edgeStart = outerStart;
  do {
    const a = edgeStart;
    const b = edgeStart.next;
    // Half-open upward test avoids double-counting vertices and ignores downward back-faces
    if (a.y <= m.y && b.y > m.y) {
      const ix = a.x + ((m.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (ix >= m.x - 1e-12 && ix < qx) {
        qx = ix;
        if (Math.abs(m.y - a.y) <= 1e-12 && Math.abs(ix - a.x) <= 1e-12) {
          p = a;
        } else {
          p = a.x > b.x ? a : b;
        }
      }
    } else if (a.y === m.y && b.y === m.y && a.x >= m.x - 1e-12 && b.x >= m.x - 1e-12) {
      const minX = Math.min(a.x, b.x);
      if (minX < qx) {
        qx = minX;
        p = a.x <= b.x ? a : b;
      }
    }
    edgeStart = edgeStart.next;
  } while (edgeStart !== outerStart);

  if (qx === Infinity || Math.abs(p.y - m.y) <= 1e-12) {
    return p;
  }

  // Check if any reflex vertex of outer loop lies inside triangle (M, I=(qx, m.y), P)
  let best = p;
  let bestAngle = Infinity;
  let bestDistSq = Infinity;
  const mx = m.x;
  const my = m.y;

  let node = outerStart;
  do {
    if (
      node !== p &&
      node.origId !== p.origId &&
      node.x >= mx - 1e-12 &&
      isReflex(node) &&
      ((p.y > my && pointInTri(node.x, node.y, mx, my, qx, my, p.x, p.y, 1e-12)) ||
        (p.y < my && pointInTri(node.x, node.y, mx, my, p.x, p.y, qx, my, 1e-12)))
    ) {
      const dx = node.x - mx;
      const dy = node.y - my;
      const dSq = dx * dx + dy * dy;
      const angle = Math.abs(Math.atan2(dy, dx));
      if (angle < bestAngle - 1e-12 || (Math.abs(angle - bestAngle) <= 1e-12 && dSq < bestDistSq)) {
        best = node;
        bestAngle = angle;
        bestDistSq = dSq;
      }
    }
    node = node.next;
  } while (node !== outerStart);

  return best;
}

function spliceHoleIntoOuter(outerVertex: PolyNode, holeVertex: PolyNode): void {
  // Duplicate outerVertex and holeVertex so the bridged loop remains a simple circular list
  // while preserving original boundary vertex IDs for manifold cap indexing.
  const outerDup: PolyNode = {
    origId: outerVertex.origId,
    x: outerVertex.x,
    y: outerVertex.y,
    prev: holeVertex,
    next: outerVertex.next,
  };
  const holeDup: PolyNode = {
    origId: holeVertex.origId,
    x: holeVertex.x,
    y: holeVertex.y,
    prev: holeVertex.prev,
    next: outerDup,
  };

  outerVertex.next.prev = outerDup;
  holeVertex.prev.next = holeDup;

  outerVertex.next = holeVertex;
  holeVertex.prev = outerVertex;
  outerDup.prev = holeDup;
  holeDup.next = outerDup;
}

function isValidEar(
  ear: PolyNode,
  minArea2: number,
  strictInteriorOnly: boolean,
  eps: number,
): boolean {
  const a = ear.prev;
  const b = ear;
  const c = ear.next;
  const area2 = cross2d(a.x, a.y, b.x, b.y, c.x, c.y);
  if (area2 <= minArea2) {
    return false;
  }

  const checkEps = strictInteriorOnly ? -eps : eps;
  let p = c.next;
  while (p !== a) {
    if (p.origId !== a.origId && p.origId !== b.origId && p.origId !== c.origId) {
      if (pointInTri(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y, checkEps)) {
        return false;
      }
    }
    p = p.next;
  }
  return true;
}

function earclipLoop(start: PolyNode, scaleSpan: number): number[] {
  const triangles: number[] = [];
  const eps = 1e-9 * scaleSpan * scaleSpan;
  let curr = start;
  let remaining = 0;
  {
    let t = start;
    do {
      remaining++;
      t = t.next;
    } while (t !== start);
  }

  let pass = 0;
  let guard = 0;
  const maxGuard = remaining * remaining + 64;

  while (remaining > 2 && guard++ < maxGuard) {
    if (remaining === 3) {
      const a = curr.prev;
      const b = curr;
      const c = curr.next;
      if (a.origId !== b.origId && b.origId !== c.origId && c.origId !== a.origId) {
        triangles.push(a.origId, b.origId, c.origId);
      }
      break;
    }

    const strict = pass === 0;
    const minArea = strict ? eps : 0;
    const interiorOnly = pass >= 2;

    if (isValidEar(curr, minArea, interiorOnly, eps)) {
      const a = curr.prev;
      const b = curr;
      const c = curr.next;
      if (a.origId !== b.origId && b.origId !== c.origId && c.origId !== a.origId) {
        triangles.push(a.origId, b.origId, c.origId);
      }
      a.next = c;
      c.prev = a;
      curr = c;
      if (b === start) {
        start = c;
      }
      remaining--;
      pass = 0;
      continue;
    }

    curr = curr.next;
    if (curr === start) {
      pass++;
      if (pass > 3) {
        break;
      }
    }
    if (curr.prev === curr || curr.next === curr) {
      break;
    }
  }

  return triangles;
}

function extrudeSinglePolygonWithHoles(
  polygon: FabricationPolygon,
  zBottom: number,
  zTop: number,
): { positions: number[]; indices: number[] } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polygon.outer) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(1e-6, maxX - minX, maxY - minY);
  const minStep = 1e-5 * span;

  const outer = cleanLoop(polygon.outer, true, minStep);
  if (outer.length < 3) {
    return null;
  }

  const holes: Vec2[][] = [];
  for (const h of polygon.holes) {
    const cleaned = cleanLoop(h, false, minStep);
    if (cleaned.length >= 3) {
      holes.push(cleaned);
    }
  }

  // Assign contiguous original vertex IDs across outer + holes
  const vertices: Vec2[] = [];
  const loops: number[][] = [];

  const outerIds: number[] = [];
  for (const p of outer) {
    outerIds.push(vertices.length);
    vertices.push(p);
  }
  loops.push(outerIds);

  const outerList = makeCircularList(
    outer.map((p, idx) => ({ origId: outerIds[idx]!, x: p.x, y: p.y })),
  );

  // Sort holes by rightmost vertex descending so +X ray bridges never cross unmerged holes
  const holeEntries = holes.map((h) => {
    const ids: number[] = [];
    let maxHx = -Infinity;
    let maxHy = -Infinity;
    for (const p of h) {
      ids.push(vertices.length);
      vertices.push(p);
      if (p.x > maxHx || (p.x === maxHx && p.y > maxHy)) {
        maxHx = p.x;
        maxHy = p.y;
      }
    }
    loops.push(ids);
    return { pts: h, ids, maxHx, maxHy };
  });
  holeEntries.sort((a, b) => (b.maxHx !== a.maxHx ? b.maxHx - a.maxHx : b.maxHy - a.maxHy));

  for (const hole of holeEntries) {
    const holeList = makeCircularList(
      hole.pts.map((p, idx) => ({ origId: hole.ids[idx]!, x: p.x, y: p.y })),
    );
    let m = holeList;
    let cur = holeList.next;
    while (cur !== holeList) {
      if (cur.x > m.x || (cur.x === m.x && cur.y > m.y)) {
        m = cur;
      }
      cur = cur.next;
    }
    const bridgeTarget = findHoleBridge(m, outerList);
    spliceHoleIntoOuter(bridgeTarget, m);
  }

  const capTriangles = earclipLoop(outerList, span);
  if (capTriangles.length < 3) {
    return null;
  }

  const nVerts = vertices.length;
  const positions: number[] = new Array<number>(nVerts * 2 * 3);
  for (let i = 0; i < nVerts; i++) {
    const v = vertices[i]!;
    const topIdx = i * 3;
    const botIdx = (nVerts + i) * 3;
    positions[topIdx] = v.x;
    positions[topIdx + 1] = v.y;
    positions[topIdx + 2] = zTop;
    positions[botIdx] = v.x;
    positions[botIdx + 1] = v.y;
    positions[botIdx + 2] = zBottom;
  }

  const indices: number[] = [];
  // Top cap (CCW -> +Z)
  for (let t = 0; t < capTriangles.length; t += 3) {
    indices.push(capTriangles[t]!, capTriangles[t + 1]!, capTriangles[t + 2]!);
  }
  // Bottom cap (CW -> -Z)
  for (let t = 0; t < capTriangles.length; t += 3) {
    indices.push(
      nVerts + capTriangles[t]!,
      nVerts + capTriangles[t + 2]!,
      nVerts + capTriangles[t + 1]!,
    );
  }
  // Side walls along outer (CCW) and holes (CW)
  for (const loop of loops) {
    const m = loop.length;
    for (let i = 0; i < m; i++) {
      const a = loop[i]!;
      const b = loop[(i + 1) % m]!;
      indices.push(b, a, nVerts + a);
      indices.push(b, nVerts + a, nVerts + b);
    }
  }

  return { positions, indices };
}

/**
 * Triangulate polygons with holes and extrude them along Z into a single watertight
 * closed 2-manifold `TriangleMesh` prism spanning `[zBottom, zTop]`.
 */
export function extrudePolygonsWithHolesToPrism(
  polygons: readonly FabricationPolygon[],
  zBottom: number,
  zTop: number,
): TriangleMesh | null {
  const allPositions: number[] = [];
  const allIndices: number[] = [];

  for (const poly of polygons) {
    const part = extrudeSinglePolygonWithHoles(poly, zBottom, zTop);
    if (!part) {
      continue;
    }
    const vertexOffset = allPositions.length / 3;
    for (let i = 0; i < part.positions.length; i++) {
      allPositions.push(part.positions[i]!);
    }
    for (let i = 0; i < part.indices.length; i++) {
      allIndices.push(vertexOffset + part.indices[i]!);
    }
  }

  if (allIndices.length === 0) {
    return null;
  }

  const positions = new Float32Array(allPositions);
  const indices = new Uint32Array(allIndices);
  return {
    positions,
    indices,
    bounds: computeBounds3d(positions),
  };
}
