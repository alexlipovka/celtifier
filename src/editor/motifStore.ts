import { createStore } from "zustand/vanilla";
import { deserializeProject } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import type { ActionResult } from "./actionResult.ts";
import type { StorageAdapter } from "./persistence.ts";

/** A motif saved in the browser to be stamped again. */
export interface Motif {
  readonly id: string;
  readonly name: string;
  readonly project: ProjectData;
}

/** Not renamed with the rest: a new key would orphan the libraries browsers already hold. */
export const MOTIFS_STORAGE_KEY = "celtifier:v2:capsules";

export interface MotifStoreState {
  readonly motifs: readonly Motif[];
  /** Load the library kept in `storage` and keep later edits there; returns a warning when some of it is unreadable. */
  open: (storage: StorageAdapter | null) => string | null;
  save: (name: string, project: ProjectData) => ActionResult;
  rename: (id: string, name: string) => ActionResult;
  remove: (id: string) => ActionResult;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseEntries(raw: string | null): unknown[] {
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("expected a list of motifs");
  }
  return parsed;
}

/** Entries to edit; a library that cannot be parsed is started again, as `open` has already warned. */
function entriesToEdit(raw: string | null): unknown[] {
  try {
    return parseEntries(raw);
  } catch {
    return [];
  }
}

function hasId(entry: unknown, id: string): entry is Record<string, unknown> {
  return typeof entry === "object" && entry !== null && "id" in entry && entry.id === id;
}

/** The readable motifs among `entries`. A motif's project never changes, so `known` ones are not parsed again. */
function readMotifs(entries: readonly unknown[], known: readonly Motif[] = []): Motif[] {
  const projects = new Map(known.map((c) => [c.id, c.project]));
  return entries.flatMap((entry) => {
    const { id, name, project } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof name !== "string") {
      return [];
    }
    try {
      return [{ id, name, project: projects.get(id) ?? deserializeProject(project) }];
    } catch {
      return [];
    }
  });
}

function requireName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw new Error("a motif needs a name");
  }
  return trimmed;
}

/** Not `crypto.randomUUID`, which is missing on plain-HTTP pages such as a dev server opened from a tablet. */
function createMotifId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Create the saved motif library: apart from the document, so undo, import and reset leave it alone. */
export function createMotifStore() {
  return createStore<MotifStoreState>()((set, get) => {
    let storage: StorageAdapter | null = null;

    /** Edits what storage holds now, not the loaded list, so another tab's motifs and unreadable entries survive. */
    const edit = (change: (entries: readonly unknown[]) => readonly unknown[]): ActionResult => {
      try {
        if (storage === null) {
          throw new Error("browser storage is unavailable");
        }
        const entries = change(entriesToEdit(storage.getItem(MOTIFS_STORAGE_KEY)));
        storage.setItem(MOTIFS_STORAGE_KEY, JSON.stringify(entries));
        set({ motifs: readMotifs(entries, get().motifs) });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: `Could not update saved motifs: ${errorMessage(err)}` };
      }
    };

    return {
      motifs: [],

      open: (nextStorage) => {
        storage = nextStorage;
        try {
          const entries = parseEntries(storage?.getItem(MOTIFS_STORAGE_KEY) ?? null);
          const motifs = readMotifs(entries);
          set({ motifs });
          const skipped = entries.length - motifs.length;
          if (skipped === 0) {
            return null;
          }
          return skipped === 1
            ? "1 saved motif could not be read and was skipped."
            : `${skipped} saved motifs could not be read and were skipped.`;
        } catch (err) {
          set({ motifs: [] });
          return `Saved motifs could not be read (${errorMessage(err)}).`;
        }
      },

      save: (name, project) =>
        edit((entries) => {
          if (project.faces.length === 0) {
            throw new Error("the design has no faces");
          }
          return [...entries, { id: createMotifId(), name: requireName(name), project: deserializeProject(project) }];
        }),

      rename: (id, name) =>
        edit((entries) => {
          if (!entries.some((entry) => hasId(entry, id))) {
            throw new Error("this motif is no longer saved");
          }
          const nextName = requireName(name);
          return entries.map((entry) => (hasId(entry, id) ? { ...entry, name: nextName } : entry));
        }),

      remove: (id) => edit((entries) => entries.filter((entry) => !hasId(entry, id))),
    };
  });
}

export type MotifStore = ReturnType<typeof createMotifStore>;

export const useMotifStore = createMotifStore();
