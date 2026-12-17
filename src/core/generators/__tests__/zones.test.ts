import { describe, expect, test } from "bun:test";
import { meshToProjectData, projectDataToMesh } from "../../export/index.ts";
import { solveKnot } from "../../knot/index.ts";
import { dist, isConvexPolygon, pointInPolygon, signedArea } from "../../math/index.ts";
import { HalfEdgeMesh } from "../../mesh/index.ts";
import {
  ZONE_FILLS,
  applyFills,
  estimateZoneCells,
  findZones,
  generateMatrixMesh,
  generateZoneMesh,
  getZoneTones,
  assembleZones,
  planZones,
  prepareZonePicture,
  rgbaToImageRaster,
  weaveZone,
  zoneAt,
} from "../index.ts";
import type { ImageRaster, ImageToneOptions, ZoneFill, ZoneOptions } from "../index.ts";

type Pixel = readonly [r: number, g: number, b: number, a?: number];

/** A picture of 192 x 144 whose pixel at each fraction of its size is `paint(x, y)`. */
function picture(paint: (x: number, y: number) => Pixel): ImageRaster {
  const [width, height] = [192, 144];
  const rgba = Array.from({ length: width * height }, (_, i) => {
    const [r, g, b, a = 255] = paint(((i % width) + 0.5) / width, (Math.floor(i / width) + 0.5) / height);
    return [r, g, b, a];
  }).flat();
  return rgbaToImageRaster(rgba, width, height);
}

const grey = (value: number, a = 255): Pixel => {
  const v = Math.round(value);
  return [v, v, v, a];
};

const twoAreas = picture((x) => grey(x < 0.5 ? 20 : 130));
const sphere = picture((x, y) => {
  const r = Math.hypot((x - 0.5) * 4, (y - 0.5) * 3);
  return grey(r > 1.35 ? 255 : 230 - 210 * Math.min(1, Math.hypot((x - 0.4) * 4, (y - 0.4) * 3) / 1.8));
});
const thinRing = picture((x, y) => grey(Math.abs(Math.hypot((x - 0.5) * 4, (y - 0.5) * 3) - 1) < 0.04 ? 0 : 255));

const LEFT = { x: 0.25, y: 0.5 };
const RIGHT = { x: 0.75, y: 0.5 };

function split(image: ImageRaster, options: ZoneOptions = {}, tone: ImageToneOptions = {}, detail = 24) {
  return findZones(image, prepareZonePicture(image, detail), tone, options);
}

