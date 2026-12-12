import { useStore } from "zustand";
import type {
  BreaklineMode,
  DrawMode,
  EditorContext,
  EditorTool,
  EditorToolController,
  SketchMode,
} from "../editor/index.ts";
import {
  BreaklineIcon,
  ChevronUpIcon,
  DeleteFaceIcon,
  DrawIcon,
  ExtrudeIcon,
  PanIcon,
  SelectIcon,
  SketchIcon,
  VertexCornerIcon,
} from "./Icons.tsx";
import { MAX_WIDTH_SCALE, MIN_WIDTH_SCALE } from "../core/index.ts";
import { SliderRow } from "./inspectorControls.tsx";
import { CORNER_BRUSH_STYLES, VERTEX_CORNER_BRUSH_STYLES } from "./cornerStyleOptions.ts";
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
  { id: "sketch", label: "Sketch", shortcut: "S", Icon: SketchIcon },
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

const SKETCH_MODES: readonly { readonly id: SketchMode; readonly label: string }[] = [
  { id: "freehand", label: "Freehand" },
  { id: "line", label: "Line" },
  { id: "erase", label: "Erase" },
];

const BREAKLINE_MODES: readonly { readonly id: BreaklineMode; readonly label: string }[] = [
  { id: "toggle", label: "Toggle" },
  { id: "wall", label: "Wall" },
  { id: "cross", label: "Cross" },
  { id: "straight", label: "Straight" },
  { id: "corner", label: "Corner" },
  { id: "width", label: "Width" },
  { id: "flip", label: "Flip" },
  { id: "cut", label: "Cut" },
  { id: "link", label: "Link" },
];

export function ToolRail({ ctx, getToolController }: ToolRailProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const sketchMode = useStore(ctx.ui, (s) => s.sketchMode);
  const breaklineMode = useStore(ctx.ui, (s) => s.breaklineMode);
  const cornerBrushStyle = useStore(ctx.ui, (s) => s.cornerBrushStyle);
  const widthBrushScale = useStore(ctx.ui, (s) => s.widthBrushScale);
  const vertexCornerBrushStyle = useStore(ctx.ui, (s) => s.vertexCornerBrushStyle);
  const symmetryOn = useStore(ctx.ui, (s) => s.symmetry.mode !== "off");
  const snapAngle = useStore(ctx.ui, (s) => s.snapAngle);
  const lockToNormal = useStore(ctx.ui, (s) => s.lockToNormal);
  const penUsed = useStore(ctx.transient, (s) => s.penUsed);
  const fingerDrawing = useStore(ctx.transient, (s) => s.fingerDrawing);
  const open = useStore(ctx.ui, (s) => s.toolRailOpen);

  if (!open) {
    const current = TOOL_ITEMS.find((item) => item.id === activeTool) ?? TOOL_ITEMS[0]!;
    return (
      <div className="studio-floating-top-left">
        <button
          type="button"
          className="studio-panel studio-btn"
          aria-expanded={false}
          aria-label={`Show tools (current: ${current.label})`}
          title="Show tools"
          onClick={() => ctx.ui.getState().setToolRailOpen(true)}
        >
          <current.Icon />
          <span>{current.label}</span>
        </button>
      </div>
    );
  }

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
        <span className="studio-divider" aria-hidden="true" />
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          aria-expanded={true}
          aria-label="Collapse tools"
          title="Collapse tools"
          onClick={() => ctx.ui.getState().setToolRailOpen(false)}
        >
          <ChevronUpIcon />
        </button>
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

      {activeTool === "sketch" && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Sketch mode">
          <span className="studio-submode-label">Stroke</span>
          {SKETCH_MODES.map((mode) => {
            const active = sketchMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                className={`studio-pill-btn${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => ctx.ui.getState().setSketchMode(mode.id)}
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
                onClick={() => {
                  ctx.transient.getState().setLinkStart(null);
                  ctx.ui.getState().setBreaklineMode(mode.id);
                }}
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

      {activeTool === "breakline" && breaklineMode === "width" && (
        <div className="studio-panel studio-submode-pill studio-width-brush" role="group" aria-label="Width brush">
          <SliderRow
            label="Strand width"
            value={widthBrushScale}
            min={MIN_WIDTH_SCALE}
            max={MAX_WIDTH_SCALE}
            step={0.05}
            decimals={2}
            unit="×"
            title="Width of the painted strand, as a multiple of the ribbon Width"
            onChange={(scale) => ctx.ui.getState().setWidthBrushScale(scale)}
          />
          <button
            type="button"
            className={`studio-pill-btn${widthBrushScale === 1 ? " is-active" : ""}`}
            aria-pressed={widthBrushScale === 1}
            title="Paint strands back to the ribbon Width"
            onClick={() => ctx.ui.getState().setWidthBrushScale(1)}
          >
            Default
          </button>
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

      {penUsed && (
        <div className="studio-panel studio-submode-pill" role="group" aria-label="Finger input">
          <span className="studio-submode-label">Touch</span>
          <button
            type="button"
            className={`studio-pill-btn${fingerDrawing ? " is-active" : ""}`}
            aria-pressed={fingerDrawing}
            title="Let fingers use the tools; when off, the pen edits and fingers only navigate"
            onClick={() => ctx.transient.getState().setFingerDrawing(!fingerDrawing)}
          >
            Finger drawing
          </button>
        </div>
      )}
    </div>
  );
}
