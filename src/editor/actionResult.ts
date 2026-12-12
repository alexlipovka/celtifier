import type { EditorContext } from "./index.ts";

/** Outcome of an editor action that can fail with a message for the user. */
export type ActionResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Show `err` as the editor's warning and return it as a failed result. */
export function fail(ctx: EditorContext, err: unknown): ActionResult {
  const error = err instanceof Error ? err.message : String(err);
  ctx.ui.getState().setWarningMessage(error);
  return { ok: false, error };
}
