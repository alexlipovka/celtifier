import { describe, expect, test } from "bun:test";
import { createInitialProject } from "../pipeline.ts";
import { deserializeProject, generateMatrixMesh, meshToProjectData, serializeProject } from "../../core/index.ts";
import type { ProjectData } from "../../core/index.ts";
import { MOTIFS_STORAGE_KEY, createMotifStore } from "../motifStore.ts";
import { importProjectJson } from "../exportController.ts";
import { createEditorContext } from "../index.ts";
import { resetWorkspace } from "../persistence.ts";
import type { StorageAdapter } from "../persistence.ts";

function createMemoryStorage(): StorageAdapter {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const grid = (rows: number, cols: number): ProjectData =>
  meshToProjectData(generateMatrixMesh({ rows, cols, width: cols * 100, height: rows * 100 }));

function openStore(storage: StorageAdapter | null) {
  const store = createMotifStore();
  const warning = store.getState().open(storage);
  return { warning, library: store.getState, names: () => store.getState().motifs.map((c) => c.name) };
}

describe("motif library", () => {
  test("saved motifs come back after a reload, newest last", () => {
    const storage = createMemoryStorage();
    const { library, warning } = openStore(storage);
    expect(warning).toBeNull();
    expect(library().motifs).toEqual([]);

    const ring = grid(1, 3);
    expect(library().save("  Ring ", ring)).toEqual({ ok: true });
    expect(library().save("Panel", grid(2, 2))).toEqual({ ok: true });

    const reloaded = openStore(storage);
    expect(reloaded.warning).toBeNull();
    expect(reloaded.names()).toEqual(["Ring", "Panel"]);
    expect(reloaded.library().motifs[0]!.project).toEqual(deserializeProject(serializeProject(ring)));
    expect(new Set(reloaded.library().motifs.map((c) => c.id)).size).toBe(2);
  });

  test("renames and removals survive a reload and touch only the motif named", () => {
    const storage = createMemoryStorage();
    const { library } = openStore(storage);
    library().save("A", grid(1, 1));
    library().save("A", grid(1, 2));
    const [first, second] = library().motifs;

    expect(library().rename(second!.id, " B ")).toEqual({ ok: true });
    expect(openStore(storage).names()).toEqual(["A", "B"]);
    expect(library().remove(first!.id)).toEqual({ ok: true });
    expect(openStore(storage).names()).toEqual(["B"]);
    expect(library().rename(first!.id, "C").ok).toBe(false);
  });

  test("a blank name and a design without faces are refused", () => {
    const { library } = openStore(createMemoryStorage());
    expect(library().save("  ", grid(1, 1)).ok).toBe(false);
    expect(library().save("Empty", { ...grid(1, 1), vertices: [], faces: [], edgeStates: [] }).ok).toBe(false);
    library().save("A", grid(1, 1));
    expect(library().rename(library().motifs[0]!.id, " ").ok).toBe(false);
    expect(library().motifs.map((c) => c.name)).toEqual(["A"]);
  });

  test("a corrupt entry is skipped with a warning, and later edits keep it in storage", () => {
    const storage = createMemoryStorage();
    const { library } = openStore(storage);
    library().save("A", grid(1, 1));
    library().save("B", grid(1, 2));
    library().save("C", grid(1, 3));
    const entries = JSON.parse(storage.getItem(MOTIFS_STORAGE_KEY)!) as { project: { vertices: unknown } }[];
    entries[1]!.project.vertices = "gone";
    storage.setItem(MOTIFS_STORAGE_KEY, JSON.stringify([null, ...entries]));

    const reloaded = openStore(storage);
    expect(reloaded.names()).toEqual(["A", "C"]);
    expect(reloaded.warning).toBe("2 saved motifs could not be read and were skipped.");

    reloaded.library().save("D", grid(2, 1));
    expect(openStore(storage).names()).toEqual(["A", "C", "D"]);
    expect(JSON.parse(storage.getItem(MOTIFS_STORAGE_KEY)!)).toContainEqual(entries[1]);
  });

  test("an unreadable library warns and can be started again", () => {
    for (const raw of ["{oops", '{"a":1}']) {
      const storage = createMemoryStorage();
      storage.setItem(MOTIFS_STORAGE_KEY, raw);
      const { library, warning, names } = openStore(storage);
      expect(warning).not.toBeNull();
      expect(names()).toEqual([]);
      expect(library().save("A", grid(1, 1))).toEqual({ ok: true });
      expect(openStore(storage).names()).toEqual(["A"]);
    }
  });

  test("full storage fails the edit and leaves the library as it was", () => {
    const storage = createMemoryStorage();
    openStore(storage).library().save("A", grid(1, 1));
    const { library, names } = openStore({
      ...storage,
      setItem: () => {
        throw new Error("quota exceeded");
      },
    });
    const { id } = library().motifs[0]!;
    for (const result of [library().save("B", grid(1, 2)), library().rename(id, "B"), library().remove(id)]) {
      expect(result).toEqual({ ok: false, error: "Could not update saved motifs: quota exceeded" });
    }
    expect(names()).toEqual(["A"]);
  });

  test("missing or blocked storage never throws", () => {
    const missing = openStore(null);
    expect(missing.warning).toBeNull();
    expect(missing.library().save("A", grid(1, 1)).ok).toBe(false);

    const blocked = openStore({
      ...createMemoryStorage(),
      getItem: () => {
        throw new Error("denied");
      },
    });
    expect(blocked.warning).toContain("denied");
    expect(blocked.library().save("A", grid(1, 1)).ok).toBe(false);
    expect(blocked.names()).toEqual([]);
  });

  test("edits keep what another tab has saved since", () => {
    const storage = createMemoryStorage();
    const here = openStore(storage);
    const there = openStore(storage);
    there.library().save("There", grid(1, 1));
    here.library().save("Here", grid(1, 2));
    expect(here.names()).toEqual(["There", "Here"]);
    expect(openStore(storage).names()).toEqual(["There", "Here"]);
  });

  test("undo, import and reset leave the library alone", () => {
    const storage = createMemoryStorage();
    const ctx = createEditorContext(grid(2, 2));
    ctx.motifs.getState().open(storage);
    ctx.motifs.getState().save("Keep", grid(1, 1));
    const { motifs } = ctx.motifs.getState();
    expect(ctx.doc.getState().canUndo()).toBe(false);

    importProjectJson(ctx, serializeProject(createInitialProject()));
    resetWorkspace(ctx, storage);
    expect(ctx.motifs.getState().motifs).toBe(motifs);
    expect(openStore(storage).names()).toEqual(["Keep"]);
  });
});
