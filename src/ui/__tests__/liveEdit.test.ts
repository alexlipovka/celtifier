import { describe, expect, test } from "bun:test";
import { createEditorContext } from "../../editor/index.ts";
import { createInitialProject } from "../../editor/pipeline.ts";
import { createLiveEditCommitter } from "../liveEdit.ts";
import type { LiveEditScheduler } from "../liveEdit.ts";

function manualScheduler() {
  let pending: (() => void) | null = null;
  const scheduler: LiveEditScheduler = {
    schedule: (fn) => {
      pending = fn;
      return () => {
        if (pending === fn) pending = null;
      };
    },
  };
  return {
    scheduler,
    fire: () => {
      const fn = pending;
      pending = null;
      fn?.();
    },
  };
}

describe("live edit committer", () => {
  test("a burst of colour changes becomes one undo step once the idle timer fires", () => {
    const ctx = createEditorContext(createInitialProject());
    const clock = manualScheduler();
    const live = createLiveEditCommitter(ctx, clock.scheduler);

    live.edit((doc) => doc.updateProjectStyleLive({ inkColor: "#111111" }));
    live.edit((doc) => doc.updateProjectStyleLive({ inkColor: "#222222" }));
    live.edit((doc) => doc.updateProjectStyleLive({ inkColor: "#333333" }));
    expect(ctx.doc.getState().project.style.inkColor).toBe("#333333");
    expect(ctx.doc.getState().canUndo()).toBe(false);

    clock.fire();
    expect(ctx.doc.getState().inTransaction).toBe(false);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.style.inkColor).toBeNull();
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("flush commits at once, and edits after it start a new undo step", () => {
    const ctx = createEditorContext(createInitialProject());
    const clock = manualScheduler();
    const live = createLiveEditCommitter(ctx, clock.scheduler);

    live.edit((doc) => doc.updateRibbonStrokeLive({ outlineColor: "#aa0000" }));
    live.flush();
    live.edit((doc) => doc.updateRibbonStrokeLive({ outlineColor: "#00aa00" }));
    live.flush();
    clock.fire();

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.ribbonStroke.outlineColor).toBe("#aa0000");
  });

  test("it does not commit a transaction somebody else opened", () => {
    const ctx = createEditorContext(createInitialProject());
    const clock = manualScheduler();
    const live = createLiveEditCommitter(ctx, clock.scheduler);

    ctx.doc.getState().beginTransaction();
    live.edit((doc) => doc.updateProjectStyleLive({ backgroundColor: "#fafafa" }));
    clock.fire();
    live.flush();
    expect(ctx.doc.getState().inTransaction).toBe(true);
  });
});
