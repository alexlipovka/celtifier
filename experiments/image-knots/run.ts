import { generateImageMesh, meshToProjectData } from "../../src/core/index.ts";
import type { HalfEdgeMesh, Vec2 } from "../../src/core/index.ts";
import { ditherFloydSteinberg } from "../../src/core/generators/imageField.ts";
import { stippleField } from "../../src/core/generators/stipple.ts";
import { meshFromCrossings } from "./crossings.ts";
import { INPUTS, ensureInputs, load } from "./inputs.ts";
import { CELL, fieldOf, paintWidths, render, toWorld, toneMatch } from "./lib.ts";
import type { Field } from "./lib.ts";
import Delaunator from "delaunator";
import { buildMesh, gridSnappedToLines, linesAsKnot, mosaic } from "./lineMeshes.ts";
import { meshView } from "./meshView.ts";
import { findLines } from "./lines.ts";

const OUT = process.env.OUT ?? `${import.meta.dir}/out`;
const only = process.argv[2]?.split(",");
const methods = process.argv[3]?.split(",");
const DETAIL = 56;
const DOTS = 2400;

const coversSubject = (f: Field) => (t: readonly Vec2[]): boolean => {
  const c = { x: (t[0]!.x + t[1]!.x + t[2]!.x) / 3, y: (t[0]!.y + t[1]!.y + t[2]!.y) / 3 };
  return f.at(c.x, c.y) > 0 && t.every((a, i) => [0.25, 0.5, 0.75].every((s) => { const b = t[(i + 1) % 3]!; return f.at(a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s) > 0; }));
};
/** Strand length grows with the square root of dot density, so dots follow ink squared. */
const dotField = (f: Field): Field => ({ ...f, ink: f.ink.map((v) => (v === 0 ? 0 : 0.04 + 0.96 * v * v)) });
const total = (f: Field): number => f.ink.reduce((s, v) => s + v, 0);

