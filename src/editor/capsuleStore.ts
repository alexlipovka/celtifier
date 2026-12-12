import { createStore } from "zustand/vanilla";
import { deserializeProject } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import type { StorageAdapter } from "./persistence.ts";

/** A motif saved in the browser to be stamped again. */
export interface Capsule {
  readonly id: string;
  readonly name: string;
  readonly project: ProjectData;
}

export type CapsuleResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export const CAPSULES_STORAGE_KEY = "celtifier:v2:capsules";

export interface CapsuleStoreState {
  readonly capsules: readonly Capsule[];
  /** Load the library kept in `storage` and keep later edits there; returns a warning when some of it is unreadable. */
  open: (storage: StorageAdapter | null) => string | null;
  save: (name: string, project: ProjectData) => CapsuleResult;
  rename: (id: string, name: string) => CapsuleResult;
  remove: (id: string) => CapsuleResult;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseEntries(raw: string | null): unknown[] {
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("expected a list of capsules");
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

/** The readable capsules among `entries`. A capsule's project never changes, so `known` ones are not parsed again. */
function readCapsules(entries: readonly unknown[], known: readonly Capsule[] = []): Capsule[] {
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
    throw new Error("a capsule needs a name");
  }
  return trimmed;
}

/** Not `crypto.randomUUID`, which is missing on plain-HTTP pages such as a dev server opened from a tablet. */
function createCapsuleId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Create the saved capsule library: apart from the document, so undo, import and reset leave it alone. */
export function createCapsuleStore() {
  return createStore<CapsuleStoreState>()((set, get) => {
    let storage: StorageAdapter | null = null;

    /** Edits what storage holds now, not the loaded list, so another tab's capsules and unreadable entries survive. */
    const edit = (change: (entries: readonly unknown[]) => readonly unknown[]): CapsuleResult => {
      try {
        if (storage === null) {
          throw new Error("browser storage is unavailable");
        }
        const entries = change(entriesToEdit(storage.getItem(CAPSULES_STORAGE_KEY)));
        storage.setItem(CAPSULES_STORAGE_KEY, JSON.stringify(entries));
        set({ capsules: readCapsules(entries, get().capsules) });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: `Could not update saved capsules: ${errorMessage(err)}` };
      }
    };

    return {
      capsules: [],

      open: (nextStorage) => {
        storage = nextStorage;
        try {
          const entries = parseEntries(storage?.getItem(CAPSULES_STORAGE_KEY) ?? null);
          const capsules = readCapsules(entries);
          set({ capsules });
          const skipped = entries.length - capsules.length;
          if (skipped === 0) {
            return null;
          }
          return skipped === 1
            ? "1 saved capsule could not be read and was skipped."
            : `${skipped} saved capsules could not be read and were skipped.`;
        } catch (err) {
          set({ capsules: [] });
          return `Saved capsules could not be read (${errorMessage(err)}).`;
        }
      },

      save: (name, project) =>
        edit((entries) => {
          if (project.faces.length === 0) {
            throw new Error("the design has no faces");
          }
          return [...entries, { id: createCapsuleId(), name: requireName(name), project: deserializeProject(project) }];
        }),

      rename: (id, name) =>
        edit((entries) => {
          if (!entries.some((entry) => hasId(entry, id))) {
            throw new Error("this capsule is no longer saved");
          }
          const nextName = requireName(name);
          return entries.map((entry) => (hasId(entry, id) ? { ...entry, name: nextName } : entry));
        }),

      remove: (id) => edit((entries) => entries.filter((entry) => !hasId(entry, id))),
    };
  });
}

export type CapsuleStore = ReturnType<typeof createCapsuleStore>;

export const useCapsuleStore = createCapsuleStore();
