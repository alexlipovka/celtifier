import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  BRAID_FRIEZE_PRESETS,
  MAX_BRAID_ROWS,
  MIN_BRAID_BAYS,
  MIN_BRAID_PERIOD,
  MIN_BRAID_ROWS,
  PRIME_KNOT_PRESETS,
} from "../core/index.ts";
import type { BraidFriezePreset, CoonsPatchPreset, PrimeKnotId } from "../core/index.ts";
import {
  DEFAULT_GENERATOR_OPTIONS,
  DEFAULT_IMAGE_GENERATOR_OPTIONS,
  MAX_VERTEX_SNAP_RADIUS_PX,
  MIN_VERTEX_SNAP_RADIUS_PX,
  applyGenerator,
  stageGenerator,
  startCoonsStaging,
} from "../editor/index.ts";
import type {
  EditorContext,
  GeneratorKind,
  GeneratorOptionsMap,
} from "../editor/index.ts";
import { ChevronRightIcon, InspectorToggleIcon } from "./Icons.tsx";
import { LayersSection } from "./LayersSection.tsx";
import { MotifsSection } from "./MotifsSection.tsx";
import { ImageGeneratorControls } from "./ImageGeneratorControls.tsx";
import { canMakeSingleStrand, closeSeamDoors, hasSeams, makeSingleStrand, openSeamDoors } from "./inspectorActions.ts";
import { InspectorSection, NumberField, Segmented } from "./inspectorControls.tsx";
import {
  AppearanceSection,
  BendsAndCornersSection,
  COONS_PRESET_OPTIONS,
  CoonsStagingControls,
  Extrusion3dSection,
  RibbonSection,
  StampSection,
  SymmetrySection,
  TopologySection,
} from "./InspectorSections.tsx";
import { formatRolfsenUnicode } from "./KnotMath.tsx";
import { formatStrandCount } from "./studioHelpers.ts";

export interface InspectorProps {
  readonly ctx: EditorContext;
  readonly fitToView: () => void;
}

type GeneratorOptionsState = {
  [K in GeneratorKind]: GeneratorOptionsMap[K];
};

export type PatternKind = GeneratorKind | "coonsPatch" | "image";

export const PATTERN_KINDS: readonly { readonly id: PatternKind; readonly label: string }[] = [
  { id: "matrix", label: "Matrix" },
  { id: "polarRing", label: "Polar Ring" },
  { id: "perspective", label: "Perspective" },
  { id: "hexagonal", label: "Hexagonal" },
  { id: "triangular", label: "Triangular" },
  { id: "primeKnot", label: "Prime Knot" },
  { id: "braidFrieze", label: "Braid Frieze" },
  { id: "coonsPatch", label: "Coons Patch" },
  { id: "image", label: "Image" },
];

/** Matches the `max-width: 640px` phone layout in studio.css. */
const PHONE_WIDTH_QUERY = "(max-width: 640px)";

interface CoonsSetup {
  readonly rows: number;
  readonly cols: number;
  readonly preset: CoonsPatchPreset;
}

export interface GeneratorControlsProps {
  readonly ctx: EditorContext;
  readonly fitToView?: () => void;
  readonly initialKind?: PatternKind;
  readonly initialGenOptions?: Partial<GeneratorOptionsState>;
}

