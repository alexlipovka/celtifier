/** Step 1 (`find`): compare ways to find zones. Step 2 (`weave`): turn zones into knots. */
import { meshToProjectData } from "../../src/core/index.ts";
import type { HalfEdgeMesh, Vec2 } from "../../src/core/index.ts";
import { DIR, FINDERS, INPUTS, ensureInputs, load } from "./inputs.ts";
import { CELL, fieldOf, paintWidths, render, toCell, toWorld } from "./lib.ts";
import { gridSnappedToLines, linesAsKnot, mosaic } from "./lineMeshes.ts";
import { measureFit, meshView } from "./meshView.ts";
import { findLines } from "./lines.ts";
import { flowMesh } from "./flow.ts";
import { cellForInk, rowsMesh } from "./rows.ts";
import { RIBBON, gradedMesh, readPicture, varyWidths } from "./shade.ts";
import { findZones, outlineField, weaveZones } from "./zones.ts";
import type { Zones } from "./zones.ts";

const DETAIL = 56;
const OUT = `${import.meta.dir}/out/zones`;
const [step = "find", names = "pearl,face,wave,cat", only]  = process.argv.slice(2);

async function savePng(file: string, svg: string, width: number): Promise<void> {
  await Bun.write(`${file}.svg`, svg);
  await Bun.$`rsvg-convert --unlimited ${file}.svg -w ${width} -o ${file}.png`;
}

