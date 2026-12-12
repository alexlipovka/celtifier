import { describe, expect, test } from "bun:test";
import {
  COONS_PATCH_PRESETS,
  DEFAULT_PROJECT_STYLE,
  DEFAULT_RIBBON_PARAMS,
  DEFAULT_RIBBON_STROKE_STYLE,
  PROJECT_SCHEMA_VERSION,
  buildKnotGeometry,
  createCoonsPatchPreset,
  deserializeProject,
  exportToSvg,
  generateCoonsPatchMesh,
  generateMatrixMesh,
  meshToProjectData,
  projectDataToMesh,
  serializeProject,
  solveKnot,
  solveSingleStrand,
  subdivideCatmullClark,
  validateCoonsPatch,
} from "../index.ts";
import type { HalfEdgeMesh, ProjectData, SvgExportOptions, Vec2 } from "../index.ts";

function edgeNear(mesh: HalfEdgeMesh, p: Vec2): string {
  return mesh.findNearestEdge(p)!.edge.id;
}

function renderSvg(mesh: HalfEdgeMesh, project: ProjectData, opts: SvgExportOptions = {}): string {
  const geometry = buildKnotGeometry(mesh, solveKnot(mesh), project.ribbon);
  return exportToSvg(geometry, { ribbonStroke: project.ribbonStroke, style: project.style, ...opts });
}

function strandPathData(mesh: HalfEdgeMesh): string {
  const geometry = buildKnotGeometry(mesh, solveKnot(mesh), DEFAULT_RIBBON_PARAMS);
  return JSON.stringify(geometry.strands);
}

/** 2x3 matrix with one interior wall carrying a pinched override and a pike boundary edge, both single bounces. */
function styledMatrix(): HalfEdgeMesh {
  const mesh = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
  const wall = edgeNear(mesh, { x: 150, y: 100 });
  mesh.setEdgeState(wall, "wall");
  mesh.setEdgeCornerStyle(wall, "pinched");
  mesh.setEdgeCornerStyle(edgeNear(mesh, { x: 150, y: 0 }), "pike");
  return mesh;
}

describe("Seam 1 Phase 3 — corner styles and overrides", () => {
  test("pinched and per-edge overrides change only the curves of their walls, clear on leaving wall, and survive JSON", () => {
    const plain = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    plain.setEdgeState(edgeNear(plain, { x: 150, y: 100 }), "wall");
    const styled = styledMatrix();
    expect(strandPathData(styled)).not.toBe(strandPathData(plain));

    // The global pinched style on an un-overridden mesh matches an override on every wall
    // once vertex corners stop inheriting it.
    const globalPinched = buildKnotGeometry(plain, solveKnot(plain), {
      ...DEFAULT_RIBBON_PARAMS,
      cornerStyle: "pinched",
      vertexCornerStyle: "round",
    });
    const everyWall = generateMatrixMesh({ rows: 2, cols: 3, width: 300, height: 200 });
    everyWall.setEdgeState(edgeNear(everyWall, { x: 150, y: 100 }), "wall");
    for (const e of everyWall.getEdges()) {
      if (everyWall.getEffectiveEdgeState(e.id) === "wall") everyWall.setEdgeCornerStyle(e.id, "pinched");
    }
    expect(JSON.stringify(buildKnotGeometry(everyWall, solveKnot(everyWall), DEFAULT_RIBBON_PARAMS).strands)).toBe(
      JSON.stringify(globalPinched.strands),
    );

    const project = meshToProjectData(styled, DEFAULT_RIBBON_PARAMS);
    expect(project.version).toBe(PROJECT_SCHEMA_VERSION);
    expect(project.cornerOverrides.map((o) => o.cornerStyle).sort()).toEqual(["pike", "pinched"]);
    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
    expect(strandPathData(projectDataToMesh(restored))).toBe(strandPathData(styled));

    // Flipping the wall back to cross drops its override; the boundary override stays.
    styled.setEdgeState(edgeNear(styled, { x: 150, y: 100 }), "cross");
    expect(meshToProjectData(styled).cornerOverrides.map((o) => o.cornerStyle)).toEqual(["pike"]);
    expect(() => styled.setEdgeCornerStyle(edgeNear(styled, { x: 150, y: 100 }), "sharp")).toThrow();
  });
});

