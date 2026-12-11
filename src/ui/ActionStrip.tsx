import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { EditorContext, EditorToolController } from "../editor/index.ts";
import {
  readActionStripState,
  resolveActionStrip,
  runActionStripAction,
  type ActionStripState,
} from "./actionStrip.ts";

export interface ActionStripProps {
  readonly ctx: EditorContext;
  readonly getToolController: () => EditorToolController | null;
}

/** Re-renders only when a field of the strip state changes, not on every pointer move. */
function useActionStripState(ctx: EditorContext): ActionStripState {
  const read = (): ActionStripState => readActionStripState(ctx.ui.getState(), ctx.transient.getState());
  useStore(ctx.ui, useShallow(read));
  return useStore(ctx.transient, useShallow(read));
}

export function ActionStrip({ ctx, getToolController }: ActionStripProps) {
  const actions = resolveActionStrip(useActionStripState(ctx));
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