function zonesSvg(z: Zones, cols: number, rows: number): string {
  const runs: string[] = [];
  const k = cols / z.width;
  for (let y = 0; y < z.height; y++) for (let x = 0; x < z.width; ) {
    const id = z.labels[y * z.width + x]!;
    let e = x;
    while (e < z.width && z.labels[y * z.width + e] === id) e++;
    const g = Math.round(255 * (1 - 0.75 * Math.sqrt(z.ink[id]!)));
    runs.push(`<rect x="${x * k}" y="${y * k}" width="${(e - x) * k + 0.02}" height="${k + 0.02}" fill="rgb(${g},${g},${g})"/>`);
    x = e;
  }
  const paths = z.outlines.map((l) => `<path d="M${l.points.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join("L")}${l.closed ? "Z" : ""}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cols} ${rows}">${runs.join("")}<g fill="none" stroke="#d33" stroke-width=".22">${paths}</g></svg>`;
}

await ensureInputs();
for (const input of INPUTS.filter((i) => names.split(",").includes(i.name))) {
  const image = await load(input);
  const grid = fieldOf(image, DETAIL, input.tone);
  const px = 22 * grid.cols;
  const place = (p: Vec2): Vec2 => toWorld(grid, p);
  if (step === "find") {
    const old = findLines(image, DETAIL, input.tone, { mode: input.lines });
    const paths = old.lines.map((l) => `<path d="M${l.points.map((p) => `${p.x} ${p.y}`).join("L")}"/>`).join("");
    await savePng(`${OUT}/${input.name}-find-old`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid.cols} ${grid.rows}"><rect width="100%" height="100%" fill="#fff"/><g fill="none" stroke="#d33" stroke-width=".22">${paths}</g></svg>`, px);
    for (const [name, opts] of Object.entries(FINDERS)) {
      const t = performance.now();
      const z = await findZones(`${DIR}/${input.file}`, image, DETAIL, input.tone, opts);
      console.log(input.name, name, "zones", z.ink.length, "outlines", z.outlines.length, "ms", Math.round(performance.now() - t));
      await savePng(`${OUT}/${input.name}-find-${name}`, zonesSvg(z, grid.cols, grid.rows), px);
    }
    continue;
  }
  for (const kind of ["tone3", "tone5", "colour"]) {
    const pic = await readPicture(input, FINDERS[kind]!, DETAIL);
    const z = pic.zones;
    const [low, high] = [Math.min(...z.ink), Math.max(...z.ink)];
    const share = (zone: number): number => (zone < 0 ? 0 : (z.ink[zone]! - low) / (high - low));
    const shown = (zone: number): boolean => share(zone) > 0.15;
    const inkOf = (zone: number): number => 0.12 + 0.8 * share(zone);
    const inside = (c: Vec2): boolean => shown(z.zoneAt(c.x, c.y));
    const outlines = z.outlines.filter((l) => l.points.length > 12);
    const mask = { ...grid, at: (x: number, y: number) => (inside({ x, y }) ? 1 : 0) };
    const work = outlineField(outlines, grid.cols, grid.rows);
    /** Outlines with something drawn on at least one side; only these can show. */
    const drawn = outlines.filter(({ points }) => {
      const p = points[points.length >> 1]!;
      return [[0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]].some(([x, y]) => inside({ x: p.x + x!, y: p.y + y! }));
    });
    /** Snapping can carry a face across an outline into a zone that is not drawn. */
    const dropHidden = (mesh: HalfEdgeMesh): void => {
      for (const f of mesh.getFaces()) if (!inside(toCell(grid, mesh.getFaceCentroid(f.id)))) mesh.deleteFace(f.id);
    };
    const ribbon = RIBBON;
    const cells = {
      gap: 0.7 * ribbon,
      smallest: ribbon * cellForInk(0.76),
      sizeOf: (zone: number): number => (shown(zone) ? Math.min(1.9, ribbon * cellForInk(0.28 + 0.48 * share(zone))) : 0),
    };
    const report = (mesh: HalfEdgeMesh, lost: number) => {
      if (lost > 0) console.error("lost faces", lost);
      return { mesh, width: CELL * ribbon };
    };
    const jobs: Record<string, () => { mesh: HalfEdgeMesh; width: number } | Promise<{ mesh: HalfEdgeMesh; width: number }>> = {
      "outline": () => ({ mesh: linesAsKnot(outlines, 1, place).mesh, width: CELL * 0.22 }),
      "grid-panels": () => { const { mesh } = gridSnappedToLines(grid, outlines, place, inside); dropHidden(mesh); return { mesh, width: weaveZones(mesh, z, grid, inkOf) }; },
      "mosaic-panels": () => { const { mesh } = mosaic(mask, work, 1, place); return { mesh, width: weaveZones(mesh, z, grid, inkOf) }; },
      "rows-size": () => { const { mesh, lost } = rowsMesh(z, place, cells); return report(mesh, lost); },
      "flow": async () => { const { mesh, lost } = await flowMesh(z, place, cells); return report(mesh, lost); },
      "flow-graded": async () => ({ mesh: await gradedMesh(pic), width: CELL * RIBBON }),
      "flow-graded-w50": async () => { const mesh = await gradedMesh(pic); varyWidths(mesh, pic, 0.5); return { mesh, width: CELL * RIBBON }; },
      "flow-graded-w100": async () => { const mesh = await gradedMesh(pic); varyWidths(mesh, pic, 1); return { mesh, width: CELL * RIBBON }; },
      "mosaic-joined": () => { const { mesh } = mosaic(mask, work, 1, place); return { mesh, width: weaveZones(mesh, z, grid, inkOf, false) }; },
      "mosaic-shaded": () => { const { mesh } = mosaic(mask, work, 1, place); weaveZones(mesh, z, grid, inkOf); return { mesh, width: paintWidths(mesh, grid) }; },
    };
    for (const [name, job] of Object.entries(jobs)) {
      if (only && !only.split(",").includes(name)) continue;
      try {
        const t = performance.now();
        const { mesh, width } = await job();
        const ms = Math.round(performance.now() - t);
        const r = render(mesh, grid, width, width * 0.25);
        const file = `${OUT}/${input.name}-${kind}-${name}`;
        await savePng(file, r.svg, px);
        const traces = name === "outline" ? outlines : drawn;
        await savePng(`${file}-mesh`, meshView(r.svg, mesh, traces, place, CELL), px);
        const fit = measureFit(mesh, traces, (p) => toCell(grid, p));
        await Bun.write(`${file}.json`, JSON.stringify(meshToProjectData(mesh, { ribbonWidth: width, crossingGap: width * 0.25 })));
        console.log(JSON.stringify({ image: input.name, kind, name, zones: z.ink.length, faces: r.faces, crossings: r.crossings, loops: r.loops, room: +r.room.toFixed(2), ms, ...fit }));
      } catch (e) {
        console.log(JSON.stringify({ image: input.name, kind, name, error: (e as Error).message }));
      }
    }
  }
}
