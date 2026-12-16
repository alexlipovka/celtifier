import { describe, expect, test } from "bun:test";
import { buildKnotFabricationOutlines } from "../../core/index.ts";
import {
  FabricationOutlineCache,
  createDocumentStore,
  createInitialProject,
} from "../index.ts";

describe("FabricationOutlineCache & DocumentStore lazy fabrication outlines", () => {
  test("never computes fabrication outlines during normal 2D pipeline evaluation until requested", () => {
    let buildCount = 0;
    const cache = new FabricationOutlineCache((geometry, options) => {
      buildCount += 1;
      return buildKnotFabricationOutlines(geometry, options);
    });
    const doc = createDocumentStore(createInitialProject());

    // Normal 2D editing & derived state evaluation must pay zero fabrication cost.
    doc.getState().getDerived();
    doc.getState().setRibbonParams({ ribbonWidth: 14 });
    doc.getState().getDerived();
    doc.getState().setProjectStyle({ colorMode: "palette" });
    doc.getState().getDerived();
    doc.getState().setRibbonStroke({ ribbonStyle: "double", doubleGapRatio: 0.3 });
    doc.getState().getDerived();
    expect(buildCount).toBe(0);

    // First lazy request computes once and caches across repeated calls.
    const first = cache.getOutlines(doc.getState().getDerived());
    const second = cache.getOutlines(doc.getState().getDerived());
    expect(buildCount).toBe(1);
    expect(second).toBe(first);

    // Style-only changes (colorMode, outlineColor) do not invalidate polygon cache.
    doc.getState().setProjectStyle({ inkColor: "#111111" });
    doc.getState().setRibbonStroke({ outlineColor: "#222222" });
    const afterStyle = cache.getOutlines(doc.getState().getDerived());
    expect(buildCount).toBe(1);
    expect(afterStyle).toBe(first);

    // Stroke geometry changes (ribbonStyle, doubleGapRatio, outlineWidth) invalidate cache.
    doc.getState().setRibbonStroke({ ribbonStyle: "outlined", outlineWidth: 2 });
    const afterOutlined = cache.getOutlines(doc.getState().getDerived());
    expect(buildCount).toBe(2);
    expect(afterOutlined).not.toBe(first);
    expect(afterOutlined.options.ribbonStroke.ribbonStyle).toBe("outlined");

    // Geometry edits (ribbonWidth) invalidate cache.
    doc.getState().setRibbonParams({ ribbonWidth: 18 });
    const afterWidth = cache.getOutlines(doc.getState().getDerived());
    expect(buildCount).toBe(3);
    expect(afterWidth).not.toBe(afterOutlined);

    // Fabrication option changes (cornerJoin, mergeSilhouette) invalidate cache.
    const merged = cache.getOutlines(doc.getState().getDerived(), {
      cornerJoin: "miter",
      mergeSilhouette: true,
    });
    expect(buildCount).toBe(4);
    expect(merged.strands).toHaveLength(1);
    expect(merged.strands[0]!.strandId).toBe("silhouette");

    doc.getState().setRibbonStroke({ endCap: "square" });
    cache.getOutlines(doc.getState().getDerived());
    doc.getState().setRibbonStroke({ miterLimit: 6 });
    expect(cache.getOutlines(doc.getState().getDerived()).options.miterLimit).toBe(6);
    expect(buildCount).toBe(6);
    doc.getState().setRibbonStroke({ endCap: "round" });
    cache.getOutlines(doc.getState().getDerived());
    expect(buildCount).toBe(7);
  });

  test("DocumentStore.getFabricationOutlines caches across calls and reflects undo/redo", () => {
    const doc = createDocumentStore(createInitialProject());
    const a = doc.getState().getFabricationOutlines();
    const b = doc.getState().getFabricationOutlines();
    expect(b).toBe(a);
    expect(a.strands).toHaveLength(1);

    doc.getState().setRibbonStroke({ ribbonStyle: "outlined", outlineWidth: 2 });
    const outlined = doc.getState().getFabricationOutlines();
    expect(outlined).not.toBe(a);
    expect(outlined.strands[0]!.layers.map((l) => l.role)).toEqual(["outline", "fill"]);

    doc.getState().undo();
    const afterUndo = doc.getState().getFabricationOutlines();
    expect(afterUndo.options.ribbonStroke.ribbonStyle).toBe("solid");
  });
});
