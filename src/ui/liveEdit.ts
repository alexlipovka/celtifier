import type { DocumentStoreState, EditorContext } from "../editor/index.ts";

/** Schedules `fn` once; the returned function cancels it. */
export interface LiveEditScheduler {
  schedule(fn: () => void): () => void;
}

export interface LiveEditCommitter {
  /** Apply a live (non-recording) edit, opening a transaction if none is open. */
  edit(apply: (doc: DocumentStoreState) => void): void;
  /** Commit the transaction this committer opened, if any. */
  flush(): void;
}

export const LIVE_EDIT_IDLE_MS = 400;

export const timeoutScheduler = (ms: number = LIVE_EDIT_IDLE_MS): LiveEditScheduler => ({
  schedule: (fn) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
});

/**
 * Groups a burst of edits (e.g. a colour picker drag, which has no reliable end event)
 * into one undo step, committed when the edits go idle or on `flush`.
 */
export function createLiveEditCommitter(
  ctx: EditorContext,
  scheduler: LiveEditScheduler = timeoutScheduler(),
): LiveEditCommitter {
  let owned = false;
  let cancelTimer: (() => void) | null = null;

  const flush = (): void => {
    cancelTimer?.();
    cancelTimer = null;
    if (owned) {
      owned = false;
      ctx.doc.getState().commitTransaction();
    }
  };

  return {
    edit(apply) {
      const doc = ctx.doc.getState();
      if (!doc.inTransaction) {
        doc.beginTransaction();
        owned = true;
      }
      apply(ctx.doc.getState());
      cancelTimer?.();
      cancelTimer = scheduler.schedule(flush);
    },
    flush,
  };
}
