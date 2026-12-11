import { afterEach, describe, expect, test } from "bun:test";
import { HalfEdgeMesh, generateMatrixMesh, meshToProjectData } from "../../core/index.ts";
import {
  createEditorContext,
  createInitialProject,
  exportProjectGlb,
  exportProjectStl,
} from "../index.ts";

const origFileReader = globalThis.FileReader;

function installTestFileReader(): void {
  if (typeof globalThis.FileReader !== "undefined") {
    return;
  }
  class TestFileReader {
    result: ArrayBuffer | null = null;
    onloadend: (() => void) | null = null;
    readAsArrayBuffer(blob: Blob): void {
      blob.arrayBuffer().then((buf) => {
        this.result = buf;
        this.onloadend?.();
      });
    }
  }
  (globalThis as unknown as { FileReader: unknown }).FileReader = TestFileReader;
}

afterEach(() => {
  (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
});

function parseGlb(bytes: Uint8Array): {
  magic: number;
  version: number;
  length: number;
  json: Record<string, unknown>;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const length = view.getUint32(8, true);
  const jsonChunkLen = view.getUint32(12, true);
  const jsonChunkType = view.getUint32(16, true);
  expect(jsonChunkType).toBe(0x4e4f534a); // "JSON"
  const jsonBytes = bytes.subarray(20, 20 + jsonChunkLen);
  const json = JSON.parse(new TextDecoder().decode(jsonBytes)) as Record<string, unknown>;
  return { magic, version, length, json };
}

describe("exportController — 3D STL & GLB export", () => {
  test("exportProjectStl uses UiStore extrusion3d settings and scales to targetWidthMm without loading Three.js", async () => {
    const controllerSource = await Bun.file(new URL("../exportController.ts", import.meta.url)).text();
    expect(controllerSource).not.toMatch(/from\s+["']three["']/);

    const ctx = createEditorContext(createInitialProject());
    ctx.ui.getState().setExtrusion3d({ profile: "flat", baseplate: "rectangle", quality: "draft" });

    const stl = exportProjectStl(ctx, { targetWidthMm: 120 });
    expect(stl).toBeInstanceOf(Uint8Array);
    expect(stl.byteLength).toBeGreaterThan(84);

    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    const triCount = view.getUint32(80, true);
    expect(stl.byteLength).toBe(84 + 50 * triCount);

    let minX = Infinity;
    let maxX = -Infinity;
    for (let t = 0; t < triCount; t++) {
      const off = 84 + t * 50;
      for (let v = 0; v < 3; v++) {
        const x = view.getFloat32(off + 12 + v * 12, true);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    expect(maxX - minX).toBeCloseTo(120, 2);

    // Empty project produces an 84-byte 0-triangle binary STL cleanly
    const emptyCtx = createEditorContext(meshToProjectData(new HalfEdgeMesh()));
    const emptyStl = exportProjectStl(emptyCtx);
    expect(emptyStl.byteLength).toBe(84);
    expect(new DataView(emptyStl.buffer).getUint32(80, true)).toBe(0);
  });

  test("exportProjectGlb dispatches resolved KnotMesh3d, strand colors, and targetWidthMm to GLB exporter", async () => {
    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 150 });
    const ctx = createEditorContext(meshToProjectData(mesh2x2));
    ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
    ctx.doc.getState().setStrandColorOverride(0, "#ff0000");
    ctx.ui.getState().setExtrusion3d({ profile: "dome", baseplate: "silhouette", quality: "draft" });

    let receivedTargetWidth: number | undefined;
    let receivedStrandColors: readonly string[] | undefined;
    let receivedHasBaseplate = false;

    const result = await exportProjectGlb(ctx, {
      targetWidthMm: 80,
      exporter: async (mesh3d, opts) => {
        receivedTargetWidth = opts?.targetWidthMm;
        receivedStrandColors = opts?.strandColors;
        receivedHasBaseplate = mesh3d.baseplate !== null;
        return new Uint8Array([1, 2, 3, 4]);
      },
    });

    expect(result).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(receivedTargetWidth).toBe(80);
    expect(receivedHasBaseplate).toBe(true);
    expect(receivedStrandColors?.[0]).toBe("#ff0000");
    expect(receivedStrandColors!.length).toBeGreaterThanOrEqual(2);
  });

  test("exportProjectGlb emits valid glTF 2.0 binary GLB preserving strand colors, baseplate, and meter scaling", async () => {
    installTestFileReader();

    const mesh2x2 = generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 150 });
    const ctx = createEditorContext(meshToProjectData(mesh2x2));
    ctx.doc.getState().setProjectStyle({ colorMode: "palette" });
    ctx.doc.getState().setStrandColorOverride(0, "#ff0000");
    ctx.ui.getState().setExtrusion3d({
      profile: "beveled",
      baseplate: "rectangle",
      quality: "draft",
    });

    const glb = await exportProjectGlb(ctx, { targetWidthMm: 150 });
    expect(glb).toBeInstanceOf(Uint8Array);
    expect(glb.byteLength).toBeGreaterThan(20);

    const parsed = parseGlb(glb);
    expect(parsed.magic).toBe(0x46546c67); // "glTF"
    expect(parsed.version).toBe(2);
    expect(parsed.length).toBe(glb.byteLength);

    const materials = parsed.json.materials as Array<{
      name?: string;
      pbrMetallicRoughness?: { baseColorFactor?: number[] };
    }>;
    const meshes = parsed.json.meshes as Array<{
      name?: string;
      primitives: Array<{ attributes: { POSITION: number } }>;
    }>;
    const accessors = parsed.json.accessors as Array<{ min?: number[]; max?: number[] }>;

    expect(meshes.length).toBeGreaterThanOrEqual(3); // 2 strands + baseplate
    expect(materials.some((m) => m.name === "Baseplate")).toBe(true);

    const strand1Mat = materials.find((m) => m.name === "Strand_1");
    expect(strand1Mat?.pbrMetallicRoughness?.baseColorFactor?.[0]).toBeCloseTo(1, 2);
    expect(strand1Mat?.pbrMetallicRoughness?.baseColorFactor?.[1]).toBeCloseTo(0, 2);

    // Overall X span across all POSITION accessors should be ~0.15m (150mm) and minY >= 0
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const m of meshes) {
      for (const prim of m.primitives) {
        const acc = accessors[prim.attributes.POSITION]!;
        if (acc.min && acc.max && acc.min.length === 3) {
          if (acc.min[0]! < minX) minX = acc.min[0]!;
          if (acc.max[0]! > maxX) maxX = acc.max[0]!;
          if (acc.min[1]! < minY) minY = acc.min[1]!;
        }
      }
    }
    expect(maxX - minX).toBeCloseTo(0.15, 3);
    expect(minY).toBeCloseTo(0, 4);
  });
});
