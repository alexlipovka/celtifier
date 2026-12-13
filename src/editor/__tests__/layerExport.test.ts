import { describe, expect, test } from "bun:test";
import { combineSvgLayers, generateMatrixMesh, meshToProjectData, withLayerProps } from "../../core/index.ts";
import {
  addKnotLayer,
  createEditorContext,
  exportProjectFabricationSvg,
  exportProjectGlb,
  exportProjectStl,
  exportProjectSvg,
  getKnotBodies,
  selectLayer,
} from "../index.ts";

function twoLayerContext() {
  const ctx = createEditorContext();
  const single = exportProjectSvg(ctx);
  addKnotLayer(ctx);
  ctx.doc.getState().setProject({
    ...meshToProjectData(generateMatrixMesh({ rows: 2, cols: 2, width: 100, height: 100, origin: { x: 400, y: 0 } })),
    ribbon: ctx.doc.getState().project.ribbon,
  });
  return { ctx, single };
}

describe("exports with several knot layers", () => {
  test("a single opaque layer exports exactly as before layers", () => {
    const { ctx, single } = twoLayerContext();
    const doc = ctx.doc.getState();
    doc.setDocument(withLayerProps(doc.document, "knot-2", { visible: false }));
    expect(exportProjectSvg(ctx)).toBe(single);
    expect(single).not.toContain('class="layer"');
  });

  test("each visible knot layer is a group, bottom first, inside one view box", () => {
    const { ctx } = twoLayerContext();
    const doc = ctx.doc.getState();
    doc.setDocument(withLayerProps(doc.document, "knot-2", { opacity: 0.5, name: "Top <2>" }));
    const svg = exportProjectSvg(ctx);
    const groups = [...svg.matchAll(/<g id="(knot-\d)" class="layer" data-name="([^"]*)"( opacity="[^"]*")?>/g)];
    expect(groups.map((g) => [g[1], g[2], g[3]])).toEqual([
      ["knot-1", "Knot 1", undefined],
      ["knot-2", "Top &lt;2&gt;", ' opacity="0.5"'],
    ]);
    expect(svg.match(/<rect /g)).toHaveLength(1);
    expect(svg).toContain('id="knot-1-strand-0"');
    expect(svg).toContain('id="knot-2-strand-0"');
    const [x, , width] = /viewBox="([^"]+)"/.exec(svg)![1]!.split(" ").map(Number);
    expect(x!).toBeLessThan(-200);
    expect(x! + width!).toBeGreaterThan(500);
  });

  test("the fabrication export sizes the combined document once", () => {
    const { ctx } = twoLayerContext();
    const svg = exportProjectFabricationSvg(ctx, { unit: "mm", targetWidth: 120 });
    expect(svg.match(/class="layer"/g)).toHaveLength(2);
    expect(svg).toMatch(/<svg [^>]*width="120mm"/);
    expect(svg.match(/<svg /g)).toHaveLength(1);
  });

  test("layers without a view box cannot be combined", () => {
    expect(() => combineSvgLayers([{ id: "a", name: "A", svg: "<svg >\n</svg>" }])).toThrow(/viewBox/);
  });
});

describe("3D exports with several knot layers", () => {
  const triangles = (stl: Uint8Array): number => new DataView(stl.buffer).getUint32(80, true);

  test("STL holds every visible knot layer, or only the edited one with All Layers off", () => {
    const { ctx } = twoLayerContext();
    const both = triangles(exportProjectStl(ctx));
    ctx.ui.getState().setAllLayers3d(false);
    const top = triangles(exportProjectStl(ctx));
    selectLayer(ctx, "knot-1");
    const bottom = triangles(exportProjectStl(ctx));
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(0);
    expect(both).toBe(top + bottom);

    ctx.ui.getState().setAllLayers3d(true);
    const doc = ctx.doc.getState();
    doc.setDocument(withLayerProps(doc.document, "knot-2", { visible: false }));
    expect(triangles(exportProjectStl(ctx))).toBe(bottom);
  });

  test("GLB gets one named body per layer", async () => {
    const { ctx } = twoLayerContext();
    let names: string[] = [];
    await exportProjectGlb(ctx, {
      bodiesExporter: async (bodies) => {
        names = bodies.map((body) => body.name);
        return new Uint8Array();
      },
    });
    expect(names).toEqual(["Knot 1", "Knot 2"]);
    expect(getKnotBodies(ctx).map((body) => body.layer.id)).toEqual(["knot-1", "knot-2"]);
  });
});
