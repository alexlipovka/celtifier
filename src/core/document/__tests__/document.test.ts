import { describe, expect, test } from "bun:test";
import {
  addLayer,
  createDocument,
  createImageLayer,
  createKnotLayer,
  deserializeDocument,
  deserializeProjectFile,
  duplicateLayer,
  generateMatrixMesh,
  getEditedKnotLayer,
  meshToProjectData,
  moveLayer,
  removeLayer,
  serializeDocument,
  serializeProject,
  withActiveLayer,
  withLayerProject,
  withLayerProps,
} from "../../index.ts";
import type { DocumentData, ProjectData } from "../../index.ts";

function project(rows = 2, cols = 2): ProjectData {
  return meshToProjectData(generateMatrixMesh({ rows, cols, width: 100, height: 100 }));
}

function withImage(document: DocumentData): DocumentData {
  return addLayer(document, createImageLayer({ assetId: "a1", x: 0, y: 0, width: 200, height: 100 }, document));
}

describe("document layers", () => {
  test("a new layer goes above the active one and becomes active", () => {
    const base = createDocument(project());
    const two = addLayer(base, createKnotLayer(project(3, 3), base));
    const three = addLayer(withActiveLayer(two, "knot-1"), createKnotLayer(project(), two));
    expect(three.layers.map((l) => l.id)).toEqual(["knot-1", "knot-3", "knot-2"]);
    expect(three.activeLayerId).toBe("knot-3");
    expect(three.layers.map((l) => l.name)).toEqual(["Knot 1", "Knot 3", "Knot 2"]);
  });

  test("edits go to the knot below an active image", () => {
    const base = createDocument(project());
    const doc = withImage(addLayer(base, createKnotLayer(project(3, 3), base)));
    expect(doc.activeLayerId).toBe("image-3");
    expect(getEditedKnotLayer(doc).id).toBe("knot-2");
    expect(getEditedKnotLayer(moveLayer(doc, "image-3", 0)).id).toBe("knot-1");
  });

  test("the last knot layer cannot be removed", () => {
    const doc = withImage(createDocument(project()));
    expect(removeLayer(doc, "knot-1")).toBe(doc);
    const withoutImage = removeLayer(doc, "image-2");
    expect(withoutImage.layers.map((l) => l.id)).toEqual(["knot-1"]);
    expect(withoutImage.activeLayerId).toBe("knot-1");
  });

  test("moving, duplicating and changing properties", () => {
    const base = createDocument(project());
    const doc = addLayer(base, createKnotLayer(project(), base));
    expect(moveLayer(doc, "knot-2", 0).layers.map((l) => l.id)).toEqual(["knot-2", "knot-1"]);
    expect(moveLayer(doc, "knot-2", 1)).toBe(doc);
    const copied = duplicateLayer(doc, "knot-1");
    expect(copied.layers.map((l) => l.name)).toEqual(["Knot 1", "Knot 1 copy", "Knot 2"]);
    expect(copied.activeLayerId).toBe(copied.layers[1]!.id);
    expect(withLayerProps(doc, "knot-1", { opacity: 2 }).layers[0]!.opacity).toBe(1);
    expect(withLayerProps(doc, "knot-1", { opacity: 1 })).toBe(doc);
    expect(withActiveLayer(doc, "knot-1").layers).toBe(doc.layers);
  });

  test("a new background colour reaches every knot layer", () => {
    const base = createDocument(project());
    const doc = addLayer(base, createKnotLayer(project(), base));
    const p = getEditedKnotLayer(doc).project;
    const next = withLayerProject(doc, "knot-2", { ...p, style: { ...p.style, backgroundColor: "#123456" } });
    expect(next.layers.map((l) => l.kind === "knot" && l.project.style.backgroundColor)).toEqual(["#123456", "#123456"]);
  });
});

describe("document files", () => {
  test("a lone default knot layer is saved as a single-knot project file", () => {
    const p = project();
    const doc = createDocument(p);
    expect(serializeDocument(doc)).toBe(serializeProject(p));
    expect(deserializeDocument(serializeDocument(doc)).document).toEqual(doc);
  });

  test("layers, their properties and used assets round-trip", () => {
    const base = withImage(createDocument(project()));
    const doc = withLayerProps(addLayer(base, createKnotLayer(project(3, 2), base)), "image-2", {
      opacity: 0.4,
      visible: false,
    });
    const assets = {
      a1: { name: "photo.png", dataUrl: "data:image/png;base64,AAAA" },
      unused: { name: "x.png", dataUrl: "data:image/png;base64,BBBB" },
    };
    const file = deserializeDocument(serializeDocument(doc, assets));
    expect(file.document).toEqual(doc);
    expect(file.assets).toEqual({ a1: assets.a1 });
    expect(deserializeProjectFile(serializeDocument(doc))).toEqual(getEditedKnotLayer(doc).project);
  });

  test("rejects broken documents", () => {
    const doc = JSON.parse(serializeDocument(withImage(createDocument(project()))));
    expect(() => deserializeDocument({ ...doc, version: 4 })).toThrow(/Unsupported project schema version/);
    expect(() => deserializeDocument({ ...doc, activeLayerId: "nope" })).toThrow(/unknown layer/);
    expect(() => deserializeDocument({ ...doc, layers: [doc.layers[1]] })).toThrow(/at least one knot layer/);
    expect(() => deserializeDocument({ ...doc, layers: [doc.layers[0], doc.layers[0]] })).toThrow(/Duplicate layer id/);
    expect(() => deserializeDocument({ ...doc, layers: [{ ...doc.layers[0], opacity: 3 }] })).toThrow(/opacity/);
    expect(() => deserializeDocument({ ...doc, assets: { a1: { name: "x", dataUrl: "javascript:1" } } })).toThrow(
      /image data URL/,
    );
  });
});