export function GeneratorControls({
  ctx,
  fitToView = () => {},
  initialKind = "matrix",
  initialGenOptions,
}: GeneratorControlsProps) {
  const coonsStaging = useStore(ctx.transient, (s) => s.coonsDraft !== null);
  const [generatorKind, setGeneratorKind] = useState<PatternKind>(initialKind);
  const [coonsSetup, setCoonsSetup] = useState<CoonsSetup>({ rows: 4, cols: 6, preset: "rectangle" });
  const [imageOptions, setImageOptions] = useState(DEFAULT_IMAGE_GENERATOR_OPTIONS);
  const [genOptions, setGenOptions] = useState<GeneratorOptionsState>(() => ({
    matrix: { ...DEFAULT_GENERATOR_OPTIONS.matrix, ...initialGenOptions?.matrix },
    polarRing: { ...DEFAULT_GENERATOR_OPTIONS.polarRing, ...initialGenOptions?.polarRing },
    perspective: { ...DEFAULT_GENERATOR_OPTIONS.perspective, ...initialGenOptions?.perspective },
    hexagonal: { ...DEFAULT_GENERATOR_OPTIONS.hexagonal, ...initialGenOptions?.hexagonal },
    triangular: { ...DEFAULT_GENERATOR_OPTIONS.triangular, ...initialGenOptions?.triangular },
    primeKnot: { ...DEFAULT_GENERATOR_OPTIONS.primeKnot, ...initialGenOptions?.primeKnot },
    braidFrieze: { ...DEFAULT_GENERATOR_OPTIONS.braidFrieze, ...initialGenOptions?.braidFrieze },
  }));

  const updateGenField = <K extends GeneratorKind, F extends keyof GeneratorOptionsState[K]>(
    kind: K,
    field: F,
    value: GeneratorOptionsState[K][F],
  ): void => {
    setGenOptions((prev) => ({
      ...prev,
      [kind]: { ...prev[kind], [field]: value },
    }));
  };

  const handleApplyGenerator = (): void => {
    if (generatorKind === "coonsPatch") {
      if (startCoonsStaging(ctx, coonsSetup).ok) {
        fitToView();
      }
      return;
    }
    if (generatorKind === "image") {
      return;
    }
    const res = applyGenerator(ctx, generatorKind, genOptions[generatorKind]);
    if (res.ok) {
      fitToView();
    }
  };

  const braidPreset = genOptions.braidFrieze.preset ?? "mercat1of3";

  return (
    <InspectorSection ctx={ctx} id="generate" title="Generate">
      <>
        <>
          <label className="studio-field-row">
            <span className="studio-field-label">Pattern</span>
            <select
              className="studio-select"
              value={generatorKind}
              disabled={coonsStaging}
              onChange={(e) => setGeneratorKind(e.target.value as PatternKind)}
            >
              {PATTERN_KINDS.map((g) => (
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
                onChange={(rows) => updateGenField("matrix", "rows", rows)}
              />
              <NumberField
                label="Cols"
                min={1}
                max={24}
                value={genOptions.matrix.cols}
                onChange={(cols) => updateGenField("matrix", "cols", cols)}
              />
              <NumberField
                label="Width"
                min={20}
                step={20}
                value={genOptions.matrix.width ?? 400}
                onChange={(width) => updateGenField("matrix", "width", width)}
              />
              <NumberField
                label="Height"
                min={20}
                step={20}
                value={genOptions.matrix.height ?? 300}
                onChange={(height) => updateGenField("matrix", "height", height)}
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
                onChange={(rings) => updateGenField("polarRing", "rings", rings)}
              />
              <NumberField
                label="Sectors"
                min={3}
                max={36}
                value={genOptions.polarRing.sectors}
                onChange={(sectors) => updateGenField("polarRing", "sectors", sectors)}
              />
              <NumberField
                label="Inner R"
                min={5}
                step={5}
                value={genOptions.polarRing.innerRadius ?? 50}
                onChange={(innerRadius) => updateGenField("polarRing", "innerRadius", innerRadius)}
              />
              <NumberField
                label="Outer R"
                min={10}
                step={10}
                value={genOptions.polarRing.outerRadius ?? 200}
                onChange={(outerRadius) => updateGenField("polarRing", "outerRadius", outerRadius)}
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
                onChange={(rows) => updateGenField("perspective", "rows", rows)}
              />
              <NumberField
                label="Cols"
                min={1}
                max={24}
                value={genOptions.perspective.cols}
                onChange={(cols) => updateGenField("perspective", "cols", cols)}
              />
              <NumberField
                label="Width"
                min={20}
                step={20}
                value={genOptions.perspective.width ?? 400}
                onChange={(width) => updateGenField("perspective", "width", width)}
              />
              <NumberField
                label="Height"
                min={20}
                step={20}
                value={genOptions.perspective.height ?? 300}
                onChange={(height) => updateGenField("perspective", "height", height)}
              />
              <NumberField
                label="Top Scale"
                min={0.1}
                max={1}
                step={0.05}
                value={genOptions.perspective.topScale ?? 0.5}
                onChange={(topScale) => updateGenField("perspective", "topScale", topScale)}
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
                onChange={(rows) => updateGenField("hexagonal", "rows", rows)}
              />
              <NumberField
                label="Cols"
                min={1}
                max={16}
                value={genOptions.hexagonal.cols}
                onChange={(cols) => updateGenField("hexagonal", "cols", cols)}
              />
              <NumberField
                label="Radius"
                min={8}
                step={4}
                value={genOptions.hexagonal.radius ?? 40}
                onChange={(radius) => updateGenField("hexagonal", "radius", radius)}
              />
            </div>
          )}

          {generatorKind === "triangular" && (
            <div className="studio-grid-2">
              <NumberField
                label="Rows"
                min={1}
                max={16}
                value={genOptions.triangular.rows}
                onChange={(rows) => updateGenField("triangular", "rows", rows)}
              />
              <NumberField
                label="Cols"
                min={1}
                max={16}
                value={genOptions.triangular.cols}
                onChange={(cols) => updateGenField("triangular", "cols", cols)}
              />
              <NumberField
                label="Side"
                min={12}
                step={4}
                value={genOptions.triangular.sideLength ?? 56}
                onChange={(sideLength) => updateGenField("triangular", "sideLength", sideLength)}
              />
            </div>
          )}

          {generatorKind === "primeKnot" && (
            <>
              <label className="studio-field-row">
                <span className="studio-field-label">Knot</span>
                <select
                  className="studio-select"
                  value={genOptions.primeKnot.knot}
                  onChange={(e) => updateGenField("primeKnot", "knot", e.target.value as PrimeKnotId)}
                >
                  {PRIME_KNOT_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name === p.id ? formatRolfsenUnicode(p.id) : `${p.name} (${formatRolfsenUnicode(p.id)})`}
                    </option>
                  ))}
                </select>
              </label>
              <NumberField
                label="Size"
                min={80}
                max={800}
                step={20}
                value={genOptions.primeKnot.size ?? 300}
                onChange={(size) => updateGenField("primeKnot", "size", size)}
              />
            </>
          )}

          {generatorKind === "braidFrieze" && (
            <>
              <label className="studio-field-row">
                <span className="studio-field-label">Preset</span>
                <select
                  className="studio-select"
                  value={braidPreset}
                  onChange={(e) => updateGenField("braidFrieze", "preset", e.target.value as BraidFriezePreset)}
                >
                  {BRAID_FRIEZE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="studio-grid-2">
                <NumberField
                  label="Rows"
                  min={MIN_BRAID_ROWS}
                  max={MAX_BRAID_ROWS}
                  value={genOptions.braidFrieze.rows}
                  onChange={(rows) => updateGenField("braidFrieze", "rows", rows)}
                />
                <NumberField
                  label="Bays"
                  min={MIN_BRAID_BAYS}
                  max={32}
                  value={genOptions.braidFrieze.bays}
                  onChange={(bays) => updateGenField("braidFrieze", "bays", bays)}
                />
                <NumberField
                  label="Cell R"
                  min={12}
                  step={4}
                  value={genOptions.braidFrieze.cellRadius ?? 36}
                  onChange={(cellRadius) => updateGenField("braidFrieze", "cellRadius", cellRadius)}
                />
                {braidPreset === "periodic" && (
                  <NumberField
                    label="Period"
                    min={MIN_BRAID_PERIOD}
                    max={12}
                    value={genOptions.braidFrieze.period ?? 3}
                    onChange={(period) => updateGenField("braidFrieze", "period", period)}
                  />
                )}
                {braidPreset !== "full" && (
                  <NumberField
                    label="Offset"
                    min={0}
                    max={16}
                    value={genOptions.braidFrieze.offset ?? 0}
                    onChange={(offset) => updateGenField("braidFrieze", "offset", offset)}
                  />
                )}
              </div>
            </>
          )}

          {generatorKind === "coonsPatch" && !coonsStaging && (
            <>
              <div className="studio-grid-2">
                <NumberField
                  label="Rows"
                  min={1}
                  max={24}
                  value={coonsSetup.rows}
                  onChange={(rows) => setCoonsSetup((prev) => ({ ...prev, rows }))}
                />
                <NumberField
                  label="Cols"
                  min={1}
                  max={24}
                  value={coonsSetup.cols}
                  onChange={(cols) => setCoonsSetup((prev) => ({ ...prev, cols }))}
                />
              </div>
              <Segmented
                label="Preset"
                options={COONS_PRESET_OPTIONS}
                columns={3}
                value={coonsSetup.preset}
                onChange={(preset) => setCoonsSetup((prev) => ({ ...prev, preset }))}
              />
            </>
          )}

          {generatorKind === "image" && (
            <ImageGeneratorControls
              ctx={ctx}
              options={imageOptions}
              setOptions={setImageOptions}
              onApplied={fitToView}
            />
          )}

          {coonsStaging && <CoonsStagingControls ctx={ctx} onApplied={fitToView} />}

          {!coonsStaging && generatorKind === "coonsPatch" && (
            <button
              type="button"
              className="studio-btn studio-btn-primary studio-btn-block"
              onClick={handleApplyGenerator}
            >
              Start Staging
            </button>
          )}

          {generatorKind !== "coonsPatch" && generatorKind !== "image" && (
            <div className="studio-grid-2">
              <button
                type="button"
                className="studio-btn studio-btn-primary"
                title="Replace the canvas with this pattern"
                onClick={handleApplyGenerator}
              >
                Generate
              </button>
              <button
                type="button"
                className="studio-btn"
                title="Place this pattern as a stamp beside what is on the canvas"
                onClick={() => stageGenerator(ctx, generatorKind, genOptions[generatorKind])}
              >
                Add
              </button>
            </div>
          )}
        </>
      </>
    </InspectorSection>
  );
}