function countParts(mesh: HalfEdgeMesh): number {
  const seen = new Set<string>();
  let parts = 0;
  for (const { id } of mesh.getFaces()) {
    if (seen.has(id)) {
      continue;
    }
    parts++;
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      for (const side of mesh.getFaceHalfEdges(stack.pop()!)) {
        const next = mesh.getHalfEdge(side.twin)!.face;
        if (next !== null && !seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
  }
  return parts;
}

describe("findZones", () => {
  test("separates areas of different tone, with more to cover in the darker one", () => {
    const zones = split(twoAreas, { steps: 2 });
    const [left, right] = [zoneAt(zones, LEFT), zoneAt(zones, RIGHT)];
    expect(zones.woven).toHaveLength(2);
    expect(zones.coverage[left]!).toBeGreaterThan(zones.coverage[right]!);
    expect(zones.touching[left]).toEqual([right]);
    expect(zones.middle[left]!.x).toBeCloseTo(0.25, 1);
  });

  test("splits by colour where tones are alike", () => {
    // Both are close to lightness 50.
    const image = picture((x) => (x < 0.5 ? [200, 70, 70] : [70, 130, 70]));
    const zones = split(image, { splitBy: "colour", steps: 2 });
    expect(zoneAt(zones, LEFT)).not.toBe(zoneAt(zones, RIGHT));
  });

  test("counts a raster without colour as grey", () => {
    const { rgb: _rgb, ...withoutColour } = twoAreas;
    expect(split(withoutColour, { steps: 2 }).labels).toEqual(split(twoAreas, { steps: 2 }).labels);
  });

  test("joins zones below the smallest size to a neighbour", () => {
    const spot = picture((x, y) => grey(Math.hypot((x - 0.5) * 4, (y - 0.5) * 3) < 0.35 ? 20 : 130));
    expect(split(spot, { steps: 2, smallestZone: 2 }).woven).toHaveLength(2);
    expect(split(spot, { steps: 2, smallestZone: 40 }).woven).toHaveLength(1);
  });

  test("leaves transparent parts as paper, whatever the edits and settings say", () => {
    const image = picture((x, y) => grey(60, Math.hypot((x - 0.5) * 4, (y - 0.5) * 3) < 0.3 || x > 0.9 ? 0 : 255));
    const hole = { x: 0.5, y: 0.5 };
    const zones = split(
      image,
      { smallestZone: 40, edits: [{ kind: "show", at: hole }, { kind: "merge", at: hole, to: LEFT }] },
      { invert: true },
    );
    expect(zones.woven[zoneAt(zones, hole)]).toBe(false);
    expect(zones.woven[zoneAt(zones, { x: 0.97, y: 0.5 })]).toBe(false);
    expect(zones.woven[zoneAt(zones, LEFT)]).toBe(true);
  });

  test("leaves zones at or below the background cutoff as paper", () => {
    const lighter = picture((x) => grey(x < 0.33 ? 255 : x < 0.5 ? 20 : 170));
    expect(split(lighter).woven[zoneAt(split(lighter), RIGHT)]).toBe(true);
    expect(split(lighter, {}, { background: 0.7 }).woven[zoneAt(split(lighter), RIGHT)]).toBe(false);
  });

  test("hides, shows and merges the zones at the edited points", () => {
    const bands = picture((x) => grey(x < 0.33 ? 20 : x < 0.66 ? 110 : 255));
    const [dark, middle, light] = [0.15, 0.5, 0.85].map((x) => ({ x, y: 0.5 })) as [typeof LEFT, typeof LEFT, typeof LEFT];
    const wovenAt = (options: ZoneOptions) => {
      const zones = split(bands, options);
      return [dark, middle, light].map((p) => zones.woven[zoneAt(zones, p)]);
    };
    expect(wovenAt({})).toEqual([true, true, false]);
    expect(wovenAt({ edits: [{ kind: "hide", at: dark }, { kind: "show", at: light }] })).toEqual([false, true, true]);

    const merged = split(bands, { edits: [{ kind: "merge", at: dark, to: middle }] });
    expect(zoneAt(merged, dark)).toBe(zoneAt(merged, middle));
    // Zones that do not touch stay apart.
    expect(split(bands, { edits: [{ kind: "merge", at: dark, to: light }] }).woven).toHaveLength(3);
  });

  test.each([16, 24, 48])("an edit stays on its zone at detail %p", (detail) => {
    const zones = split(twoAreas, { steps: 2, edits: [{ kind: "hide", at: LEFT }] }, {}, detail);
    expect([LEFT, RIGHT].map((p) => zones.woven[zoneAt(zones, p)])).toEqual([false, false]);
    const shown = split(twoAreas, { steps: 2, edits: [{ kind: "hide", at: LEFT }, { kind: "show", at: RIGHT }] }, {}, detail);
    expect([LEFT, RIGHT].map((p) => shown.woven[zoneAt(shown, p)])).toEqual([false, true]);
  });

  test("rejects options out of range", () => {
    expect(() => split(twoAreas, { steps: 1 })).toThrow("steps must be an integer >= 2");
    expect(() => split(twoAreas, { steps: 10 })).toThrow("steps must be at most 9");
    expect(() => split(twoAreas, { splitBy: "shape" as never })).toThrow("Invalid zone split");
  });
});

describe("generateZoneMesh", () => {
  const areas = { steps: 2, detail: 24, edits: [{ kind: "show", at: RIGHT }] } as const;

  test("weaves every zone as a part of its own, with all faces convex", () => {
    const mesh = generateZoneMesh(twoAreas, areas);
    expect(countParts(mesh)).toBe(2);
    for (const { id } of mesh.getFaces()) {
      expect(isConvexPolygon(mesh.getFaceVertices(id))).toBe(true);
    }
  });

  test("keeps every cell that was woven", () => {
    for (const image of [twoAreas, sphere]) {
      const zones = split(image);
      const woven = planZones(zones).map(weaveZone);
      const cells = woven.reduce((sum, zone) => sum + zone.cells.length, 0);
      expect(assembleZones(zones, woven, { width: 400, height: 300 }).mesh.getFaces()).toHaveLength(cells);
    }
  });

  /** Interlocking zones with wavy rims, narrow necks and deep hollows. */
  const wavy = (seed: number): ImageRaster =>
    picture((x, y) => {
      const wave = Math.sin(x * (11 + seed * 3) + seed) * 0.16 + Math.sin(x * (31 + seed * 7) + 1) * 0.06;
      return grey(y < 0.36 + wave ? 20 : y < 0.62 + wave * 0.8 ? 120 : y < 0.8 - wave * 0.6 ? 60 : 255);
    });

  test.each([
    [2, 28],
    [12, 20],
    [13, 20],
    [28, 28],
  ])("leaves room in every cell and keeps zones off each other (picture %p at detail %p)", (seed, detail) => {
    const jobs = planZones(split(wavy(seed), { steps: 4 }, {}, detail));
    const zones = jobs.map(weaveZone).map(({ points, cells }) => cells.map((cell) => cell.map((v) => points[v]!)));
    expect(zones.length).toBeGreaterThan(2);
    for (const corners of zones.flat()) {
      const shortest = Math.min(...corners.map((p, i) => dist(p, corners[(i + 1) % corners.length]!)));
      expect(shortest / Math.sqrt(Math.abs(signedArea(corners)))).toBeGreaterThan(0.3);
    }
    // Straight sides may graze the curve of the next zone, but no cell has its middle there.
    zones.forEach((own, k) => {
      const others = zones.filter((_, other) => other !== k).flat();
      for (const corners of own) {
        const middle = {
          x: corners.reduce((sum, p) => sum + p.x, 0) / corners.length,
          y: corners.reduce((sum, p) => sum + p.y, 0) / corners.length,
        };
        expect(others.some((other) => pointInPolygon(middle, other))).toBe(false);
      }
    });
  });

  test("makes cells smaller where the picture is darker", () => {
    const mesh = generateZoneMesh(twoAreas, areas);
    const centers = mesh.getFaces().map(({ id }) => mesh.getFaceCentroid(id).x);
    expect(centers.filter((x) => x < 0).length).toBeGreaterThan(1.5 * centers.filter((x) => x > 0).length);
  });

  test("covers the world size with its middle at the origin", () => {
    const xs = generateZoneMesh(twoAreas, { ...areas, width: 800, height: 600 }).getVertices().map((v) => v.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-400);
    expect(Math.min(...xs)).toBeLessThan(-380);
    expect(Math.max(...xs)).toBeLessThanOrEqual(400);
    expect(Math.max(...xs)).toBeGreaterThan(380);
  });

  test("gives the same mesh every time, and one that survives saving", () => {
    const data = meshToProjectData(generateZoneMesh(sphere, { widthVariability: 0.5 }));
    expect(meshToProjectData(generateZoneMesh(sphere, { widthVariability: 0.5 }))).toEqual(data);
    const reloaded = meshToProjectData(projectDataToMesh(JSON.parse(JSON.stringify(data))));
    expect(reloaded.faces).toEqual(data.faces);
    expect(reloaded.edgeStates).toEqual(data.edgeStates);
  });

  test("makes ribbons thicker in dark zones only when asked", () => {
    const widthsAt = (mesh: HalfEdgeMesh, isSide: (x: number) => boolean) =>
      mesh.getEdges().filter((e) => isSide(mesh.getEdgeMidpoint(e.id).x)).map((e) => e.widthScales?.[0] ?? 1);
    const plain = generateZoneMesh(twoAreas, areas);
    expect(widthsAt(plain, () => true).every((w) => w === 1)).toBe(true);
    const varied = generateZoneMesh(twoAreas, { ...areas, widthVariability: 1 });
    expect(Math.min(...widthsAt(varied, (x) => x < -100))).toBeGreaterThan(Math.max(...widthsAt(varied, (x) => x > 100)));
  });

  test("says what to change when nothing can be woven", () => {
    expect(() => generateZoneMesh(thinRing, { detail: 16 })).toThrow("too narrow to weave");
    expect(() => generateZoneMesh(picture(() => grey(255)))).toThrow("too light to build a knot from");
  });

  test("weaves a picture in one tone as tightly as that tone asks for", () => {
    const cellsOf = (value: number): number => generateZoneMesh(picture(() => grey(value)), { detail: 16 }).getFaces().length;
    expect(cellsOf(0)).toBeGreaterThan(400);
    expect(cellsOf(0)).toBe(cellsOf(40));
    expect(() => cellsOf(255)).toThrow("too light");
  });

  test("estimates the cells, and refuses more than can be edited before weaving them", () => {
    for (const image of [sphere, twoAreas]) {
      const zones = split(image, {}, {}, 32);
      const jobs = planZones(zones);
      const cells = jobs.map(weaveZone).reduce((sum, zone) => sum + zone.cells.length, 0);
      expect(estimateZoneCells(jobs) / cells).toBeCloseTo(1, 0.7);
    }
    const started = performance.now();
    expect(() => generateZoneMesh(picture(() => grey(0)), { detail: 72 })).toThrow(/cells are too many to edit .* lower Detail to \d+/);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test("weaves a flat subject on a transparent background", () => {
    const logo = picture((x, y) => grey(0, Math.hypot((x - 0.5) * 4, (y - 0.5) * 3) < 1.2 ? 255 : 0));
    expect(countParts(generateZoneMesh(logo))).toBe(1);
  });

  test("rejects options out of range", () => {
    expect(() => generateZoneMesh(sphere, { detail: 73 })).toThrow("detail must be at most 72");
    expect(() => generateZoneMesh(sphere, { shading: 2 })).toThrow("shading must be at most 1");
    expect(() => generateZoneMesh(sphere, { gap: -1 })).toThrow("gap must be a non-negative");
  });
});

describe("zone fills", () => {
  const grid = (cols: number, rows: number): HalfEdgeMesh => generateMatrixMesh({ cols, rows, width: 40 * cols, height: 40 * rows });
  const countStates = (mesh: HalfEdgeMesh): number[] =>
    ["wall", "straight"].map((state) => mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id) && e.state === state).length);

  // Per tile over 36, 16 or 9 of them, less the breaks that fall on the border of the grid.
  test.each<[ZoneFill, walls: number, straights: number]>([
    ["plain", 0, 0],
    ["braids", 6 * 12 - 12, 0],
    ["loops", 4 * 36 - 24, 0],
    ["rings", 3 * 16 - 4, 2 * 16 - 8],
    ["chains", 4 * 16, 16 - 4],
    ["hearts", 4 * 16 - 16, 16 - 4],
    ["medallions", 6 * 9, 4 * 9],
  ])("%s breaks a plain grid in a regular pattern", (fill, walls, straights) => {
    const mesh = grid(12, 12);
    expect(applyFills(mesh, () => fill)).toMatchObject([{ filled: fill === "plain" ? 0 : 144, cells: 144 }]);
    expect(countStates(mesh)).toEqual([walls, straights]);
  });

  test("the breaks repeat at the size of the tile", () => {
    const mesh = grid(12, 12);
    applyFills(mesh, () => "hearts");
    const at = (x: number, y: number) =>
      mesh.getEdges().find((e) => {
        const p = mesh.getEdgeMidpoint(e.id);
        return Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1;
      })!.state;
    const states = [0, 1, 2].flatMap((row) => [1, 2, 3].map((col) => at(120 + col * 40, 120 + row * 40 + 20)));
    expect(states.some((state) => state !== "cross")).toBe(true);
    expect([0, 1, 2].flatMap((row) => [1, 2, 3].map((col) => at(240 + col * 40, 240 + row * 40 + 20)))).toEqual(states);
  });

  test("fills both parts of a piece that irregular cells cut apart", () => {
    // Two grids of 4 x 4 joined by a triangle, which no tile can cross.
    const mesh = new HalfEdgeMesh();
    const corner = (dx: number): string[] =>
      Array.from({ length: 25 }, (_, i) => mesh.addVertex({ x: dx + (i % 5) * 10, y: Math.floor(i / 5) * 10 }).id);
    const [left, right] = [corner(0), corner(50)];
    for (const ids of [left, right]) {
      for (let i = 0; i < 16; i++) {
        const v = Math.floor(i / 4) * 5 + (i % 4);
        mesh.addFace([ids[v]!, ids[v + 1]!, ids[v + 6]!, ids[v + 5]!]);
      }
    }
    mesh.addFace([left[4]!, right[0]!, left[9]!]);
    mesh.addFace([right[0]!, right[5]!, left[9]!]);
    expect(applyFills(mesh, () => "loops")).toMatchObject([{ filled: 32, cells: 34 }]);
  });

  test.each([...ZONE_FILLS])("%s leaves no loop without a crossing over bent rows", (fill) => {
    const mesh = generateZoneMesh(sphere, { fills: { dark: fill, middle: fill, light: fill } });
    const loops = solveKnot(mesh).strands.filter(({ steps }) => steps.every((step) => step.transition !== "cross"));
    expect(loops).toHaveLength(0);
    expect(countStates(mesh)[0]! > 0).toBe(fill !== "plain");
  });

  test("fills only the zones of the chosen tone, and reports where nothing fits", () => {
    const options = { steps: 2, detail: 24, edits: [{ kind: "show", at: RIGHT }] } as const;
    const zones = split(twoAreas, options);
    expect(getZoneTones(zones)[zoneAt(zones, LEFT)]).toBe("dark");
    expect(getZoneTones(zones)[zoneAt(zones, RIGHT)]).toBe("light");

    const mesh = generateZoneMesh(twoAreas, { ...options, fills: { dark: "braids", middle: "rings", light: "plain" } });
    const walls = mesh.getEdges().filter((e) => e.state === "wall" && !mesh.isBoundaryEdge(e.id));
    expect(walls.length).toBeGreaterThan(20);
    expect(walls.every((e) => mesh.getEdgeMidpoint(e.id).x < 0)).toBe(true);

    const fills = { dark: "plain", middle: "plain", light: "medallions" } as const;
    const narrow = planZones(zones).map((job) => weaveZone({ ...job, size: 4, smallest: 4 }));
    expect(assembleZones(zones, narrow, { width: 400, height: 300 }, { fills }).unfilled).toEqual(["light"]);
    expect(assembleZones(zones, planZones(zones).map(weaveZone), { width: 400, height: 300 }, { fills }).unfilled).toEqual([]);
  });

  test("rejects an unknown fill", () => {
    const fills = { dark: "stripes", middle: "plain", light: "plain" } as never;
    expect(() => generateZoneMesh(twoAreas, { detail: 16, fills })).toThrow('Invalid zone fill "stripes"');
  });
});
