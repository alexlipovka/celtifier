import { create } from "zustand";
import type { Mutate, StoreApi, UseBoundStore } from "zustand";
import { temporal } from "zundo";
import type { TemporalState } from "zundo";
import {
  createDocument,
  getEditedKnotLayer,
  getKnotLayers,
  projectDataToMesh,
  resolveProjectStyle,
  resolveRibbonParams,
  resolveRibbonStrokeStyle,
  solveSingleStrand,
  subdivideCatmullClark,
  withLayerProject,
} from "../core/index.ts";
import type {
  CatmullClarkOptions,
  DocumentData,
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
import { KnotPipeline, createInitialProject, createVersionClock } from "./pipeline.ts";
import type { DerivedKnotState } from "./pipeline.ts";

export interface DocumentTemporalSlice {
  readonly document: DocumentData;
}

export type SubdivisionResult =
  | { readonly ok: true; readonly faceCount: number }
  | { readonly ok: false; readonly error: string };

export interface DocumentStoreState {
  readonly document: DocumentData;
  /** The project of the knot layer that edits go to; always the same object as in `document`. */
  readonly project: ProjectData;
  readonly inTransaction: boolean;
  getDerived: () => DerivedKnotState;
  /** Derived state of knot layer `layerId`, or null when there is no such knot layer. */
  getLayerDerived: (layerId: string) => DerivedKnotState | null;
  getFabricationOutlines: (options?: FabricationCacheOptions) => KnotFabricationResult;
  getLayerFabricationOutlines: (layerId: string, options?: FabricationCacheOptions) => KnotFabricationResult | null;
  setProject: (next: ProjectData) => void;
  /** Replace the layers as one undo step. Changing only the active layer is not a step. */
  setDocument: (next: DocumentData) => void;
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
  updateDocumentLive: (next: DocumentData) => void;
  updateRibbonParamsLive: (patch: Partial<RibbonParams>) => void;
  updateProjectStyleLive: (patch: Partial<ProjectStyle>) => void;
  updateRibbonStrokeLive: (patch: Partial<RibbonStrokeStyle>) => void;
  commitTransaction: () => void;
  cancelTransaction: () => void;
  replaceProjectAndClearHistory: (next: ProjectData) => void;
  replaceDocumentAndClearHistory: (next: DocumentData) => void;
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

interface LayerCaches {
  readonly pipeline: KnotPipeline;
  readonly fabrication: FabricationOutlineCache;
}

function documentState(document: DocumentData): Pick<DocumentStoreState, "document" | "project"> {
  return { document, project: getEditedKnotLayer(document).project };
}

/** Create an undoable canonical document store backed by Zundo temporal history and an internal KnotPipeline. */
export function createDocumentStore(initialProject?: ProjectData): DocumentStore {
  const layerCaches = new Map<string, LayerCaches>();
  const versions = createVersionClock();
  const initial = createDocument(initialProject ?? createInitialProject());
  let txStartDocument: DocumentData | null = null;

  const store: DocumentStore = create<DocumentStoreState>()(
    temporal(
      (set, get) => {
        const getTemporal = (): TemporalState<DocumentTemporalSlice> => store.temporal.getState();

        const setPausedDocument = (next: DocumentData): void => {
          const temporalStore = getTemporal();
          const wasTracking = temporalStore.isTracking;
          if (wasTracking) {
            temporalStore.pause();
          }
          set(documentState(next));
          if (wasTracking) {
            temporalStore.resume();
          }
        };

        const cachesOf = (layerId: string): LayerCaches | null => {
          const document = get().document;
          for (const id of layerCaches.keys()) {
            if (!document.layers.some((layer) => layer.id === id)) {
              layerCaches.delete(id);
            }
          }
          if (!getKnotLayers(document).some((layer) => layer.id === layerId)) {
            return null;
          }
          let caches = layerCaches.get(layerId);
          if (!caches) {
            caches = { pipeline: new KnotPipeline(versions), fabrication: new FabricationOutlineCache() };
            layerCaches.set(layerId, caches);
          }
          return caches;
        };

        const layerDerived = (layerId: string): DerivedKnotState | null => {
          const layer = getKnotLayers(get().document).find((l) => l.id === layerId);
          return layer ? cachesOf(layerId)!.pipeline.evaluate(layer.project) : null;
        };

        const editedLayerId = (): string => getEditedKnotLayer(get().document).id;

        /** Zundo restores `document` alone, so `project` is brought back in step with it. */
        const syncProject = (): void => {
          const project = getEditedKnotLayer(get().document).project;
          if (project !== get().project) {
            set({ project });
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
          ...documentState(initial),
          inTransaction: false,
          getDerived: (): DerivedKnotState => layerDerived(editedLayerId())!,
          getLayerDerived: layerDerived,
          getFabricationOutlines: (options?: FabricationCacheOptions): KnotFabricationResult =>
            get().getLayerFabricationOutlines(editedLayerId(), options)!,
          getLayerFabricationOutlines: (layerId, options): KnotFabricationResult | null => {
            const derived = layerDerived(layerId);
            return derived ? cachesOf(layerId)!.fabrication.getOutlines(derived, options) : null;
          },
          setProject: (next: ProjectData): void => {
            get().setDocument(withLayerProject(get().document, editedLayerId(), next));
          },
          setDocument: (next: DocumentData): void => {
            if (next === get().document) {
              return;
            }
            set(documentState(next));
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
            txStartDocument = get().document;
            getTemporal().pause();
            set({ inTransaction: true });
          },
          updateProjectLive: (next: ProjectData): void => {
            get().updateDocumentLive(withLayerProject(get().document, editedLayerId(), next));
          },
          updateDocumentLive: (next: DocumentData): void => {
            if (next === get().document) {
              return;
            }
            setPausedDocument(next);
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
            if (!get().inTransaction || txStartDocument === null) {
              return;
            }
            const startDocument = txStartDocument;
            const finalDocument = get().document;
            txStartDocument = null;

            if (finalDocument === startDocument) {
              set({ inTransaction: false });
              getTemporal().resume();
              return;
            }

            // Rewind to the start while paused, then commit the result once so Zundo records 1 step.
            set({ ...documentState(startDocument), inTransaction: false });
            getTemporal().resume();
            set(documentState(finalDocument));
          },
          cancelTransaction: (): void => {
            if (!get().inTransaction || txStartDocument === null) {
              return;
            }
            const startDocument = txStartDocument;
            txStartDocument = null;
            set({ ...documentState(startDocument), inTransaction: false });
            getTemporal().resume();
          },
          replaceProjectAndClearHistory: (next: ProjectData): void => {
            get().replaceDocumentAndClearHistory(createDocument(next));
          },
          replaceDocumentAndClearHistory: (next: DocumentData): void => {
            const temporalStore = getTemporal();
            txStartDocument = null;
            temporalStore.pause();
            set({ ...documentState(next), inTransaction: false });
            temporalStore.clear();
            temporalStore.resume();
          },
          undo: (): void => {
            getTemporal().undo();
            syncProject();
          },
          redo: (): void => {
            getTemporal().redo();
            syncProject();
          },
          canUndo: (): boolean => getTemporal().pastStates.length > 0,
          canRedo: (): boolean => getTemporal().futureStates.length > 0,
        };
      },
      {
        partialize: (state): DocumentTemporalSlice => ({ document: state.document }),
        equality: (past, curr) => past.document.layers === curr.document.layers,
      },
    ),
  );

  return store;
}

export const useDocumentStore: DocumentStore = createDocumentStore();
