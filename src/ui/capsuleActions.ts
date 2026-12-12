import { deserializeProject } from "../core/index.ts";
import { startStampStaging } from "../editor/index.ts";
import type { Capsule, CapsuleResult, EditorContext } from "../editor/index.ts";

/** Show why a library edit failed, or clear the last warning; returns whether it worked. */
function report(ctx: EditorContext, result: CapsuleResult): boolean {
  ctx.ui.getState().setWarningMessage(result.ok ? null : result.error);
  return result.ok;
}

export function saveDesignAsCapsule(ctx: EditorContext, name: string): boolean {
  return report(ctx, ctx.capsules.getState().save(name, ctx.doc.getState().project));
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
  try {
    const project = deserializeProject(await file.text());
    const name = file.name.replace(/\.json$/i, "").trim() || "Capsule";
    report(ctx, ctx.capsules.getState().save(name, project));
  } catch (err) {
    ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : "Could not read selected file");
  }
}
