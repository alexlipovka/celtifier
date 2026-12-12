import type { ProjectData } from "../core/index.ts";
import { createCapsuleStore, useCapsuleStore } from "./capsuleStore.ts";
import type { CapsuleStore } from "./capsuleStore.ts";
import { createDocumentStore, useDocumentStore } from "./documentStore.ts";
import type { DocumentStore } from "./documentStore.ts";
import { createTransientStore, useTransientStore } from "./transientStore.ts";
import type { TransientStore } from "./transientStore.ts";
import { createUiStore, useUiStore } from "./uiStore.ts";
import type { UiStore } from "./uiStore.ts";

export interface EditorContext {
  readonly doc: DocumentStore;
  readonly ui: UiStore;
  readonly transient: TransientStore;
  readonly capsules: CapsuleStore;
}

/** Create an isolated editor context (document, UI, transient, saved capsules). */
export function createEditorContext(initialProject?: ProjectData): EditorContext {
  return {
    doc: createDocumentStore(initialProject),
    ui: createUiStore(),
    transient: createTransientStore(),
    capsules: createCapsuleStore(),
  };
}

export const defaultEditorContext: EditorContext = {
  doc: useDocumentStore,
  ui: useUiStore,
  transient: useTransientStore,
  capsules: useCapsuleStore,
};

export type { ActionResult } from "./actionResult.ts";
export * from "./pipeline.ts";
export * from "./fabricationCache.ts";
export * from "./theme.ts";
export * from "./documentStore.ts";
export * from "./uiStore.ts";
export * from "./transientStore.ts";
export * from "./capsuleStore.ts";
export * from "./projectEdits.ts";
export * from "./sketchProject.ts";
export * from "./persistence.ts";
export * from "./exportController.ts";
export * from "./imageFile.ts";
export * from "./referenceImage.ts";
export * from "./tools/index.ts";
