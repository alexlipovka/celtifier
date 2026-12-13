import { describe, expect, test } from "bun:test";
import { addLayer, createImageLayer, createKnotLayer, generateMatrixMesh, meshToProjectData, withActiveLayer } from "../../core/index.ts";
import { createDocumentStore } from "../documentStore.ts";

function project(rows: number, cols: number) {
  return meshToProjectData(generateMatrixMesh({ rows, cols, width: 100, height: 100 }));
}

function twoLayerStore() {
  const store = createDocumentStore(project(2, 2));
  const { document, setDocument } = store.getState();
  setDocument(addLayer(document, createKnotLayer(project(3, 3), document)));
  return store;
}

describe("document store layers", () => {
  test("project follows the active layer and edits stay in it", () => {
    const store = twoLayerStore();
    expect(store.getState().project.faces).toHaveLength(9);
    store.getState().setRibbonParams({ ribbonWidth: 7 });
    const [bottom, top] = store.getState().document.layers;
    expect(top?.kind === "knot" && top.project.ribbon.ribbonWidth).toBe(7);
    expect(bottom?.kind === "knot" && bottom.project.ribbon.ribbonWidth).not.toBe(7);

    store.getState().setDocument(withActiveLayer(store.getState().document, "knot-1"));
    expect(store.getState().project.faces).toHaveLength(4);
    expect(store.getState().getDerived().mesh.getFaces()).toHaveLength(4);
    expect(store.getState().getLayerDerived("knot-2")!.mesh.getFaces()).toHaveLength(9);
    expect(store.getState().getLayerDerived("nope")).toBeNull();
  });

  test("switching layers is not an undo step, and undo brings project back in step", () => {
    const store = twoLayerStore();
    const steps = store.temporal.getState().pastStates.length;
    store.getState().setDocument(withActiveLayer(store.getState().document, "knot-1"));
    expect(store.temporal.getState().pastStates).toHaveLength(steps);

    store.getState().undo();
    expect(store.getState().document.layers).toHaveLength(1);
    expect(store.getState().project).toBe(store.getState().getDerived().project);
    expect(store.getState().project.faces).toHaveLength(4);
    store.getState().redo();
    expect(store.getState().document.layers).toHaveLength(2);
    expect(store.getState().document.activeLayerId).toBe("knot-1");
    expect(store.getState().project.faces).toHaveLength(4);
  });

  test("a live edit of one layer commits as one step", () => {
    const store = twoLayerStore();
    const steps = store.temporal.getState().pastStates.length;
    store.getState().beginTransaction();
    store.getState().updateRibbonParamsLive({ ribbonWidth: 5 });
    store.getState().updateRibbonParamsLive({ ribbonWidth: 6 });
    store.getState().commitTransaction();
    expect(store.temporal.getState().pastStates).toHaveLength(steps + 1);
    expect(store.getState().project.ribbon.ribbonWidth).toBe(6);
    store.getState().undo();
    expect(store.getState().project.ribbon.ribbonWidth).not.toBe(6);
    expect(store.getState().document.layers).toHaveLength(2);
  });

  test("versions of different layers never coincide", () => {
    const store = twoLayerStore();
    const a = store.getState().getLayerDerived("knot-1")!;
    const b = store.getState().getLayerDerived("knot-2")!;
    expect(a.geometryVersion).not.toBe(b.geometryVersion);
    expect(a.meshVersion).not.toBe(b.meshVersion);
  });

  test("while an image is active, edits go to the knot below it", () => {
    const store = twoLayerStore();
    const { document, setDocument } = store.getState();
    setDocument(addLayer(document, createImageLayer({ assetId: "a", x: 0, y: 0, width: 10, height: 10 }, document)));
    expect(store.getState().project.faces).toHaveLength(9);
  });
});
