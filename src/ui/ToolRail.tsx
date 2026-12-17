import { useStore } from "zustand";
import type {
  BreaklineMode,
  DrawMode,
  EditorContext,
  EditorTool,
  EditorToolController,
  ShapeMode,
  SketchMode,
  StrandMode,
} from "../editor/index.ts";
import {
  BreaklineIcon,
  DeleteFaceIcon,
  DrawIcon,
  ExtrudeIcon,
  PanIcon,
  SelectIcon,
  ShapeIcon,
  SketchIcon,
  StrandIcon,
  ZoneIcon,
} from "./Icons.tsx";
import { MAX_WIDTH_SCALE, MIN_WIDTH_SCALE } from "../core/index.ts";
import { SliderRow } from "./inspectorControls.tsx";
import { BEND_BRUSH_STYLES, CORNER_BRUSH_STYLES } from "./cornerStyleOptions.ts";
import { selectEditorTool } from "./useKeyboardShortcuts.ts";

export interface ToolRailProps {
  readonly ctx: EditorContext;
  readonly getToolController: () => EditorToolController | null;
  /** Two fingers pan a touch screen, so phones spend the width on the other tools. */
  readonly withPan?: boolean;
}

interface ToolItem {
  readonly id: EditorTool;
  readonly label: string;
  /** Shown under the icon when `label` is too wide. */
  readonly shortLabel?: string;
  readonly shortcut: string;
  readonly hint: string;
  readonly Icon: typeof SelectIcon;
}

const TOOL_ITEMS: readonly ToolItem[] = [
  { id: "select", label: "Select", shortcut: "V", hint: "Move vertices and pin strands", Icon: SelectIcon },
  { id: "draw", label: "Draw", shortcut: "D", hint: "Add faces to the mesh", Icon: DrawIcon },
  { id: "zone", label: "Zone", shortcut: "Z", hint: "Outline an area and fill it with a knot", Icon: ZoneIcon },
  { id: "sketch", label: "Sketch", shortcut: "S", hint: "Draw strokes that become crossings", Icon: SketchIcon },
  { id: "breakline", label: "Breakline", shortcut: "B", hint: "Set where strands cross or turn back", Icon: BreaklineIcon },
  { id: "strand", label: "Strand", shortcut: "T", hint: "Strand widths, cuts and links", Icon: StrandIcon },
  { id: "shape", label: "Shape", shortcut: "C", hint: "Bend and corner styles, moving turns", Icon: ShapeIcon },
  { id: "deleteFace", label: "Delete Face", shortLabel: "Delete", shortcut: "X", hint: "Remove faces from the mesh", Icon: DeleteFaceIcon },
  { id: "extrude", label: "Extrude", shortcut: "E", hint: "Pull new faces out of a boundary edge", Icon: ExtrudeIcon },
  { id: "pan", label: "Pan", shortcut: "H", hint: "Move the view", Icon: PanIcon },
];

interface ModeOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly title?: string;
}

const DRAW_MODES: readonly ModeOption<DrawMode>[] = [
  { id: "quad", label: "Quad" },
  { id: "polygon", label: "Polygon" },
];

const SKETCH_MODES: readonly ModeOption<SketchMode>[] = [
  { id: "freehand", label: "Freehand" },
  { id: "line", label: "Line" },
  { id: "erase", label: "Erase" },
];

const BREAKLINE_MODES: readonly ModeOption<BreaklineMode>[] = [
  { id: "toggle", label: "Toggle", title: "Switch an edge between wall and cross" },
  { id: "wall", label: "Wall", title: "Strands turn back at the edge" },
  { id: "cross", label: "Cross", title: "Strands cross at the edge" },
  { id: "straight", label: "Straight", title: "Strands pass the edge side by side, without crossing" },
  { id: "flip", label: "Flip", title: "Swap which strand of a crossing goes over" },
];

const STRAND_MODES: readonly ModeOption<StrandMode>[] = [
  { id: "width", label: "Width", title: "Paint how wide a strand is" },
  { id: "cut", label: "Cut", title: "Cut the strand at a boundary edge, or rejoin it" },
  { id: "link", label: "Link", title: "Join two boundary edges with a pair of strands" },
];

const SHAPE_MODES: readonly ModeOption<ShapeMode>[] = [
  { id: "edge", label: "Bend", title: "How a strand turns back along a wall edge" },
  { id: "vertex", label: "Corner", title: "How a strand turns where two walls meet at a vertex" },
  { id: "adjust", label: "Adjust", title: "Drag the handle of a turn to move where the strand turns" },
];

interface ModePillProps<T extends string> {
  readonly label: string;
  readonly ariaLabel: string;
  readonly options: readonly ModeOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}

