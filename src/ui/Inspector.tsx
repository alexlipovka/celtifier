import { useRef, useState } from "react";
import { useStore } from "zustand";
import type { CornerStyle, RibbonParams } from "../core/index.ts";
import {
  DEFAULT_GENERATOR_OPTIONS,
  MAX_VERTEX_SNAP_RADIUS_PX,
  MIN_VERTEX_SNAP_RADIUS_PX,
  applyGenerator,
  resolveCanvasColors,
} from "../editor/index.ts";
import type {
  EditorContext,
  GeneratorKind,
  GeneratorOptionsMap,
} from "../editor/index.ts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  InspectorToggleIcon,
} from "./Icons.tsx";
import { formatStrandCount } from "./studioHelpers.ts";

export interface InspectorProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

interface GeneratorOptionsState {
  matrix: GeneratorOptionsMap["matrix"];
  polarRing: GeneratorOptionsMap["polarRing"];
  perspective: GeneratorOptionsMap["perspective"];
  hexagonal: GeneratorOptionsMap["hexagonal"];
}

interface NumericSliderSpec {
  readonly key: "ribbonWidth" | "crossingGap" | "weaveAngleDeg" | "tension";
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly decimals: number;
}

const RIBBON_SLIDERS: readonly NumericSliderSpec[] = [
  { key: "ribbonWidth", label: "Width", min: 2, max: 36, step: 0.5, unit: "px", decimals: 1 },
  { key: "crossingGap", label: "Gap", min: 0, max: 20, step: 0.5, unit: "px", decimals: 1 },
  { key: "weaveAngleDeg", label: "Weave Angle", min: 15, max: 75, step: 1, unit: "°", decimals: 0 },
  { key: "tension", label: "Tension", min: 0.1, max: 1.2, step: 0.05, decimals: 2 },
];

const CORNER_STYLES: readonly { readonly id: CornerStyle; readonly label: string }[] = [
  { id: "round", label: "Round" },
  { id: "sharp", label: "Sharp" },
  { id: "pike", label: "Pike" },
];

const GENERATOR_KINDS: readonly { readonly id: GeneratorKind; readonly label: string }[] = [
  { id: "matrix", label: "Matrix" },
  { id: "polarRing", label: "Polar Ring" },
  { id: "perspective", label: "Perspective" },
  { id: "hexagonal", label: "Hexagonal" },
];

interface NumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
}

function NumberField({ label, value, min, max, step = 1, onChange }: NumberFieldProps) {
  return (
    <label className="studio-field-row">
      <span className="studio-field-label">{label}</span>
      <input
        type="number"
        className="studio-input studio-input-sm"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const parsed = Number(e.target.value);
          if (Number.isFinite(parsed)) {
            onChange(parsed);
          }
        }}
      />
    </label>
  );
}

