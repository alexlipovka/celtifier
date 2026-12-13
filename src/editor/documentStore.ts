import { create } from "zustand";
import type { Mutate, StoreApi, UseBoundStore } from "zustand";
import { temporal } from "zundo";
import type { TemporalState } from "zundo";
import {
  projectDataToMesh,
  resolveProjectStyle,
  resolveRibbonParams,
  resolveRibbonStrokeStyle,
  solveSingleStrand,
  subdivideCatmullClark,
} from "../core/index.ts";
import type {
  CatmullClarkOptions,
  HalfEdgeMesh,
  KnotFabricationResult,
  ProjectData,
  ProjectStyle,
  RibbonParams,
  RibbonStrokeStyle,
  SingleStrandOptions,
  SingleStrandResult,
} from "../core/index.ts";
import { FabricationOutlineCache } from "./fabricationCache.ts";
import type { FabricationCacheOptions } from "./fabricationCache.ts";
import { withMesh, withoutProjectTurnPositions, withoutWidthOverrides } from "./projectEdits.ts";
import { KnotPipeline, createInitialProject } from "./pipeline.ts";
import type { DerivedKnotState } from "./pipeline.ts";

export interface DocumentTemporalSlice {
  readonly project: ProjectData;
}

export type SubdivisionResult =
  | { readonly ok: true; readonly faceCount: number }
  | { readonly ok: false; readonly error: string };

export interface DocumentStoreState {
  readonly project: ProjectData;
  readonly inTransaction: boolean;
  getDerived: () => DerivedKnotState;
  getFabricationOutlines: (options?: FabricationCacheOptions) => KnotFabricationResult;
  setProject: (next: ProjectData) => void;
  setRibbonParams: (patch: Partial<RibbonParams>) => void;
  setProjectStyle: (patch: Partial<ProjectStyle>) => void;
  setStrandColorOverride: (strandIndex: number, color: string | null) => void;
  setRibbonStroke: (patch: Partial<RibbonStrokeStyle>) => void;
  /** Clear every painted Bend and Corner style and put every moved turn back at rest. */
  resetAllShapeOverrides: () => void;
  resetAllWidthOverrides: () => void;
  /** Flip edges so each mesh component carries one strand; returns the solver report (no step if no flips). */
  applySingleStrandSolver: () => SingleStrandResult;
  /** Like `applySingleStrandSolver`, but only welded seams may flip, so several strands can remain. */
  openSeamDoors: () => SingleStrandResult;
  /** Set every welded seam back to `wall` (no step if they all are). */
  closeSeamDoors: () => void;
  applyCatmullClarkSubdivision: (options?: CatmullClarkOptions) => SubdivisionResult;
  beginTransaction: () => void;
  updateProjectLive: (next: ProjectData) => void;
  updateRibbonParamsLive: (patch: Partial<RibbonParams>) => void;
  updateProjectStyleLive: (patch: Partial<ProjectStyle>) => void;
  updateRibbonStrokeLive: (patch: Partial<RibbonStrokeStyle>) => void;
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

function withStylePatch(project: ProjectData, patch: Partial<ProjectStyle>): ProjectData {
  return { ...project, style: resolveProjectStyle({ ...project.style, ...patch }) };
}

function withStrokePatch(project: ProjectData, patch: Partial<RibbonStrokeStyle>): ProjectData {
  return { ...project, ribbonStroke: resolveRibbonStrokeStyle({ ...project.ribbonStroke, ...patch }) };
}

function withStrandColorOverride(project: ProjectData, strandIndex: number, color: string | null): ProjectData {
  if (!Number.isInteger(strandIndex) || strandIndex < 0) {
    throw new Error(`strandIndex must be a non-negative integer, received ${String(strandIndex)}`);
  }
  const key = String(strandIndex);
  const { [key]: _previous, ...rest } = project.style.strandColors;
  return withStylePatch(project, { strandColors: color === null ? rest : { ...rest, [key]: color } });
}

/** Create an undoable canonical document store backed by Zundo temporal history and an internal KnotPipeline. */
export function createDocumentStore(initialProject?: ProjectData): DocumentStore {
  const pipeline = new KnotPipeline();
  const fabricationCache = new FabricationOutlineCache();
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

        const joinStrands = (
          optionsFor: (mesh: HalfEdgeMesh) => SingleStrandOptions | undefined,
        ): SingleStrandResult => {
          const project = get().project;
          const mesh = projectDataToMesh(project);
          const result = solveSingleStrand(mesh, optionsFor(mesh));
          if (result.flips.length > 0) {
            get().setProject(withMesh(project, mesh));
          }
          return result;
        };

        return {
          project: initial,
          inTransaction: false,
          getDerived: (): DerivedKnotState => pipeline.evaluate(get().project),
          getFabricationOutlines: (options?: FabricationCacheOptions): KnotFabricationResult =>
            fabricationCache.getOutlines(get().getDerived(), options),
          setProject: (next: ProjectData): void => {
            if (next === get().project) {
              return;
            }
            set({ project: next });
          },
          setRibbonParams: (patch: Partial<RibbonParams>): void => {
            get().setProject(withResolvedRibbonPatch(get().project, patch));
          },
          setProjectStyle: (patch: Partial<ProjectStyle>): void => {
            get().setProject(withStylePatch(get().project, patch));
          },
          setStrandColorOverride: (strandIndex: number, color: string | null): void => {
            get().setProject(withStrandColorOverride(get().project, strandIndex, color));
          },
          setRibbonStroke: (patch: Partial<RibbonStrokeStyle>): void => {
            get().setProject(withStrokePatch(get().project, patch));
          },
          resetAllWidthOverrides: (): void => {
            get().setProject(withoutWidthOverrides(get().project));
          },
          resetAllShapeOverrides: (): void => {
            const project = withoutProjectTurnPositions(get().project);
            const hasStyles = project.cornerOverrides.length > 0 || (project.vertexCornerOverrides?.length ?? 0) > 0;
            get().setProject(hasStyles ? { ...project, cornerOverrides: [], vertexCornerOverrides: [] } : project);
          },
          applySingleStrandSolver: (): SingleStrandResult => joinStrands(() => undefined),
          openSeamDoors: (): SingleStrandResult =>
            joinStrands((mesh) => ({
              candidateEdgeIds: new Set(mesh.getEdges().filter((e) => e.seam).map((e) => e.id)),
            })),
          closeSeamDoors: (): void => {
            const project = get().project;
            const mesh = projectDataToMesh(project);
            const open = mesh.getEdges().filter((e) => e.seam && e.state !== "wall");
            if (open.length === 0) {
              return;
            }
            for (const edge of open) {
              mesh.setEdgeState(edge.id, "wall");
            }
            get().setProject(withMesh(project, mesh));
          },
          applyCatmullClarkSubdivision: (options?: CatmullClarkOptions): SubdivisionResult => {
            const project = get().project;
            let next: ProjectData;
            try {
              const mesh = subdivideCatmullClark(projectDataToMesh(project), options);
              next = withMesh(project, mesh);
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
            get().setProject(next);
            return { ok: true, faceCount: next.faces.length };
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
          updateProjectStyleLive: (patch: Partial<ProjectStyle>): void => {
            get().updateProjectLive(withStylePatch(get().project, patch));
          },
          updateRibbonStrokeLive: (patch: Partial<RibbonStrokeStyle>): void => {
            get().updateProjectLive(withStrokePatch(get().project, patch));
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
