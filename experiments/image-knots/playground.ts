/** Live dials for zones and graded flow: `bun playground.ts`, then open the address it prints. */
import { meshToProjectData } from "../../src/core/index.ts";
import type { HalfEdgeMesh } from "../../src/core/index.ts";
import { INPUTS, ensureInputs } from "./inputs.ts";
import { CELL, render, toWorld } from "./lib.ts";
import { meshView } from "./meshView.ts";
import { MOTIFS } from "./motifs.ts";
import type { Motif } from "./motifs.ts";
import { DETAIL, DEFAULT_DRIFT, DEFAULT_GAP, DEFAULT_SMOOTHNESS, DEFAULT_TIDY, RIBBON, gradedMesh, readPicture, varyWidths, weaveMotifs, zonesView } from "./shade.ts";
import type { Picture } from "./shade.ts";
import type { ZoneEdit } from "./zones.ts";

await ensureInputs();
const page = (await Bun.file(`${import.meta.dir}/playground.html`).text()).replace("/*PICTURES*/[]", JSON.stringify(INPUTS.map((i) => i.name))).replace("/*MOTIFS*/[]", JSON.stringify(Object.keys(MOTIFS)));

/** Remembers the most recent results. Failed and interrupted ones are forgotten. */
class Recent<T> {
  private readonly kept = new Map<string, Promise<T>>();
  constructor(private readonly limit: number) {}
  get(key: string, make: () => Promise<T>): Promise<T> {
    const value = this.kept.get(key) ?? make();
    this.kept.delete(key);
    this.kept.set(key, value);
    value.catch(() => { if (this.kept.get(key) === value) this.kept.delete(key); });
    if (this.kept.size > this.limit) this.kept.delete(this.kept.keys().next().value!);
    return value;
  }
}
const pictures = new Recent<Picture>(30);
const meshes = new Recent<HalfEdgeMesh>(12);
let weaving = new AbortController();
let weavingKey = "";

function readEdits(raw: string | null): ZoneEdit[] {
  const given: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(given)) throw new Error("Edits must be a list");
  return given.slice(0, 500).map((e: Record<string, unknown>): ZoneEdit => {
    const [x, y, toX, toY] = [e.x, e.y, e.toX, e.toY].map(Number) as [number, number, number, number];
    if (e.kind === "merge" && [x, y, toX, toY].every(Number.isFinite)) return { kind: "merge", x, y, toX, toY };
    if ((e.kind === "show" || e.kind === "hide") && Number.isFinite(x) && Number.isFinite(y)) return { kind: e.kind, x, y };
    throw new Error("Unknown zone edit");
  });
}

function readDials(url: URL) {
  const number = (name: string, low: number, high: number, fallback: number): number => {
    const raw = url.searchParams.get(name);
    const v = raw === null || raw === "" ? NaN : Number(raw);
    return Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : fallback;
  };
  const motif = (name: string): Motif | null => Object.entries(MOTIFS).find(([known]) => known === url.searchParams.get(name))?.[1] ?? null;
  const input = INPUTS.find((i) => i.name === url.searchParams.get("image"));
  if (!input) throw new Error("Unknown picture");
  return {
    input,
    detail: Math.round(number("detail", 16, 72, DETAIL)),
    zones: {
      method: url.searchParams.get("method") === "colour" ? ("colour" as const) : ("tone" as const),
      levels: Math.round(number("levels", 2, 9, 3)),
      minArea: number("minArea", 1, 40, 5),
      brightness: number("brightness", -0.6, 0.6, 0),
      contrast: number("contrast", 0.4, 2.5, 1),
      edits: readEdits(url.searchParams.get("edits")),
    },
    weave: { gap: number("gap", 0, 5, DEFAULT_GAP), shading: number("shading", 0, 1, 1), smoothness: number("smoothness", 1, 8, DEFAULT_SMOOTHNESS), drift: number("drift", 0, 40, DEFAULT_DRIFT), tidy: number("tidy", 0, 40, DEFAULT_TIDY) },
    motifs: [motif("dark"), motif("middle"), motif("light")] as const,
    width: number("width", 0, 1, 0),
  };
}
type Dials = ReturnType<typeof readDials>;

const pictureKey = ({ input, detail, zones }: Dials): string => JSON.stringify([input.name, detail, zones]);
const getPicture = (d: Dials): Promise<Picture> => pictures.get(pictureKey(d), () => readPicture(d.input, d.zones, d.detail));

async function getMesh(d: Dials): Promise<{ pic: Picture; mesh: HalfEdgeMesh }> {
  const pic = await getPicture(d);
  const key = `${pictureKey(d)},${JSON.stringify(d.weave)}`;
  // One weave at a time: a newer one for other settings interrupts it.
  if (key !== weavingKey) {
    weaving.abort();
    weaving = new AbortController();
    weavingKey = key;
  }
  const { signal } = weaving;
  const mesh = await meshes.get(key, () => gradedMesh(pic, d.weave, signal));
  if (mesh.getFaces().length === 0) throw new Error("Every zone is too narrow to weave; try more detail, fewer steps or less space between zones");
  weaveMotifs(mesh, pic, d.motifs);
  varyWidths(mesh, pic, d.width);
  return { pic, mesh };
}

const svgReply = (svg: string, pic: Picture): Response =>
  new Response(svg, { headers: { "content-type": "image/svg+xml", "x-zones": String(pic.zones.ink.filter((_, z) => pic.shown(z)).length) } });

async function drawKnot(req: Request, withMesh: boolean): Promise<Response> {
  const { pic, mesh } = await getMesh(readDials(new URL(req.url)));
  // One decimal is a 500th of a cell; full precision only makes the reply many times as large.
  const svg = render(mesh, pic.grid, CELL * RIBBON, CELL * RIBBON * 0.25, {}, false).svg.replace(/-?\d+\.\d{2,}/g, (v) => String(Math.round(Number(v) * 10) / 10));
  return svgReply(withMesh ? meshView(svg, mesh, pic.zones.outlines, (p) => toWorld(pic.grid, p), CELL) : svg, pic);
}

const server = Bun.serve({
  hostname: "localhost",
  port: Number(process.env.PORT ?? 4321),
  idleTimeout: 120,
  routes: {
    "/": new Response(page, { headers: { "content-type": "text/html" } }),
    "/zones": async (req) => {
      const pic = await getPicture(readDials(new URL(req.url)));
      return svgReply(zonesView(pic), pic);
    },
    "/knot": (req) => drawKnot(req, false),
    "/mesh": (req) => drawKnot(req, true),
    "/project": async (req) => {
      const { mesh } = await getMesh(readDials(new URL(req.url)));
      return Response.json(meshToProjectData(mesh, { ribbonWidth: CELL * RIBBON, crossingGap: CELL * RIBBON * 0.25 }));
    },
  },
  error: (e) => new Response(e.name === "AbortError" ? "Interrupted by newer settings" : e.message, { status: e.name === "AbortError" ? 409 : 500 }),
});
console.log(`Image knots playground: ${server.url}`);
