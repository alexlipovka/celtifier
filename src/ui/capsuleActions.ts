import { deserializeProject } from "../core/index.ts";
import { getSelectionProject, startStampStaging } from "../editor/index.ts";
import type { ActionResult, Capsule, EditorContext } from "../editor/index.ts";
import { withFileText } from "./studioHelpers.ts";

/** Show why a library edit failed, or clear the last warning; returns whether it worked. */
function report(ctx: EditorContext, result: ActionResult): boolean {
  ctx.ui.getState().setWarningMessage(result.ok ? null : result.error);
  return result.ok;
}

/** Save the selected faces, or the whole design when no face is selected. */
export function saveDesignAsCapsule(ctx: EditorContext, name: string): boolean {
  return report(ctx, ctx.capsules.getState().save(name, getSelectionProject(ctx) ?? ctx.doc.getState().project));
}

export function renameCapsule(ctx: EditorContext, id: string, name: string): boolean {
  return report(ctx, ctx.capsules.getState().rename(id, name));
}

export function deleteCapsule(ctx: EditorContext, id: string): boolean {
  return report(ctx, ctx.capsules.getState().remove(id));
}

export function stampCapsule(ctx: EditorContext, capsule: Capsule): void {
  startStampStaging(ctx, capsule.project);
}

/** Save the project in `file` under its file name; a bad or unreadable file only leaves a warning. */
export async function addCapsuleFromFile(ctx: EditorContext, file: Pick<File, "name" | "text">): Promise<void> {
  await withFileText(ctx, file, (raw) => {
    const project = deserializeProject(raw);
    const name = file.name.replace(/\.json$/i, "").trim() || "Capsule";
    report(ctx, ctx.capsules.getState().save(name, project));
  });
}
