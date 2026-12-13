import { deserializeProjectFile } from "../core/index.ts";
import { getSelectionProject, startStampStaging } from "../editor/index.ts";
import type { ActionResult, Motif, EditorContext } from "../editor/index.ts";
import { withFileText } from "./studioHelpers.ts";

/** Show why a library edit failed, or clear the last warning; returns whether it worked. */
function report(ctx: EditorContext, result: ActionResult): boolean {
  ctx.ui.getState().setWarningMessage(result.ok ? null : result.error);
  return result.ok;
}

/** Save the selected faces, or the whole design when no face is selected. */
export function saveDesignAsMotif(ctx: EditorContext, name: string): boolean {
  return report(ctx, ctx.motifs.getState().save(name, getSelectionProject(ctx) ?? ctx.doc.getState().project));
}

export function renameMotif(ctx: EditorContext, id: string, name: string): boolean {
  return report(ctx, ctx.motifs.getState().rename(id, name));
}

export function deleteMotif(ctx: EditorContext, id: string): boolean {
  return report(ctx, ctx.motifs.getState().remove(id));
}

export function stampMotif(ctx: EditorContext, motif: Motif): void {
  startStampStaging(ctx, motif.project);
}

/** Save the project in `file` under its file name; a bad or unreadable file only leaves a warning. */
export async function addMotifFromFile(ctx: EditorContext, file: Pick<File, "name" | "text">): Promise<void> {
  await withFileText(ctx, file, (raw) => {
    const project = deserializeProjectFile(raw);
    const name = file.name.replace(/\.json$/i, "").trim() || "Motif";
    report(ctx, ctx.motifs.getState().save(name, project));
  });
}