describe("Seam 1 Phase 3 — styled SVG export and schema v2", () => {
  test("outlined and double exports keep the outer width, use the halo on transparent export, and round-trip byte-identically", () => {
    const mesh = styledMatrix();
    const base = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 12 });
    const cases: [ProjectData["ribbonStroke"], string, string][] = [
      [{ ...DEFAULT_RIBBON_STROKE_STYLE, ribbonStyle: "outlined", outlineWidth: 2 }, "ribbon-outline", "ribbon-fill"],
      [{ ...DEFAULT_RIBBON_STROKE_STYLE, ribbonStyle: "double", doubleGapRatio: 0.5 }, "ribbon-rails", "ribbon-slit"],
    ];
    for (const [ribbonStroke, outerClass, innerClass] of cases) {
      const project: ProjectData = {
        ...base,
        ribbonStroke,
        style: { ...DEFAULT_PROJECT_STYLE, colorMode: "palette", paletteId: "celtic", strandColors: { "0": "#123456" } },
      };
      const opaque = renderSvg(mesh, project, { backgroundColor: "#fdf6e3" });
      const transparent = renderSvg(mesh, project);
      for (const svg of [opaque, transparent]) {
        const outers = svg.match(new RegExp(`<path class="${outerClass}"[^>]*/>`, "g"))!;
        const inners = svg.match(new RegExp(`<path class="${innerClass}"[^>]*/>`, "g"))!;
        expect(outers.length).toBeGreaterThan(0);
        expect(inners).toHaveLength(outers.length);
        for (const p of outers) expect(p).toContain('stroke-width="12"');
      }
      expect(opaque).toContain("<rect");
      expect(transparent).not.toContain("<rect");
      if (ribbonStroke.ribbonStyle === "double") {
        expect(opaque).toContain('class="ribbon-slit" d');
        expect(opaque.match(/class="ribbon-slit"[^>]*stroke="#fdf6e3"/)).not.toBeNull();
        expect(transparent.match(/class="ribbon-slit"[^>]*stroke="#ffffff"/)).not.toBeNull();
      } else {
        expect(opaque).toContain('stroke="#123456"');
      }

      const restored = deserializeProject(serializeProject(project));
      expect(restored).toEqual(project);
      expect(renderSvg(projectDataToMesh(restored), restored, { backgroundColor: "#fdf6e3" })).toBe(opaque);
    }
  });

  test("interlaced export emits two-pass rail bridges, uses halo on transparent export, and round-trips byte-identically", () => {
    const mesh = styledMatrix();
    const base = meshToProjectData(mesh, { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 12, crossingGap: 3 });
    const project: ProjectData = {
      ...base,
      ribbonStroke: { ...DEFAULT_RIBBON_STROKE_STYLE, ribbonStyle: "interlaced", doubleGapRatio: 0.4, cornerJoin: "miter" },
      style: { ...DEFAULT_PROJECT_STYLE, colorMode: "palette", paletteId: "celtic", strandColors: { "0": "#123456" } },
    };
    const geometry = buildKnotGeometry(mesh, solveKnot(mesh), project.ribbon);

    const opaque = renderSvg(mesh, project, { backgroundColor: "#fdf6e3" });
    const transparent = renderSvg(mesh, project);

    for (const [svg, expectedHaloColor] of [
      [opaque, "#fdf6e3"],
      [transparent, "#ffffff"],
    ] as const) {
      const rails = svg.match(/<path class="ribbon-rail"[^>]*\/>/g)!;
      const halos = svg.match(/<path class="bridge-halo"[^>]*\/>/g)!;
      const bridgeRails = svg.match(/<path class="bridge-rail"[^>]*\/>/g)!;
      expect(rails).toHaveLength(2 * geometry.strands.length);
      expect(halos).toHaveLength(4 * geometry.bridges.length);
      expect(bridgeRails).toHaveLength(4 * geometry.bridges.length);
      for (const p of rails) {
        expect(p).toContain('stroke-width="3.6"');
        expect(p).toContain('stroke-linejoin="miter"');
        expect(p).toContain('stroke-miterlimit="2.5"');
      }
      for (const p of halos) {
        expect(p).toContain(`stroke="${expectedHaloColor}"`);
        expect(p).toContain('stroke-width="7.92"');
      }
    }
    expect(opaque).toContain('stroke="#123456"');
    expect(opaque).toContain("<rect");
    expect(transparent).not.toContain("<rect");

    const restored = deserializeProject(serializeProject(project));
    expect(restored).toEqual(project);
    expect(renderSvg(projectDataToMesh(restored), restored, { backgroundColor: "#fdf6e3" })).toBe(opaque);
  });

  test("a v1 document upgrades to v2 with default styling and re-serializes as lossless v2", () => {
    const v2 = meshToProjectData(generateMatrixMesh({ rows: 2, cols: 2 }), DEFAULT_RIBBON_PARAMS);
    const { cornerOverrides: _c, ribbonStroke: _r, style: _s, ...rest } = v2;
    const v1Json = JSON.stringify({ ...rest, version: 1 });

    const upgraded = deserializeProject(v1Json);
    expect(upgraded).toEqual(v2);
    const json = serializeProject(upgraded);
    expect(JSON.parse(json).version).toBe(2);
    expect(deserializeProject(json)).toEqual(upgraded);
    const mesh = projectDataToMesh(upgraded);
    expect(solveKnot(mesh).loopCount).toBe(solveKnot(projectDataToMesh(v2)).loopCount);
  });
});

