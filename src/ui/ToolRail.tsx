import { useStore } from "zustand";
import type { BreaklineMode, DrawMode, EditorContext, EditorTool, EditorToolController } from "../editor/index.ts";
import {
  BreaklineIcon,
  DeleteFaceIcon,
  DrawIcon,
  PanIcon,
  SelectIcon,
} from "./Icons.tsx";
import { selectEditorTool } from "./useKeyboardShortcuts.ts";

export interface ToolRailProps {
  readonly ctx: EditorContext;
  readonly getToolController: () => EditorToolController | null;
}

interface ToolItem {
  readonly id: EditorTool;
  readonly label: string;
  readonly shortcut: string;
  readonly Icon: typeof SelectIcon;
}

const TOOL_ITEMS: readonly ToolItem[] = [
  { id: "select", label: "Select", shortcut: "V", Icon: SelectIcon },
  { id: "draw", label: "Draw", shortcut: "D", Icon: DrawIcon },
  { id: "breakline", label: "Breakline", shortcut: "B", Icon: BreaklineIcon },
  { id: "deleteFace", label: "Delete Face", shortcut: "X", Icon: DeleteFaceIcon },
  { id: "pan", label: "Pan", shortcut: "H", Icon: PanIcon },
];

const DRAW_MODES: readonly { readonly id: DrawMode; readonly label: string }[] = [
  { id: "quad", label: "Quad" },
  { id: "polygon", label: "Polygon" },
];

const BREAKLINE_MODES: readonly { readonly id: BreaklineMode; readonly label: string }[] = [
  { id: "toggle", label: "Toggle" },
  { id: "wall", label: "Wall" },
  { id: "cross", label: "Cross" },
  { id: "straight", label: "Straight" },
];

export function ToolRail({ ctx, getToolController }: ToolRailProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const breaklineMode = useStore(ctx.ui, (s) => s.breaklineMode);

  return (
    <div className="studio-floating-top-left">
      <nav className="studio-panel studio-tool-rail" aria-label="Editor tools">
        {TOOL_ITEMS.map(({ id, label, shortcut, Icon }) => {
          const active = activeTool === id;
          return (
            <button
              key={id}
              type="button"
              className={`studio-btn studio-tool-btn${active ? " is-active" : ""}`}
              aria-pressed={active}
              title={`${label} [${shortcut}]`}
              onClick={() => selectEditorTool(ctx, id, getToolController())}
            >
              <Icon />
              <span className="studio-btn-label">{label}</span>
              <kbd className="studio-kbd">{shortcut}</kbd>
            </button>
          );
        })}
      </nav>

      {activeTool === "draw" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Draw mode">
          <span className="studio-submode-label">Shape</span>
          {DRAW_MODES.map((mode) => {
            const active = drawMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                className={`studio-pill-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => ctx.ui.getState().setDrawMode(mode.id)}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      )}

      {activeTool === "breakline" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Breakline mode">
          <span className="studio-submode-label">Paint</span>
          {BREAKLINE_MODES.map((mode) => {
            const active = breaklineMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                className={`studio-pill-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => ctx.ui.getState().setBreaklineMode(mode.id)}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
