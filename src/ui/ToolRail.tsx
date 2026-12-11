import { useStore } from "zustand";
import type {
  BreaklineMode,
  CornerBrushStyle,
  DrawMode,
  EditorContext,
  EditorTool,
  EditorToolController,
  VertexCornerBrushStyle,
} from "../editor/index.ts";
import {
  BreaklineIcon,
  DeleteFaceIcon,
  DrawIcon,
  ExtrudeIcon,
  PanIcon,
  SelectIcon,
  VertexCornerIcon,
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
  { id: "extrude", label: "Extrude", shortcut: "E", Icon: ExtrudeIcon },
  { id: "vertexCorner", label: "Vertex Corner", shortcut: "C", Icon: VertexCornerIcon },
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
  { id: "corner", label: "Corner" },
];

const CORNER_BRUSH_STYLES: readonly { readonly id: CornerBrushStyle; readonly label: string }[] = [
  { id: "default", label: "Default" },
  { id: "round", label: "Round" },
  { id: "sharp", label: "Sharp" },
  { id: "pike", label: "Pike" },
  { id: "pinched", label: "Pinched" },
  { id: "arc", label: "Arc" },
];

const VERTEX_CORNER_BRUSH_STYLES: readonly { readonly id: VertexCornerBrushStyle; readonly label: string }[] = [
  { id: "default", label: "Default" },
  { id: "round", label: "Round" },
  { id: "sharp", label: "Sharp" },
  { id: "pike", label: "Pike" },
  { id: "pinched", label: "Pinched" },
  { id: "bevel", label: "Bevel" },
];

export function ToolRail({ ctx, getToolController }: ToolRailProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const breaklineMode = useStore(ctx.ui, (s) => s.breaklineMode);
  const cornerBrushStyle = useStore(ctx.ui, (s) => s.cornerBrushStyle);
  const vertexCornerBrushStyle = useStore(ctx.ui, (s) => s.vertexCornerBrushStyle);
  const symmetryOn = useStore(ctx.ui, (s) => s.symmetry.mode !== "off");
  const snapAngle = useStore(ctx.ui, (s) => s.snapAngle);
  const lockToNormal = useStore(ctx.ui, (s) => s.lockToNormal);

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

      {activeTool === "select" && symmetryOn && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Symmetry gizmo">
          <span className="studio-submode-label">Gizmo</span>
          <button
            type="button"
            className={`studio-pill-btn${snapAngle ? " is-active" : ""}`}
            aria-pressed={snapAngle}
            title="Snap the symmetry angle to 15° steps (hold Shift to invert)"
            onClick={() => ctx.ui.getState().setSnapAngle(!snapAngle)}
          >
            Snap angle
          </button>
        </div>
      )}

      {activeTool === "extrude" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Extrude mode">
          <span className="studio-submode-label">Extrude</span>
          <button
            type="button"
            className={`studio-pill-btn${lockToNormal ? " is-active" : ""}`}
            aria-pressed={lockToNormal}
            title="Lock the extrusion to the edge normal (hold Shift to invert)"
            onClick={() => ctx.ui.getState().setLockToNormal(!lockToNormal)}
          >
            Lock to normal
          </button>
        </div>
      )}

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

      {activeTool === "breakline" && breaklineMode === "corner" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Corner brush style">
          <span className="studio-submode-label">Corner</span>
          {CORNER_BRUSH_STYLES.map((style) => {
            const active = cornerBrushStyle === style.id;
            return (
              <button
                key={style.id}
                type="button"
                className={`studio-pill-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                title={style.id === "default" ? "Clear the override (use the Inspector corner style)" : undefined}
                onClick={() => ctx.ui.getState().setCornerBrushStyle(style.id)}
              >
                {style.label}
              </button>
            );
          })}
        </div>
      )}

      {activeTool === "vertexCorner" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Vertex corner brush style">
          <span className="studio-submode-label">Vertex</span>
          {VERTEX_CORNER_BRUSH_STYLES.map((style) => {
            const active = vertexCornerBrushStyle === style.id;
            return (
              <button
                key={style.id}
                type="button"
                className={`studio-pill-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                title={style.id === "default" ? "Clear the override (use the Inspector vertex corner style)" : undefined}
                onClick={() => ctx.ui.getState().setVertexCornerBrushStyle(style.id)}
              >
                {style.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