export function Inspector({ ctx, fitToView }: InspectorProps) {
  const viewMode = useStore(ctx.ui, (s) => s.viewMode);
  const inspectorOpen = useStore(ctx.ui, (s) => s.inspectorOpen);
  const vertexSnapEnabled = useStore(ctx.ui, (s) => s.vertexSnapEnabled);
  const vertexSnapRadiusPx = useStore(ctx.ui, (s) => s.vertexSnapRadiusPx);
  const gridSnapEnabled = useStore(ctx.ui, (s) => s.gridSnapEnabled);
  const gridSpacing = useStore(ctx.ui, (s) => s.gridSpacing);
  const showMeshOverlay = useStore(ctx.ui, (s) => s.showMeshOverlay);
  const showGrid = useStore(ctx.ui, (s) => s.showGrid);
  const showFabricationOutlines = useStore(ctx.ui, (s) => s.showFabricationOutlines);

  const strandCount = useStore(ctx.doc, (s) => s.getDerived().topology.strands.length);
  const singleStrandAvailable = useStore(ctx.doc, (s) => canMakeSingleStrand(s.getDerived()));
  const seamDoorsAvailable = useStore(ctx.doc, (s) => hasSeams(s.project));

  const panelRef = useRef<HTMLElement | null>(null);

  // Publishes the panel's height so the status pill clears the phone bottom sheet. Phone width only: on desktop
  // the top chrome's observer resizes this panel, and observing it too trips a ResizeObserver loop error.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === "undefined" || typeof window.matchMedia !== "function") return;
    const root = document.documentElement;
    const phone = window.matchMedia(PHONE_WIDTH_QUERY);
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--studio-inspector-height", `${el.getBoundingClientRect().height}px`);
    });
    const sync = (): void => {
      if (phone.matches) {
        observer.observe(el);
      } else {
        observer.disconnect();
        root.style.removeProperty("--studio-inspector-height");
      }
    };
    sync();
    phone.addEventListener("change", sync);
    return () => {
      phone.removeEventListener("change", sync);
      observer.disconnect();
      root.style.removeProperty("--studio-inspector-height");
    };
  }, [inspectorOpen]);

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
          <span className="studio-badge">{formatStrandCount(strandCount)}</span>
        </button>
      </div>
    );
  }

  return (
    <aside ref={panelRef} className="studio-panel studio-inspector" aria-label="Inspector">
      <header className="studio-inspector-header">
        <div className="studio-inspector-title-group">
          <span className="studio-inspector-title">Inspector</span>
          <span className="studio-badge" data-testid="strand-count-badge">
            {formatStrandCount(strandCount)}
          </span>
          <button
            type="button"
            className="studio-btn studio-btn-subtle studio-btn-compact"
            disabled={!singleStrandAvailable}
            title="Flip edges until the knot is one continuous strand"
            onClick={() => makeSingleStrand(ctx)}
          >
            Make Single Strand
          </button>
          {seamDoorsAvailable && (
            <>
              <button
                type="button"
                className="studio-btn studio-btn-subtle studio-btn-compact"
                title="Open welded seams until the joined pieces share one strand"
                onClick={() => openSeamDoors(ctx)}
              >
                Open doors
              </button>
              <button
                type="button"
                className="studio-btn studio-btn-subtle studio-btn-compact"
                title="Turn every welded seam back into a wall"
                onClick={() => closeSeamDoors(ctx)}
              >
                Close doors
              </button>
            </>
          )}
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
        {viewMode === "3d" && <Extrusion3dSection ctx={ctx} />}

        <LayersSection ctx={ctx} />

        <StampSection ctx={ctx} />
        <GeneratorControls ctx={ctx} fitToView={fitToView} />
        <MotifsSection ctx={ctx} />

        <RibbonSection ctx={ctx} />
        <BendsAndCornersSection ctx={ctx} />
        <AppearanceSection ctx={ctx} />
        <TopologySection ctx={ctx} />
        {viewMode === "2d" && (
          <>
            <SymmetrySection ctx={ctx} />

            <InspectorSection ctx={ctx} id="snapping" title="Snapping & Overlays">
              <>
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

                <label className="studio-switch-row">
                  <span>Fabrication Outlines</span>
                  <input
                    type="checkbox"
                    checked={showFabricationOutlines}
                    onChange={(e) => ctx.ui.getState().setShowFabricationOutlines(e.target.checked)}
                  />
                </label>
              </>
            </InspectorSection>
          </>
        )}
      </div>
    </aside>
  );
}