function ModePill<T extends string>({ label, ariaLabel, options, value, onChange }: ModePillProps<T>) {
  return (
    <div className="studio-panel studio-submode-pill" role="group" aria-label={ariaLabel}>
      <span className="studio-submode-label">{label}</span>
      {options.map((option) => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            className={`studio-pill-btn${active ? " is-active" : ""}`}
            aria-pressed={active}
            title={option.title}
            onClick={() => onChange(option.id)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function ToolRail({ ctx, getToolController, withPan = true }: ToolRailProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const items = withPan ? TOOL_ITEMS : TOOL_ITEMS.filter((item) => item.id !== "pan");
  return (
    <nav className="studio-panel studio-tool-rail" aria-label="Editor tools">
      {items.map(({ id, label, shortLabel = label, shortcut, hint, Icon }) => {
        const active = activeTool === id;
        return (
          <button
            key={id}
            type="button"
            className={`studio-btn studio-tool-btn${active ? " is-active" : ""}`}
            aria-pressed={active}
            title={`${label}: ${hint} [${shortcut}]`}
            aria-label={label}
            onClick={() => selectEditorTool(ctx, id, getToolController())}
          >
            <Icon />
            <span>{shortLabel}</span>
          </button>
        );
      })}
    </nav>
  );
}

interface BrushStylePickerProps<T extends string> extends ModePillProps<T> {
  readonly compact: boolean;
}

/** A row of styles, or a menu naming the current one where a row would not fit. */
function BrushStylePicker<T extends string>({ compact, ...pill }: BrushStylePickerProps<T>) {
  if (!compact) {
    return <ModePill {...pill} />;
  }
  return (
    <label className="studio-panel studio-submode-pill">
      <span className="studio-submode-label">Brush</span>
      <select
        className="studio-select"
        aria-label={pill.ariaLabel}
        value={pill.value}
        onChange={(e) => pill.onChange(e.target.value as T)}
      >
        {pill.options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface ModeBarProps {
  readonly ctx: EditorContext;
  readonly compact?: boolean;
}

/** The active tool's modes and brush settings; nothing for a tool without any. */
export function ModeBar({ ctx, compact = false }: ModeBarProps) {
  const activeTool = useStore(ctx.ui, (s) => s.activeTool);
  const drawMode = useStore(ctx.ui, (s) => s.drawMode);
  const sketchMode = useStore(ctx.ui, (s) => s.sketchMode);
  const breaklineMode = useStore(ctx.ui, (s) => s.breaklineMode);
  const strandMode = useStore(ctx.ui, (s) => s.strandMode);
  const shapeMode = useStore(ctx.ui, (s) => s.shapeMode);
  const cornerBrushStyle = useStore(ctx.ui, (s) => s.cornerBrushStyle);
  const widthBrushScale = useStore(ctx.ui, (s) => s.widthBrushScale);
  const vertexCornerBrushStyle = useStore(ctx.ui, (s) => s.vertexCornerBrushStyle);
  const symmetryOn = useStore(ctx.ui, (s) => s.symmetry.mode !== "off");
  const snapAngle = useStore(ctx.ui, (s) => s.snapAngle);
  const lockToNormal = useStore(ctx.ui, (s) => s.lockToNormal);
  const penUsed = useStore(ctx.transient, (s) => s.penUsed);
  const fingerDrawing = useStore(ctx.transient, (s) => s.fingerDrawing);
  const ui = ctx.ui.getState();

  return (
    <div className="studio-mode-bar">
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
        <ModePill label="Draw" ariaLabel="Draw mode" options={DRAW_MODES} value={drawMode} onChange={ui.setDrawMode} />
      )}

      {activeTool === "sketch" && (
        <ModePill
          label="Sketch"
          ariaLabel="Sketch mode"
          options={SKETCH_MODES}
          value={sketchMode}
          onChange={ui.setSketchMode}
        />
      )}

      {activeTool === "breakline" && (
        <ModePill
          label="Breakline"
          ariaLabel="Breakline mode"
          options={BREAKLINE_MODES}
          value={breaklineMode}
          onChange={ui.setBreaklineMode}
        />
      )}

      {activeTool === "strand" && (
        <ModePill
          label="Strand"
          ariaLabel="Strand mode"
          options={STRAND_MODES}
          value={strandMode}
          onChange={(mode) => {
            ctx.transient.getState().setLinkStart(null);
            ui.setStrandMode(mode);
          }}
        />
      )}

      {activeTool === "strand" && strandMode === "width" && (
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
            onChange={(scale) => ui.setWidthBrushScale(scale)}
          />
          <button
            type="button"
            className={`studio-pill-btn${widthBrushScale === 1 ? " is-active" : ""}`}
            aria-pressed={widthBrushScale === 1}
            title="Paint strands back to the ribbon Width"
            onClick={() => ui.setWidthBrushScale(1)}
          >
            Default
          </button>
        </div>
      )}

      {activeTool === "shape" && (
        <ModePill label="Shape" ariaLabel="Shape mode" options={SHAPE_MODES} value={shapeMode} onChange={ui.setShapeMode} />
      )}

      {activeTool === "shape" && shapeMode === "edge" && (
        <BrushStylePicker
          compact={compact}
          label="Bend"
          ariaLabel="Bend brush style"
          options={BEND_BRUSH_STYLES}
          value={cornerBrushStyle}
          onChange={ui.setCornerBrushStyle}
        />
      )}

      {activeTool === "shape" && shapeMode === "vertex" && (
        <BrushStylePicker
          compact={compact}
          label="Corner"
          ariaLabel="Corner brush style"
          options={CORNER_BRUSH_STYLES}
          value={vertexCornerBrushStyle}
          onChange={ui.setVertexCornerBrushStyle}
        />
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