describe("Seam 1 Phase 3 — generators, subdivision and solver", () => {
  test("every Coons preset generates a valid mesh that subdivides, solves to one strand and round-trips", () => {
    for (const preset of COONS_PATCH_PRESETS) {
      const controls = createCoonsPatchPreset(preset);
      const report = validateCoonsPatch({ rows: 3, cols: 4, controls });
      expect(report.valid).toBe(true);
      const mesh = generateCoonsPatchMesh({ rows: 3, cols: 4, controls });
      expect(mesh.getFaces()).toHaveLength(12);

      for (const boundaryMode of ["pinCorners", "smooth"] as const) {
        const sub = subdivideCatmullClark(mesh, { boundaryMode });
        expect(sub.getFaces()).toHaveLength(48);
        const result = solveSingleStrand(sub);
        expect(result.afterLoopCount).toBe(1);
        expect(solveKnot(sub).loopCount).toBe(1);
        const project = meshToProjectData(sub, DEFAULT_RIBBON_PARAMS);
        expect(deserializeProject(serializeProject(project))).toEqual(project);
      }
    }
  });

  test("a self-overlapping Coons patch is reported invalid and refuses to generate", () => {
    const controls = createCoonsPatchPreset("rectangle");
    const twisted = { ...controls, corners: [controls.corners[1], controls.corners[0], controls.corners[2], controls.corners[3]] as typeof controls.corners };
    expect(validateCoonsPatch({ rows: 2, cols: 2, controls: twisted }).valid).toBe(false);
    expect(() => generateCoonsPatchMesh({ rows: 2, cols: 2, controls: twisted })).toThrow(/invalid sub-quad/);
  });

  test("Pin Corners keeps the boundary, Smooth pulls it in, and overrides follow both split children", () => {
    const mesh = styledMatrix();
    const pinned = subdivideCatmullClark(mesh, { boundaryMode: "pinCorners" });
    const smooth = subdivideCatmullClark(mesh, { boundaryMode: "smooth" });
    const hasCorner = (m: HalfEdgeMesh) => m.getVertices().some((v) => v.x === 0 && v.y === 0);
    expect(hasCorner(pinned)).toBe(true);
    expect(hasCorner(smooth)).toBe(false);

    for (const out of [pinned, smooth]) {
      const project = meshToProjectData(out);
      const styles = project.cornerOverrides.map((o) => o.cornerStyle).sort();
      expect(styles).toEqual(["pike", "pike", "pinched", "pinched"]);
      const walls = out.getEdges().filter((e) => !out.isBoundaryEdge(e.id) && out.getEffectiveEdgeState(e.id) === "wall");
      expect(walls).toHaveLength(2);
    }
  });

  test("subdivision enforces the 4,000-face cap", () => {
    const mesh = generateMatrixMesh({ rows: 25, cols: 41 }); // 1025 faces -> 4100
    expect(() => subdivideCatmullClark(mesh)).toThrow(/4100 faces.*4000/);
    expect(subdivideCatmullClark(generateMatrixMesh({ rows: 25, cols: 40 })).getFaces()).toHaveLength(4000);
  });

  test("the solver merges a walled-off grid to one strand, clears overrides on flipped walls, and is deterministic", () => {
    const build = () => {
      const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 400, height: 400 });
      // A closed ring of walls around the centre 2x2 block isolates it.
      for (const p of [
        { x: 150, y: 100 }, { x: 250, y: 100 }, { x: 150, y: 300 }, { x: 250, y: 300 },
        { x: 100, y: 150 }, { x: 100, y: 250 }, { x: 300, y: 150 }, { x: 300, y: 250 },
      ]) {
        const id = edgeNear(mesh, p);
        mesh.setEdgeState(id, "wall");
        mesh.setEdgeCornerStyle(id, "sharp");
      }
      return mesh;
    };
    const mesh = build();
    const before = solveKnot(mesh).loopCount;
    expect(before).toBeGreaterThan(1);

    const result = solveSingleStrand(mesh);
    expect(result.beforeLoopCount).toBe(before);
    expect(result.afterLoopCount).toBe(1);
    expect(solveKnot(mesh).loopCount).toBe(1);
    expect(result.flips.some((f) => f.from === "wall" && f.to === "cross")).toBe(true);
    for (const flip of result.flips.filter((f) => f.from === "wall")) {
      expect(mesh.getEdgeCornerStyle(flip.edgeId)).toBeUndefined();
    }
    expect(solveSingleStrand(build()).flips).toEqual(result.flips);
  });
});