export function Inspector({ ctx, fitToView }: InspectorProps) {
  const inspectorOpen = useStore(ctx.ui, (s) => s.inspectorOpen);
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const systemDark = useStore(ctx.ui, (s) => s.systemDark);
  const customInkColor = useStore(ctx.ui, (s) => s.customInkColor);
  const customBackgroundColor = useStore(ctx.ui, (s) => s.customBackgroundColor);
  const colorByStrand = useStore(ctx.ui, (s) => s.colorByStrand);
  const vertexSnapEnabled = useStore(ctx.ui, (s) => s.vertexSnapEnabled);
  const vertexSnapRadiusPx = useStore(ctx.ui, (s) => s.vertexSnapRadiusPx);
  const gridSnapEnabled = useStore(ctx.ui, (s) => s.gridSnapEnabled);
  const gridSpacing = useStore(ctx.ui, (s) => s.gridSpacing);
  const showMeshOverlay = useStore(ctx.ui, (s) => s.showMeshOverlay);
  const showGrid = useStore(ctx.ui, (s) => s.showGrid);

  const project = useStore(ctx.doc, (s) => s.project);
  const loopCount = ctx.doc.getState().getDerived().topology.loopCount;

  const [generateOpen, setGenerateOpen] = useState(false);
  const [generatorKind, setGeneratorKind] = useState<GeneratorKind>("matrix");
  const [genOptions, setGenOptions] = useState<GeneratorOptionsState>(() => ({
    matrix: { ...DEFAULT_GENERATOR_OPTIONS.matrix },
    polarRing: { ...DEFAULT_GENERATOR_OPTIONS.polarRing },
    perspective: { ...DEFAULT_GENERATOR_OPTIONS.perspective },
    hexagonal: { ...DEFAULT_GENERATOR_OPTIONS.hexagonal },
  }));

  const txCleanupRef = useRef<(() => void) | null>(null);

  if (!inspectorOpen) {
    return (
      <div className="studio-floating-inspector-collapsed">
        <button
          type="button"
          className="studio-panel studio-btn"
          aria-expanded={false}
          title="Open inspector"
          onClick={() => ctx.ui.getState().setInspectorOpen(true)}
        >
          <InspectorToggleIcon />
          <span className="studio-btn-label">Inspector</span>
          <span className="studio-badge">{formatStrandCount(loopCount)}</span>
        </button>
      </div>
    );
  }

  const colors = resolveCanvasColors({
    themePreference,
    systemDark,
    customBackgroundColor,
    customInkColor,
  });
  const hasCustomColors = customInkColor !== null || customBackgroundColor !== null;

  const startSliderTransaction = (): void => {
    const doc = ctx.doc.getState();
    doc.beginTransaction();
    txCleanupRef.current?.();
    const finish = (): void => {
      ctx.doc.getState().commitTransaction();
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      txCleanupRef.current = null;
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    txCleanupRef.current = finish;
  };

  const finishSliderTransaction = (): void => {
    if (txCleanupRef.current) {
      txCleanupRef.current();
    } else {
      ctx.doc.getState().commitTransaction();
    }
  };

  const handleSliderChange = (key: keyof RibbonParams, value: number): void => {
    if (!Number.isFinite(value)) {
      return;
    }
    const doc = ctx.doc.getState();
    if (doc.inTransaction) {
      doc.updateRibbonParamsLive({ [key]: value });
    } else {
      doc.setRibbonParams({ [key]: value });
    }
  };

  const handleApplyGenerator = (): void => {
    const res = applyGenerator(ctx, generatorKind, genOptions[generatorKind]);
    if (res.ok) {
      fitToView();
    }
  };

  return (
    <aside className="studio-panel studio-inspector" aria-label="Inspector">
      <header className="studio-inspector-header">
        <div className="studio-inspector-title-group">
          <span className="studio-inspector-title">Inspector</span>
          <span className="studio-badge" data-testid="strand-count-badge">
            {formatStrandCount(loopCount)}
          </span>
        </div>
        <button
          type="button"
          className="studio-btn studio-icon-btn"
          aria-expanded={true}
          aria-label="Collapse inspector"
          title="Collapse inspector"
          onClick={() => ctx.ui.getState().setInspectorOpen(false)}
        >
          <ChevronRightIcon />
        </button>
      </header>

      <div className="studio-inspector-body">
        <section className="studio-section">
          <button
            type="button"
            className="studio-section-toggle"
            aria-expanded={generateOpen}
            onClick={() => setGenerateOpen((open) => !open)}
          >
            <span>Generate</span>
            {generateOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </button>

          {generateOpen && (
            <div className="studio-section-content">
              <label className="studio-field-row">
                <span className="studio-field-label">Pattern</span>
                <select
                  className="studio-select"
                  value={generatorKind}
                  onChange={(e) => setGeneratorKind(e.target.value as GeneratorKind)}
                >
                  {GENERATOR_KINDS.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>

              {generatorKind === "matrix" && (
                <div className="studio-grid-2">
                  <NumberField
                    label="Rows"
                    min={1}
                    max={24}
                    value={genOptions.matrix.rows}
                    onChange={(rows) =>
                      setGenOptions((prev) => ({ ...prev, matrix: { ...prev.matrix, rows } }))
                    }
                  />
                  <NumberField
                    label="Cols"
                    min={1}
                    max={24}
                    value={genOptions.matrix.cols}
                    onChange={(cols) =>
                      setGenOptions((prev) => ({ ...prev, matrix: { ...prev.matrix, cols } }))
                    }
                  />
                  <NumberField
                    label="Width"
                    min={20}
                    step={20}
                    value={genOptions.matrix.width ?? 400}
                    onChange={(width) =>
                      setGenOptions((prev) => ({ ...prev, matrix: { ...prev.matrix, width } }))
                    }
                  />
                  <NumberField
                    label="Height"
                    min={20}
                    step={20}
                    value={genOptions.matrix.height ?? 300}
                    onChange={(height) =>
                      setGenOptions((prev) => ({ ...prev, matrix: { ...prev.matrix, height } }))
                    }
                  />
                </div>
              )}

              {generatorKind === "polarRing" && (
                <div className="studio-grid-2">
                  <NumberField
                    label="Rings"
                    min={1}
                    max={16}
                    value={genOptions.polarRing.rings}
                    onChange={(rings) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        polarRing: { ...prev.polarRing, rings },
                      }))
                    }
                  />
                  <NumberField
                    label="Sectors"
                    min={3}
                    max={36}
                    value={genOptions.polarRing.sectors}
                    onChange={(sectors) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        polarRing: { ...prev.polarRing, sectors },
                      }))
                    }
                  />
                  <NumberField
                    label="Inner R"
                    min={5}
                    step={5}
                    value={genOptions.polarRing.innerRadius ?? 50}
                    onChange={(innerRadius) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        polarRing: { ...prev.polarRing, innerRadius },
                      }))
                    }
                  />
                  <NumberField
                    label="Outer R"
                    min={10}
                    step={10}
                    value={genOptions.polarRing.outerRadius ?? 200}
                    onChange={(outerRadius) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        polarRing: { ...prev.polarRing, outerRadius },
                      }))
                    }
                  />
                </div>
              )}

              {generatorKind === "perspective" && (
                <div className="studio-grid-2">
                  <NumberField
                    label="Rows"
                    min={1}
                    max={24}
                    value={genOptions.perspective.rows}
                    onChange={(rows) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        perspective: { ...prev.perspective, rows },
                      }))
                    }
                  />
                  <NumberField
                    label="Cols"
                    min={1}
                    max={24}
                    value={genOptions.perspective.cols}
                    onChange={(cols) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        perspective: { ...prev.perspective, cols },
                      }))
                    }
                  />
                  <NumberField
                    label="Width"
                    min={20}
                    step={20}
                    value={genOptions.perspective.width ?? 400}
                    onChange={(width) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        perspective: { ...prev.perspective, width },
                      }))
                    }
                  />
                  <NumberField
                    label="Height"
                    min={20}
                    step={20}
                    value={genOptions.perspective.height ?? 300}
                    onChange={(height) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        perspective: { ...prev.perspective, height },
                      }))
                    }
                  />
                  <NumberField
                    label="Top Scale"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={genOptions.perspective.topScale ?? 0.5}
                    onChange={(topScale) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        perspective: { ...prev.perspective, topScale },
                      }))
                    }
                  />
                </div>
              )}

              {generatorKind === "hexagonal" && (
                <div className="studio-grid-2">
                  <NumberField
                    label="Rows"
                    min={1}
                    max={16}
                    value={genOptions.hexagonal.rows}
                    onChange={(rows) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        hexagonal: { ...prev.hexagonal, rows },
                      }))
                    }
                  />
                  <NumberField
                    label="Cols"
                    min={1}
                    max={16}
                    value={genOptions.hexagonal.cols}
                    onChange={(cols) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        hexagonal: { ...prev.hexagonal, cols },
                      }))
                    }
                  />
                  <NumberField
                    label="Radius"
                    min={8}
                    step={4}
                    value={genOptions.hexagonal.radius ?? 40}
                    onChange={(radius) =>
                      setGenOptions((prev) => ({
                        ...prev,
                        hexagonal: { ...prev.hexagonal, radius },
                      }))
                    }
                  />
                </div>
              )}

              <button
                type="button"
                className="studio-btn studio-btn-primary studio-btn-block"
                onClick={handleApplyGenerator}
              >
                Generate
              </button>
            </div>
          )}
        </section>

        <section className="studio-section">
          <div className="studio-section-heading">Ribbon</div>
          <div className="studio-section-content">
            {RIBBON_SLIDERS.map((spec) => {
              const val = project.ribbon[spec.key];
              return (
                <label key={spec.key} className="studio-slider-row">
                  <div className="studio-slider-header">
                    <span>{spec.label}</span>
                    <span className="studio-mono">
                      {val.toFixed(spec.decimals)}
                      {spec.unit ?? ""}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="studio-range"
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={val}
                    onPointerDown={startSliderTransaction}
                    onPointerUp={finishSliderTransaction}
                    onBlur={finishSliderTransaction}
                    onChange={(e) => handleSliderChange(spec.key, Number(e.target.value))}
                  />
                </label>
              );
            })}

            <div className="studio-field-stack">
              <span className="studio-field-label">Corner Style</span>
              <div className="studio-segmented" role="group" aria-label="Corner Style">
                {CORNER_STYLES.map((style) => {
                  const active = project.ribbon.cornerStyle === style.id;
                  return (
                    <button
                      key={style.id}
                      type="button"
                      className={`studio-seg-btn${active ? " is-active" : ""}`}
                      aria-pressed={active}
                      onClick={() => ctx.doc.getState().setRibbonParams({ cornerStyle: style.id })}
                    >
                      {style.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="studio-section">
          <div className="studio-section-heading">Appearance</div>
          <div className="studio-section-content">
            <div className="studio-color-grid">
              <label className="studio-color-field">
                <span>Ink</span>
                <input
                  type="color"
                  className="studio-color-input"
                  value={colors.inkColor}
                  onChange={(e) => ctx.ui.getState().setCustomInkColor(e.target.value)}
                />
              </label>

              <label className="studio-color-field">
                <span>Background</span>
                <input
                  type="color"
                  className="studio-color-input"
                  value={colors.backgroundColor}
                  onChange={(e) => ctx.ui.getState().setCustomBackgroundColor(e.target.value)}
                />
              </label>
            </div>

            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-block"
              disabled={!hasCustomColors}
              onClick={() => ctx.ui.getState().resetColorsToTheme()}
            >
              Reset to theme
            </button>

            <label className="studio-switch-row">
              <span>Color by Strand</span>
              <input
                type="checkbox"
                checked={colorByStrand}
                onChange={(e) => ctx.ui.getState().setColorByStrand(e.target.checked)}
              />
            </label>
          </div>
        </section>

        <section className="studio-section">
          <div className="studio-section-heading">Snapping &amp; Overlays</div>
          <div className="studio-section-content">
            <label className="studio-switch-row">
              <span>Vertex Snap</span>
              <input
                type="checkbox"
                checked={vertexSnapEnabled}
                onChange={(e) => ctx.ui.getState().setVertexSnapEnabled(e.target.checked)}
              />
            </label>

            {vertexSnapEnabled && (
              <NumberField
                label="Snap Radius (px)"
                min={MIN_VERTEX_SNAP_RADIUS_PX}
                max={MAX_VERTEX_SNAP_RADIUS_PX}
                step={1}
                value={vertexSnapRadiusPx}
                onChange={(radius) => ctx.ui.getState().setVertexSnapRadiusPx(radius)}
              />
            )}

            <label className="studio-switch-row">
              <span>Grid Snap</span>
              <input
                type="checkbox"
                checked={gridSnapEnabled}
                onChange={(e) => ctx.ui.getState().setGridSnapEnabled(e.target.checked)}
              />
            </label>

            {gridSnapEnabled && (
              <NumberField
                label="Grid Spacing"
                min={4}
                step={5}
                value={gridSpacing}
                onChange={(spacing) => {
                  if (spacing > 0) {
                    ctx.ui.getState().setGridSpacing(spacing);
                  }
                }}
              />
            )}

            <label className="studio-switch-row">
              <span>
                Mesh Overlay <kbd className="studio-kbd">M</kbd>
              </span>
              <input
                type="checkbox"
                checked={showMeshOverlay}
                onChange={(e) => ctx.ui.getState().setShowMeshOverlay(e.target.checked)}
              />
            </label>

            <label className="studio-switch-row">
              <span>
                Grid <kbd className="studio-kbd">G</kbd>
              </span>
              <input
                type="checkbox"
                checked={showGrid}
                onChange={(e) => ctx.ui.getState().setShowGrid(e.target.checked)}
              />
            </label>
          </div>
        </section>
      </div>
    </aside>
  );
}