await ensureInputs();
for (const input of INPUTS) {
  if (only && !only.includes("all") && !only.includes(input.name)) continue;
  const image = await load(input);
  const at = (detail: number): Field => fieldOf(image, detail, input.tone);
  const grid = at(DETAIL);
  const work = findLines(image, DETAIL, input.tone, { mode: input.lines, high: input.cut?.[0], low: input.cut?.[1] });
  const place = (f: Field) => (p: Vec2): Vec2 => toWorld(f, p);
  const inked = (c: Vec2): boolean => grid.at(c.x, c.y) > 0;
  const median = (m: HalfEdgeMesh): number => {
    const a = m.getFaces().map((f) => { const v = m.getFaceVertices(f.id); return Math.abs(v.reduce((s, p, i) => s + p.x * v[(i + 1) % v.length]!.y - p.y * v[(i + 1) % v.length]!.x, 0)) / 2; }).sort((x, y) => x - y);
    return Math.sqrt(a[a.length >> 1]!);
  };
  /** Finer grid whose dots add up to the budget. */
  const fsField = (): Field => { let d = 40; while (d < 140 && total(dotField(at(d))) < DOTS) d += 4; return at(d); };

  /** The app's Stipple idea with as many crossings as the dots-as-crossings runs get: a triangle mesh has three per vertex. */
  const vertexStipple = (widths: boolean) => {
    const f = at(56);
    const d = widths ? { ...f, ink: f.ink.map((v) => (v > 0 ? 1 : 0)) } : dotField(f);
    const pts = stippleField({ ...d, ink: d.ink.map((v) => v * v) }, Math.round(DOTS / 2.8), 30);
    const t = Delaunator.from(pts, (p) => p.x, (p) => p.y).triangles;
    const tris = Array.from({ length: t.length / 3 }, (_, i) => [t[3 * i]!, t[3 * i + 1]!, t[3 * i + 2]!]).filter((c) => coversSubject(f)(c.map((v) => pts[v]!)));
    const { mesh } = buildMesh(pts, tris, new Set(), place(f));
    return { mesh, field: f, width: widths ? paintWidths(mesh, f) : CELL * 0.24 * Math.sqrt(total(d) / DOTS) };
  };
  const jobs: Record<string, () => { mesh: HalfEdgeMesh; field: Field; width: number; note?: object }> = {
    "0-dots": () => { const f = at(56); return { mesh: generateImageMesh(image, { ...input.tone, style: "dots", detail: 56, width: f.cols * CELL, height: f.rows * CELL }), field: f, width: CELL / 6.5 }; },
    "0-stipple": () => { const f = at(56); return { mesh: generateImageMesh(image, { ...input.tone, style: "stipple", detail: 56, width: f.cols * CELL, height: f.rows * CELL }), field: f, width: CELL / 6.5 }; },
    "0-stipple-equal": () => vertexStipple(false),
    "0-stipple-equal-width": () => vertexStipple(true),
    "1-cross-fs": () => { const f = fsField(); const pts: Vec2[] = []; ditherFloydSteinberg(dotField(f)).forEach((on, i) => on && pts.push({ x: (i % f.cols) + 0.5, y: Math.floor(i / f.cols) + 0.5 })); const { mesh, stats } = meshFromCrossings(pts, coversSubject(f), place(f)); return { mesh, field: f, width: CELL * 0.24, note: stats }; },
    "1-cross-stipple": () => { const f = at(56); const d = dotField(f); const pts = stippleField({ ...d, ink: d.ink.map((v) => v * v) }, DOTS, 30); const { mesh, stats } = meshFromCrossings(pts, coversSubject(f), place(f)); return { mesh, field: f, width: CELL * 0.24 * Math.sqrt(total(d) / DOTS), note: stats }; },
    "1-cross-even-width": () => { const f = at(56); const pts = stippleField({ ...f, ink: f.ink.map((v) => (v > 0 ? 1 : 0)) }, DOTS, 30); const { mesh, stats } = meshFromCrossings(pts, coversSubject(f), place(f)); return { mesh, field: f, width: paintWidths(mesh, f), note: stats }; },
    "2-lines-knot": () => { const { mesh, strokes } = linesAsKnot(work.lines, 1, place(grid)); return { mesh, field: grid, width: CELL * 0.22, note: { strokes } }; },
    "3-snap": () => { const r = gridSnappedToLines(grid, work.lines, place(grid), inked); return { mesh: r.mesh, field: grid, width: CELL * 0.17, note: { lost: r.lost, walled: r.walled } }; },
    "3-snap-width": () => { const r = gridSnappedToLines(grid, work.lines, place(grid), inked); return { mesh: r.mesh, field: grid, width: paintWidths(r.mesh, grid), note: { lost: r.lost, walled: r.walled } }; },
    "3-snap-page-bold": () => {
      const r = gridSnappedToLines(grid, work.lines, place(grid), () => true);
      const near = new Set(r.onLine.map((p) => `${p.x},${p.y}`));
      const bold = (id: string): boolean => r.mesh.getEdgeEndpoints(id).some((v) => near.has(`${v.x},${v.y}`));
      return { mesh: r.mesh, field: grid, width: paintWidths(r.mesh, input.lines === "edges" ? grid : { ...grid, at: () => 0 }, { bold, min: 0.05 }), note: { walled: r.walled } };
    },
    "4-mosaic": () => { const r = mosaic(grid, work, 1, place(grid)); return { mesh: r.mesh, field: grid, width: median(r.mesh) * 0.17, note: { lost: r.lost, walled: r.walled, quads: r.quadShare } }; },
    "4-mosaic-width": () => { const r = mosaic(grid, work, 1, place(grid)); return { mesh: r.mesh, field: grid, width: paintWidths(r.mesh, grid), note: { lost: r.lost, walled: r.walled, quads: r.quadShare } }; },
    "4-mosaic-nowall-width": () => { const r = mosaic(grid, work, 1, place(grid), { walls: false }); return { mesh: r.mesh, field: grid, width: paintWidths(r.mesh, grid), note: { lost: r.lost, quads: r.quadShare } }; },
    "5-grid-width": () => { const r = gridSnappedToLines(grid, [], place(grid), inked); return { mesh: r.mesh, field: grid, width: paintWidths(r.mesh, grid) }; },
  };
  if (!methods || methods.includes("lines")) {
    const paths = work.lines.map((l) => `<path d="M${l.points.map((p) => `${p.x} ${p.y}`).join("L")}${l.closed ? "Z" : ""}"/>`).join("");
    await Bun.write(`${OUT}/t.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid.cols} ${grid.rows}"><rect width="100%" height="100%" fill="#fff"/><g fill="none" stroke="#111" stroke-width=".18">${paths}</g></svg>`);
    await Bun.$`rsvg-convert ${OUT}/t.svg -w ${Math.round(24 * grid.cols)} -o ${OUT}/${input.name}-lines.png`;
  }
  for (const [name, job] of Object.entries(jobs)) {
    if (methods && !methods.some((m) => name.startsWith(m))) continue;
    try {
      const t = performance.now();
      const { mesh, field, width, note } = job();
      const ms = Math.round(performance.now() - t);
      const r = render(mesh, field, width, width * 0.25);
      const file = `${OUT}/${input.name}-${name}`;
      await Bun.write(`${file}.svg`, r.svg);
      await Bun.write(`${file}-mesh.svg`, meshView(r.svg, mesh, /^[234]/.test(name) && !name.includes("nowall") ? work.lines : [], place(grid), CELL));
      await Bun.$`rsvg-convert --unlimited ${file}-mesh.svg -w ${Math.round(24 * grid.cols)} -o ${file}-mesh.png`;
      await Bun.write(`${file}.json`, JSON.stringify(meshToProjectData(mesh, { ribbonWidth: width, crossingGap: width * 0.25 })));
      await Bun.$`rsvg-convert --unlimited ${file}.svg -w ${Math.round(24 * grid.cols)} -o ${file}.png`;
      const k = field.cols / grid.cols;
      const [fine, coarse] = [await toneMatch(`${file}.png`, image, input.tone, field, 0.8 * k), await toneMatch(`${file}.png`, image, input.tone, field, 2 * k)];
      const row = { image: input.name, method: name, faces: r.faces, crossings: r.crossings, loops: r.loops, room: +r.room.toFixed(2), ms, fine: +fine.toFixed(3), coarse: +coarse.toFixed(3), ...note };
      console.log(JSON.stringify(row));
    } catch (e) {
      console.log(JSON.stringify({ image: input.name, method: name, error: (e as Error).message }));
    }
  }
}
