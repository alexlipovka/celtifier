import { useStore } from "zustand";
import type { EditorContext, EditorToolController } from "../editor/index.ts";
import { resolveActionStrip, runActionStripAction } from "./actionStrip.ts";

export interface ActionStripProps {
  readonly ctx: EditorContext;
  readonly getToolController: () => EditorToolController | null;
}

export function ActionStrip({ ctx, getToolController }: ActionStripProps) {
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const hasPinnedStrand = useStore(ctx.ui, (s) => s.pinnedStrandId !== null);
  const hasCoonsDraft = useStore(ctx.transient, (s) => s.coonsDraft !== null);
  const drawPointCount = useStore(ctx.transient, (s) => s.drawDraft.points.length);

  const actions = resolveActionStrip({
    viewMode,
    activeTool,
    drawMode,
    hasPinnedStrand,
    hasCoonsDraft,
    drawPointCount,
  });
  if (actions.length === 0) {
    return null;
  }

  return (
    <div className="studio-panel studio-action-strip" role="toolbar" aria-label="Current action">
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className="studio-btn"
          disabled={!action.enabled}
          onClick={() => runActionStripAction(action.id, getToolController())}
        >
          <span className="studio-btn-label">{action.label}</span>
        </button>
      ))}
    </div>
  );
}
