/** Shows the mesh under a knot against the traced lines, and measures how well it follows them. */
import type { HalfEdgeMesh, Vec2 } from "../../src/core/index.ts";
import type { Polyline } from "./lines.ts";

const COLOURS = { cross: "#2a7de1", wall: "#e0245e", straight: "#1b9e4b", outline: "#7a1fa2", trace: "#ff9800" };

/** The knot faded out, with its mesh on top: crossings blue, inner walls red, straight passes green, mesh outline purple, traces orange. */
export function meshView(knotSvg: string, mesh: HalfEdgeMesh, traces: readonly Polyline[], place: (p: Vec2) => Vec2, cell: number): string {
  const path = { cross: "", wall: "", straight: "", outline: "" };
  for (const edge of mesh.getEdges()) {
    const [a, b] = mesh.getEdgeEndpoints(edge.id);
    const kind = mesh.isBoundaryEdge(edge.id) ? "outline" : edge.state;
    path[kind] += `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  const lines = traces.map((l) => `M${l.points.map(place).map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}${l.closed ? "Z" : ""}`).join("");
  const stroke = (d: string, colour: string, width: number, extra = ""): string => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width * cell}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
  const [x, y, width, height] = /viewBox="([^"]*)"/.exec(knotSvg)![1]!.split(" ").map(Number) as [number, number, number, number];
  // A page may show what lies past the view box too.
  const veil = `<rect x="${x - width}" y="${y - height}" width="${3 * width}" height="${3 * height}" fill="#fff" opacity="0.8"/>`;
  return knotSvg.replace(/<\/svg>\s*$/, [
    veil,
    stroke(lines, COLOURS.trace, 0.34, 'opacity="0.55"'),
    stroke(path.cross, COLOURS.cross, 0.06),
    stroke(path.outline, COLOURS.outline, 0.11),
    stroke(path.wall, COLOURS.wall, 0.13),
    stroke(path.straight, COLOURS.straight, 0.13),
    "</svg>",
  ].join(""));
}

export interface Fit {
  /** Share of the traces with a wall or the mesh outline within a quarter cell. */
  readonly traced: number;
  /** Share of inner wall length that lies within a quarter cell of a trace. */
  readonly wallsOnTrace: number;
  /** Mean angle between mesh edges within a cell of a trace and that trace, or its normal. Random is 22.5. */
  readonly turnNear: number;
  /** The same for all mesh edges, however far from a trace. */
  readonly turnAll: number;
  /** Mean difference of face corners from a square corner, in degrees. */
  readonly cornerOff: number;
  readonly quads: number;
  readonly triangles: number;
  /** Triangles and inner points with three sides, per 100 faces: where three strands close in on each other. */
  readonly tight: number;
  /** Mean relative difference in area between a cell and the cells beside it, away from the outline. */
  readonly uneven: number;
}

/** `lines` in cells; `toCells` takes mesh positions there. */
export function measureFit(mesh: HalfEdgeMesh, lines: readonly Polyline[], toCells: (p: Vec2) => Vec2): Fit {
  const samples = lines.flatMap((l) => l.points.flatMap((p, i) => {
    const q = l.points[Math.min(l.points.length - 1, i + 2)]!;
    const r = l.points[Math.max(0, i - 2)]!;
    return i % 2 === 0 ? [{ ...p, angle: Math.atan2(q.y - r.y, q.x - r.x) }] : [];
  }));
  const edges = mesh.getEdges().map((e) => {
    const [a, b] = mesh.getEdgeEndpoints(e.id).map(toCells) as [Vec2, Vec2];
    return { a, b, outline: mesh.isBoundaryEdge(e.id), wall: e.state === "wall", length: Math.hypot(b.x - a.x, b.y - a.y) };
  });
  const toEdge = (p: Vec2, { a, b }: { a: Vec2; b: Vec2 }): number => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  };
  const barriers = edges.filter((e) => e.outline || e.wall);
  const traced = samples.filter((s) => barriers.some((e) => toEdge(s, e) < 0.25)).length / samples.length;

  const nearest = (p: Vec2) => samples.reduce((best, s) => { const d = Math.hypot(s.x - p.x, s.y - p.y); return d < best.d ? { d, angle: s.angle } : best; }, { d: Infinity, angle: 0 });
  let [on, total, turn, turns, all] = [0, 0, 0, 0, 0];
  for (const e of edges) {
    const n = nearest({ x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 });
    if (e.wall && !e.outline) (total += e.length, (on += n.d < 0.25 ? e.length : 0));
    const off = ((((Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x) - n.angle) * 180) / Math.PI) % 90 + 90) % 90;
    all += Math.min(off, 90 - off);
    if (n.d < 1) {
      turn += Math.min(off, 90 - off);
      turns++;
    }
  }
  let [corner, corners, quads] = [0, 0, 0];
  const faces = mesh.getFaces();
  for (const f of faces) {
    const v = mesh.getFaceVertices(f.id);
    if (v.length === 4) quads++;
    v.forEach((q, i) => {
      const [p, r] = [v[(i + v.length - 1) % v.length]!, v[(i + 1) % v.length]!];
      const c = ((p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y)) / (Math.hypot(p.x - q.x, p.y - q.y) * Math.hypot(r.x - q.x, r.y - q.y));
      corner += Math.abs((Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI - 90);
      corners++;
    });
  }
  const areas = new Map(faces.map((f) => { const v = mesh.getFaceVertices(f.id); return [f.id, Math.abs(v.reduce((s, p, i) => s + p.x * v[(i + 1) % v.length]!.y - p.y * v[(i + 1) % v.length]!.x, 0)) / 2] as const; }));
  const steps = mesh.getEdges().flatMap((e) => {
    const he = mesh.getHalfEdge(e.halfEdge)!;
    const [p, q] = [areas.get(he.face ?? ""), areas.get(mesh.getHalfEdge(he.twin)!.face ?? "")];
    return p === undefined || q === undefined ? [] : [Math.abs(p - q) / ((p + q) / 2)];
  });
  const round = (v: number, d = 2): number => +v.toFixed(d);
  return { traced: round(traced), wallsOnTrace: total === 0 ? 0 : round(on / total), turnNear: round(turn / turns, 1), turnAll: round(all / edges.length, 1), cornerOff: round(corner / corners, 1), quads: round(quads / faces.length), triangles: round(faces.filter((f) => mesh.getFaceVertices(f.id).length === 3).length / faces.length, 3), tight: round((100 * (faces.filter((f) => mesh.getFaceVertices(f.id).length === 3).length + mesh.getVertices().filter((v) => { const e = mesh.getVertexEdges(v.id); return e.length === 3 && e.every((x) => !mesh.isBoundaryEdge(x.id)); }).length)) / faces.length, 1), uneven: round(steps.reduce((s, v) => s + v, 0) / steps.length, 3) };
}
