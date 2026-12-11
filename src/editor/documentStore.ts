import { create } from "zustand";
import type { Mutate, StoreApi, UseBoundStore } from "zustand";
import { temporal } from "zundo";
import type { TemporalState } from "zundo";
import { resolveRibbonParams } from "../core/index.ts";
import type { ProjectData, RibbonParams } from "../core/index.ts";
import { KnotPipeline, createInitialProject } from "./pipeline.ts";
import type { DerivedKnotState } from "./pipeline.ts";

export interface DocumentTemporalSlice {
  readonly project: ProjectData;
}

export interface DocumentStoreState {
  readonly project: ProjectData;
  readonly inTransaction: boolean;
  getDerived: () => DerivedKnotState;
  setProject: (next: ProjectData) => void;
  setRibbonParams: (patch: Partial<RibbonParams>) => void;
  beginTransaction: () => void;
  updateProjectLive: (next: ProjectData) => void;
  updateRibbonParamsLive: (patch: Partial<RibbonParams>) => void;
  commitTransaction: () => void;
  cancelTransaction: () => void;
  replaceProjectAndClearHistory: (next: ProjectData) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

export type DocumentStore = UseBoundStore<
  Mutate<StoreApi<DocumentStoreState>, [["temporal", StoreApi<TemporalState<DocumentTemporalSlice>>]]>
>;

function withResolvedRibbonPatch(
  project: ProjectData,
  patch: Partial<RibbonParams>,
): ProjectData {
  const nextRibbon = resolveRibbonParams({ ...project.ribbon, ...patch });
  return { ...project, ribbon: nextRibbon };
}

/** Create an undoable canonical document store backed by Zundo temporal history and an internal KnotPipeline. */
export function createDocumentStore(initialProject?: ProjectData): DocumentStore {
  const pipeline = new KnotPipeline();
  const initial = initialProject ?? createInitialProject();
  let txStartProject: ProjectData | null = null;

  const store: DocumentStore = create<DocumentStoreState>()(
    temporal(
      (set, get) => {
        const getTemporal = (): TemporalState<DocumentTemporalSlice> => store.temporal.getState();

        const setPausedProject = (next: ProjectData, extra?: Partial<DocumentStoreState>): void => {
          const temporalStore = getTemporal();
          const wasTracking = temporalStore.isTracking;
          if (wasTracking) {
            temporalStore.pause();
          }
          set(extra ? { project: next, ...extra } : { project: next });
          if (wasTracking) {
            temporalStore.resume();
          }
        };

        return {
          project: initial,
          inTransaction: false,
          getDerived: (): DerivedKnotState => pipeline.evaluate(get().project),
          setProject: (next: ProjectData): void => {
            if (next === get().project) {
              return;
            }
            set({ project: next });
          },
          setRibbonParams: (patch: Partial<RibbonParams>): void => {
            get().setProject(withResolvedRibbonPatch(get().project, patch));
          },
          beginTransaction: (): void => {
            if (get().inTransaction) {
              return;
            }
            txStartProject = get().project;
            getTemporal().pause();
            set({ inTransaction: true });
          },
          updateProjectLive: (next: ProjectData): void => {
            if (next === get().project) {
              return;
            }
            setPausedProject(next);
          },
          updateRibbonParamsLive: (patch: Partial<RibbonParams>): void => {
            get().updateProjectLive(withResolvedRibbonPatch(get().project, patch));
          },
          commitTransaction: (): void => {
            if (!get().inTransaction || txStartProject === null) {
              return;
            }
            const startProject = txStartProject;
            const finalProject = get().project;
            txStartProject = null;

            if (finalProject === startProject) {
              set({ inTransaction: false });
              getTemporal().resume();
              return;
            }

            // Rewind to txStartProject while paused, then commit finalProject once so Zundo records 1 step.
            set({ project: startProject, inTransaction: false });
            getTemporal().resume();
            set({ project: finalProject });
          },
          cancelTransaction: (): void => {
            if (!get().inTransaction || txStartProject === null) {
              return;
            }
            const startProject = txStartProject;
            txStartProject = null;
            set({ project: startProject, inTransaction: false });
            getTemporal().resume();
          },
          replaceProjectAndClearHistory: (next: ProjectData): void => {
            const temporalStore = getTemporal();
            txStartProject = null;
            temporalStore.pause();
            set({ project: next, inTransaction: false });
            temporalStore.clear();
            temporalStore.resume();
          },
          undo: (): void => {
            getTemporal().undo();
          },
          redo: (): void => {
            getTemporal().redo();
          },
          canUndo: (): boolean => getTemporal().pastStates.length > 0,
          canRedo: (): boolean => getTemporal().futureStates.length > 0,
        };
      },
      {
        partialize: (state): DocumentTemporalSlice => ({ project: state.project }),
        equality: (past, curr) => past.project === curr.project,
      },
    ),
  );

  return store;
}

export const useDocumentStore: DocumentStore = createDocumentStore();
