import { Fragment, useState } from "react";
import { useStore } from "zustand";
import {
  MAX_JONES_REDUCED_CROSSINGS,
  MAX_RIBBON_WIDTH,
  MIN_RIBBON_WIDTH,
  STRAND_PALETTES,
  STRAND_PALETTE_IDS,
  hasAutoCrossingAngles,
  getKnotLayers,
  plainLineJoin,
} from "../core/index.ts";
import type {
  BaseplateMode,
  CoonsPatchPreset,
  CrossingAngleMode,
  ExtrusionProfile,
  KnotInvariants,
  MeshQuality,
  RibbonParams,
  RibbonStyle,
  StrandPaletteId,
  StrandStyle,
  SubdivisionBoundaryMode,
} from "../core/index.ts";
import {
  DEFAULT_EXTRUSION_3D_PREFERENCES,
  MAX_SYMMETRY_ORDER,
  MIN_SYMMETRY_ORDER,
  applyCoonsStaging,
  applyStampStaging,
  cancelCoonsStaging,
  cancelStampStaging,
  flipStamp,
  getVisibleWidthPinch,
  resolveStrandColors,
  resolveUiCanvasColors,
  rotateStampQuarter,
  setCoonsGrid,
  setCoonsPreset,
  setStampRotation,
  setStampScale,
} from "../editor/index.ts";
import type { EditorContext, SymmetryMode } from "../editor/index.ts";
import {
  BEND_STYLE_OPTIONS,
  CORNER_JOIN_OPTIONS,
  CORNER_STYLE_OPTIONS,
  END_CAP_OPTIONS,
} from "./cornerStyleOptions.ts";
import {
  canMakeSingleStrand,
  centerSymmetryOnMesh,
  closeSeamDoors,
  countShapeOverrides,
  findStrandIndex,
  fitRibbonWidthToMesh,
  hasCatsEars,
  hasSeams,
  makeSingleStrand,
  openSeamDoors,
  subdivideMesh,
} from "./inspectorActions.ts";
import {
  ColorField,
  CommittedNumberField,
  InspectorSection,
  NumberField,
  Segmented,
  SliderRow,
  useLiveEditCommitter,
  useSliderTransaction,
} from "./inspectorControls.tsx";
import { angleToMiterLimit, miterLimitToAngle } from "./studioHelpers.ts";
import { BEND_GLYPHS, CAP_GLYPHS, CORNER_GLYPHS, JOIN_GLYPHS, RIBBON_GLYPHS } from "./styleGlyphs.tsx";
import { ClassificationLabel, JonesPolynomial, formatSignedInteger } from "./KnotMath.tsx";

interface SectionProps {
  readonly ctx: EditorContext;
}

const RIBBON_SLIDERS: readonly {
  readonly key: "ribbonWidth" | "crossingGap" | "weaveAngleDeg" | "tension" | "smoothing";
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly decimals: number;
}[] = [
  { key: "ribbonWidth", label: "Width", min: MIN_RIBBON_WIDTH, max: MAX_RIBBON_WIDTH, step: 0.5, unit: "px", decimals: 1 },
  { key: "crossingGap", label: "Gap", min: 0, max: 20, step: 0.5, unit: "px", decimals: 1 },
  { key: "weaveAngleDeg", label: "Weave Angle", min: 15, max: 75, step: 1, unit: "°", decimals: 0 },
  { key: "tension", label: "Tension", min: 0.1, max: 1.2, step: 0.05, decimals: 2 },
  { key: "smoothing", label: "Smoothing", min: 0, max: 1, step: 0.05, decimals: 2 },
];

const STRAND_STYLE_OPTIONS: readonly { readonly id: StrandStyle; readonly label: string }[] = [
  { id: "curved", label: "Curved" },
  { id: "straight", label: "Straight" },
];

const CROSSING_ANGLE_OPTIONS: readonly { readonly id: CrossingAngleMode; readonly label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "manual", label: "Manual" },
];

const RIBBON_STYLE_OPTIONS: readonly { readonly id: RibbonStyle; readonly label: string }[] = [
  { id: "solid", label: "Solid" },
  { id: "outlined", label: "Outlined" },
  { id: "double", label: "Double" },
  { id: "interlaced", label: "Interlaced" },
];

function FitWidthControl({ ctx }: SectionProps) {
  const hasStrands = useStore(ctx.doc, (s) => s.getDerived().geometry.strands.length > 0);
  const geometryVersion = useStore(ctx.doc, (s) => s.getDerived().geometryVersion);
  const pinch = useStore(ctx.transient, (s) => getVisibleWidthPinch(s, { geometryVersion }));
  return (
    <>
      <button
        type="button"
        className="studio-btn studio-btn-subtle studio-fit-width"
        title="Set the widest ribbon that keeps clear of mesh vertices and neighbouring strands"
        disabled={!hasStrands}
        onClick={() => fitRibbonWidthToMesh(ctx)}
      >
        Fit Width
      </button>
      {pinch !== null && (
        <span className="studio-field-label">
          Limited by a {pinch.kind === "vertex" ? "mesh vertex" : "neighbouring strand"}, ringed on the 2D canvas
        </span>
      )}
    </>
  );
}

export function RibbonSection({ ctx }: SectionProps) {
  const ribbon = useStore(ctx.doc, (s) => s.project.ribbon);
  const hasWidthOverrides = useStore(ctx.doc, (s) => (s.project.widthOverrides?.length ?? 0) > 0);
  const tx = useSliderTransaction(ctx);

  const ribbonSliders = RIBBON_SLIDERS.filter(({ key }) => key !== "smoothing" || !hasAutoCrossingAngles(ribbon));

  const setRibbonValue = (key: keyof RibbonParams, value: number): void =>
    tx.change(
      (doc) => doc.updateRibbonParamsLive({ [key]: value }),
      (doc) => doc.setRibbonParams({ [key]: value }),
    );

  return (
    <InspectorSection ctx={ctx} id="ribbon" title="Ribbon">
      {ribbonSliders.map(({ key, ...spec }) => (
        <Fragment key={key}>
          <SliderRow {...spec} value={ribbon[key]} tx={tx} onChange={(value) => setRibbonValue(key, value)} />
          {key === "ribbonWidth" && <FitWidthControl ctx={ctx} />}
          {key === "ribbonWidth" && hasWidthOverrides && (
            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-block"
              title="Give every strand the ribbon Width again"
              onClick={() => ctx.doc.getState().resetAllWidthOverrides()}
            >
              Reset widths
            </button>
          )}
        </Fragment>
      ))}

      <Segmented
        label="Strand Style"
        inline
        options={STRAND_STYLE_OPTIONS}
        value={ribbon.strandStyle}
        onChange={(strandStyle) => ctx.doc.getState().setRibbonParams({ strandStyle })}
      />

      {ribbon.strandStyle === "straight" && (
        <Segmented
          label="Crossing Angle"
          inline
          options={CROSSING_ANGLE_OPTIONS}
          value={ribbon.crossingAngleMode}
          onChange={(crossingAngleMode) => ctx.doc.getState().setRibbonParams({ crossingAngleMode })}
        />
      )}
    </InspectorSection>
  );
}

/** Project-wide styles for where a strand turns back: along a wall edge (Bend) and at a wall vertex (Corner). */
export function BendsAndCornersSection({ ctx }: SectionProps) {
  const ribbon = useStore(ctx.doc, (s) => s.project.ribbon);
  const overrideCount = useStore(ctx.doc, (s) => countShapeOverrides(s.project));
  const hasEars = useStore(ctx.doc, (s) => hasCatsEars(s.project));
  const tx = useSliderTransaction(ctx);

  return (
    <InspectorSection ctx={ctx} id="shape" title="Bends & Corners">
      <Segmented
        label="Bend Style"
        hint="How a strand turns back along a wall edge"
        options={BEND_STYLE_OPTIONS}
        glyphs={BEND_GLYPHS}
        value={ribbon.cornerStyle}
        onChange={(cornerStyle) => ctx.doc.getState().setRibbonParams({ cornerStyle })}
      />

      <Segmented
        label="Corner Style"
        hint="How a strand turns where two walls meet at a vertex"
        options={CORNER_STYLE_OPTIONS}
        glyphs={CORNER_GLYPHS}
        columns={4}
        value={ribbon.vertexCornerStyle}
        onChange={(vertexCornerStyle) => ctx.doc.getState().setRibbonParams({ vertexCornerStyle })}
      />

      {hasEars && (
        <SliderRow
          label="Ear Reach"
          min={0}
          max={1}
          step={0.05}
          decimals={2}
          value={ribbon.earReach}
          tx={tx}
          onChange={(value) =>
            tx.change(
              (doc) => doc.updateRibbonParamsLive({ earReach: value }),
              (doc) => doc.setRibbonParams({ earReach: value }),
            )
          }
        />
      )}

      {overrideCount > 0 && (
        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-block"
          title="Clear every bend and corner painted with the Shape tool, and put every moved turn back"
          onClick={() => ctx.doc.getState().resetAllShapeOverrides()}
        >
          Reset shapes ({overrideCount})
        </button>
      )}
    </InspectorSection>
  );
}

const MAX_SWATCHES = 24;

export function AppearanceSection({ ctx }: SectionProps) {
  const themePreference = useStore(ctx.ui, (s) => s.themePreference);
  const systemDark = useStore(ctx.ui, (s) => s.systemDark);
  const pinnedStrandId = useStore(ctx.ui, (s) => s.pinnedStrandId);
  const style = useStore(ctx.doc, (s) => s.project.style);
  const stroke = useStore(ctx.doc, (s) => s.project.ribbonStroke);
  const strands = useStore(ctx.doc, (s) => s.getDerived().geometry.strands);
  const live = useLiveEditCommitter(ctx);
  const tx = useSliderTransaction(ctx);

  const colors = resolveUiCanvasColors({ themePreference, systemDark }, style);
  const ink = colors.inkColor;
  const strandColors = resolveStrandColors(style, strands.length, colors);
  const hasCustomColors = style.inkColor !== null || style.backgroundColor !== null;
  const pinnedIndex = findStrandIndex(strands, pinnedStrandId);
  const pinnedHasOverride = pinnedIndex !== null && style.strandColors[String(pinnedIndex)] !== undefined;
  const paletteValue = style.colorMode === "single" ? "single" : style.paletteId;

  return (
    <InspectorSection ctx={ctx} id="appearance" title="Appearance">
      <>
        <Segmented
          label="Ribbon Style"
          options={RIBBON_STYLE_OPTIONS}
          glyphs={RIBBON_GLYPHS}
          value={stroke.ribbonStyle}
          onChange={(ribbonStyle) => ctx.doc.getState().setRibbonStroke({ ribbonStyle })}
        />

        {stroke.ribbonStyle === "outlined" && (
          <>
            <SliderRow
              label="Outline Width"
              min={0.5}
              max={8}
              step={0.25}
              decimals={2}
              unit="px"
              value={stroke.outlineWidth}
              tx={tx}
              onChange={(outlineWidth) =>
                tx.change(
                  (doc) => doc.updateRibbonStrokeLive({ outlineWidth }),
                  (doc) => doc.setRibbonStroke({ outlineWidth }),
                )
              }
            />
            <div className="studio-color-grid">
              <ColorField
                label="Outline Color"
                value={stroke.outlineColor ?? ink}
                live={live}
                onLive={(doc, outlineColor) => doc.updateRibbonStrokeLive({ outlineColor })}
              />
              <button
                type="button"
                className="studio-btn studio-btn-subtle"
                disabled={stroke.outlineColor === null}
                onClick={() => ctx.doc.getState().setRibbonStroke({ outlineColor: null })}
              >
                Use ink
              </button>
            </div>
          </>
        )}

        {(stroke.ribbonStyle === "double" || stroke.ribbonStyle === "interlaced") && (
          <SliderRow
            label="Inner Gap Ratio"
            min={0.05}
            max={0.9}
            step={0.05}
            decimals={2}
            value={stroke.doubleGapRatio}
            tx={tx}
            onChange={(doubleGapRatio) =>
              tx.change(
                (doc) => doc.updateRibbonStrokeLive({ doubleGapRatio }),
                (doc) => doc.setRibbonStroke({ doubleGapRatio }),
              )
            }
          />
        )}

        <Segmented
          label="Line Join"
          options={CORNER_JOIN_OPTIONS}
          glyphs={JOIN_GLYPHS}
          value={stroke.cornerJoin}
          onChange={(cornerJoin) => ctx.doc.getState().setRibbonStroke({ cornerJoin })}
        />
        {plainLineJoin(stroke.cornerJoin) === "miter" && (
          <SliderRow
            label="Miter Limit"
            title="The sharpest corner that keeps its whole tip"
            min={1}
            max={120}
            step={1}
            decimals={0}
            unit="°"
            value={miterLimitToAngle(stroke.miterLimit)}
            tx={tx}
            onChange={(angle) => {
              const miterLimit = angleToMiterLimit(angle);
              tx.change(
                (doc) => doc.updateRibbonStrokeLive({ miterLimit }),
                (doc) => doc.setRibbonStroke({ miterLimit }),
              );
            }}
          />
        )}
        <Segmented
          label="End Cap"
          options={END_CAP_OPTIONS}
          glyphs={CAP_GLYPHS}
          value={stroke.endCap}
          onChange={(endCap) => ctx.doc.getState().setRibbonStroke({ endCap })}
        />

        <label className="studio-field-row">
          <span className="studio-field-label">Strand Colors</span>
          <select
            className="studio-select"
            value={paletteValue}
            onChange={(e) => {
              const value = e.target.value;
              ctx.doc
                .getState()
                .setProjectStyle(
                  value === "single"
                    ? { colorMode: "single" }
                    : { colorMode: "palette", paletteId: value as StrandPaletteId },
                );
            }}
          >
            <option value="single">Single color</option>
            {STRAND_PALETTE_IDS.map((id) => (
              <option key={id} value={id}>
                {STRAND_PALETTES[id].label}
              </option>
            ))}
          </select>
        </label>

        <div className="studio-color-grid">
          <ColorField
            label="Ink"
            value={colors.inkColor}
            live={live}
            onLive={(doc, inkColor) => doc.updateProjectStyleLive({ inkColor })}
          />
          <ColorField
            label="Background"
            value={colors.backgroundColor}
            live={live}
            onLive={(doc, backgroundColor) => doc.updateProjectStyleLive({ backgroundColor })}
          />
        </div>

        {hasCustomColors && (
          <button
            type="button"
            className="studio-btn studio-btn-subtle studio-btn-block"
            onClick={() => ctx.doc.getState().setProjectStyle({ inkColor: null, backgroundColor: null })}
          >
            Reset to theme
          </button>
        )}

        {strands.length > 0 && (
          <div className="studio-swatch-strip" role="group" aria-label="Strand colors">
            {strands.slice(0, MAX_SWATCHES).map((strand, i) => {
              const pinned = strand.strandId === pinnedStrandId;
              return (
                <button
                  key={strand.strandId}
                  type="button"
                  className={`studio-swatch${pinned ? " is-active" : ""}`}
                  style={{ background: strandColors[i] }}
                  aria-pressed={pinned}
                  title={`Strand ${i + 1}${pinned ? " (pinned)" : ""}`}
                  onClick={() => ctx.ui.getState().setPinnedStrandId(pinned ? null : strand.strandId)}
                />
              );
            })}
            {strands.length > MAX_SWATCHES && (
              <span className="studio-field-label">+{strands.length - MAX_SWATCHES}</span>
            )}
          </div>
        )}

        {pinnedIndex !== null && (
          <div className="studio-color-grid">
            <ColorField
              label={`Strand ${pinnedIndex + 1}`}
              value={strandColors[pinnedIndex] ?? colors.inkColor}
              live={live}
              onLive={(doc, color) =>
                doc.updateProjectStyleLive({
                  strandColors: { ...doc.project.style.strandColors, [String(pinnedIndex)]: color },
                })
              }
            />
            <button
              type="button"
              className="studio-btn studio-btn-subtle"
              disabled={!pinnedHasOverride}
              onClick={() => ctx.doc.getState().setStrandColorOverride(pinnedIndex, null)}
            >
              Reset to palette
            </button>
          </div>
        )}
      </>
    </InspectorSection>
  );
}

const BOUNDARY_OPTIONS: readonly { readonly id: SubdivisionBoundaryMode; readonly label: string }[] = [
  { id: "pinCorners", label: "Pin Corners" },
  { id: "smooth", label: "Smooth" },
];

function renderTopologyClassification(invariants: KnotInvariants, linksOverlap: boolean) {
  if (invariants.strandCount === 0) {
    return "Empty";
  }
  if (linksOverlap) {
    return "Links overlap";
  }
  if (invariants.openStrandCount > 0) {
    return "Open tangle";
  }
  if (invariants.classification !== null) {
    return <ClassificationLabel classification={invariants.classification} showMirror />;
  }
  return invariants.exactWithinBudget ? "Unidentified" : `Skipped (> ${MAX_JONES_REDUCED_CROSSINGS} reduced)`;
}

export function TopologySection({ ctx }: SectionProps) {
  const invariants = useStore(ctx.doc, (s) => s.getDerived().invariants);
  const linksOverlap = useStore(ctx.doc, (s) => s.getDerived().linkOverlaps.length > 0);
  const showTaitGraph = useStore(ctx.ui, (s) => s.showTaitGraph);
  const showRedundantCrossings = useStore(ctx.ui, (s) => s.showRedundantCrossings);
  const singleStrandAvailable = useStore(ctx.doc, (s) => canMakeSingleStrand(s.getDerived()));
  const seamDoorsAvailable = useStore(ctx.doc, (s) => hasSeams(s.project));

  const redundantCount = invariants.redundantCrossings.length;
  const isOpenTangle = invariants.openStrandCount > 0;
  const unavailable = linksOverlap ? "N/A (links overlap)" : isOpenTangle ? "N/A (open tangle)" : null;
  const crossingsText =
    invariants.reducedCrossingCount !== invariants.crossingCount
      ? `${invariants.crossingCount} (${invariants.reducedCrossingCount} reduced)`
      : String(invariants.crossingCount);
  const altLabel = invariants.isAlternating ? "Alternating" : "Non-alternating";
  const strandsText =
    invariants.strandCount === 0
      ? "0"
      : isOpenTangle
        ? invariants.loopCount > 0
          ? `${invariants.strandCount} (${invariants.openStrandCount} open, ${invariants.loopCount} closed) · ${altLabel}`
          : `${invariants.openStrandCount} open · ${altLabel}`
        : `${invariants.strandCount} · ${altLabel}`;

  return (
    <InspectorSection ctx={ctx} id="topology" title="Topology">
      <>
        <div className="studio-topology-readout" data-testid="topology-readout">
          <div className="studio-topology-row">
            <span className="studio-field-label">Knot / Link</span>
            <span>{renderTopologyClassification(invariants, linksOverlap)}</span>
          </div>
          <div className="studio-topology-row">
            <span className="studio-field-label">Strands</span>
            <span>{strandsText}</span>
          </div>
          <div className="studio-topology-row">
            <span className="studio-field-label">Crossings</span>
            <span>{crossingsText}</span>
          </div>
          <div className="studio-topology-row">
            <span className="studio-field-label">
              Writhe <var className="studio-math">w</var>
            </span>
            <span className={unavailable !== null ? "studio-field-label" : "studio-mono"}>
              {unavailable ?? formatSignedInteger(invariants.writhe)}
            </span>
          </div>
          {invariants.strandCount > 0 && (
            <div className="studio-topology-row studio-topology-row-poly">
              <span className="studio-field-label studio-math">
                <var>V</var>(<var>t</var>)
              </span>
              {unavailable !== null ? (
                <span className="studio-field-label">{unavailable}</span>
              ) : invariants.exactWithinBudget && invariants.jonesPolynomial !== null ? (
                <JonesPolynomial poly={invariants.jonesPolynomial} />
              ) : (
                <span className="studio-field-label">{`Skipped (> ${MAX_JONES_REDUCED_CROSSINGS} reduced crossings)`}</span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-block"
          disabled={!singleStrandAvailable}
          title="Flip edges until the knot is one continuous strand"
          onClick={() => makeSingleStrand(ctx)}
        >
          Make Single Strand
        </button>
        {seamDoorsAvailable && (
          <div className="studio-grid-2">
            <button
              type="button"
              className="studio-btn studio-btn-subtle"
              title="Open welded seams until the joined pieces share one strand"
              onClick={() => openSeamDoors(ctx)}
            >
              Open doors
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-subtle"
              title="Turn every welded seam back into a wall"
              onClick={() => closeSeamDoors(ctx)}
            >
              Close doors
            </button>
          </div>
        )}

        <label className="studio-switch-row">
          <span>Tait Graph</span>
          <input
            type="checkbox"
            checked={showTaitGraph}
            onChange={(e) => ctx.ui.getState().setShowTaitGraph(e.target.checked)}
          />
        </label>

        <label className="studio-switch-row">
          <span>
            {redundantCount > 0
              ? `Highlight Redundant Crossings (${redundantCount})`
              : "Highlight Redundant Crossings"}
          </span>
          <input
            type="checkbox"
            checked={showRedundantCrossings}
            onChange={(e) => ctx.ui.getState().setShowRedundantCrossings(e.target.checked)}
          />
        </label>
      </>
    </InspectorSection>
  );
}

export function MeshSection({ ctx }: SectionProps) {
  const [boundaryMode, setBoundaryMode] = useState<SubdivisionBoundaryMode>("pinCorners");
  return (
    <InspectorSection ctx={ctx} id="mesh" title="Mesh">
      <>
        <Segmented label="Boundary" options={BOUNDARY_OPTIONS} value={boundaryMode} onChange={setBoundaryMode} />
        <button
          type="button"
          className="studio-btn studio-btn-block"
          onClick={() => subdivideMesh(ctx, boundaryMode)}
        >
          Subdivide (Catmull-Clark)
        </button>
      </>
    </InspectorSection>
  );
}

const SYMMETRY_OPTIONS: readonly { readonly id: SymmetryMode; readonly label: string }[] = [
  { id: "off", label: "Off" },
  { id: "d1", label: "D1" },
  { id: "d2", label: "D2" },
  { id: "cn", label: "Cn" },
  { id: "dn", label: "Dn" },
];

export function SymmetrySection({ ctx }: SectionProps) {
  const symmetry = useStore(ctx.ui, (s) => s.symmetry);
  const setSymmetry = ctx.ui.getState().setSymmetry;
  return (
    <InspectorSection ctx={ctx} id="symmetry" title="Symmetry">
      <>
        <Segmented label="Mode" options={SYMMETRY_OPTIONS} value={symmetry.mode} onChange={(mode) => setSymmetry({ mode })} />
        {symmetry.mode !== "off" && (
          <>
            <div className="studio-grid-2">
              {(symmetry.mode === "cn" || symmetry.mode === "dn") && (
                <NumberField
                  label="Order"
                  min={MIN_SYMMETRY_ORDER}
                  max={MAX_SYMMETRY_ORDER}
                  value={symmetry.order}
                  onChange={(order) => setSymmetry({ order })}
                />
              )}
              <NumberField
                label="X"
                step={5}
                value={symmetry.origin.x}
                onChange={(x) => setSymmetry({ origin: { ...symmetry.origin, x } })}
              />
              <NumberField
                label="Y"
                step={5}
                value={symmetry.origin.y}
                onChange={(y) => setSymmetry({ origin: { ...symmetry.origin, y } })}
              />
              <NumberField
                label="Angle"
                step={15}
                value={symmetry.angleDeg}
                onChange={(angleDeg) => setSymmetry({ angleDeg })}
              />
            </div>
            <div className="studio-grid-2">
              <button type="button" className="studio-btn" onClick={() => centerSymmetryOnMesh(ctx)}>
                Center on Mesh
              </button>
              <button type="button" className="studio-btn studio-btn-subtle" onClick={() => ctx.ui.getState().resetSymmetry()}>
                Reset
              </button>
            </div>
          </>
        )}
      </>
    </InspectorSection>
  );
}

export const COONS_PRESET_OPTIONS: readonly { readonly id: CoonsPatchPreset; readonly label: string }[] = [
  { id: "rectangle", label: "Rectangle" },
  { id: "arch", label: "Arch" },
  { id: "wave", label: "Wave" },
  { id: "lens", label: "Lens" },
  { id: "banner", label: "Banner" },
];

export interface CoonsStagingControlsProps {
  readonly ctx: EditorContext;
  readonly onApplied: () => void;
}

/** Controls bound to the live Coons draft (shown while staging). */
export function CoonsStagingControls({ ctx, onApplied }: CoonsStagingControlsProps) {
  const draft = useStore(ctx.transient, (s) => s.coonsDraft);
  if (draft === null) {
    return null;
  }
  return (
    <>
      <div className="studio-grid-2">
        <NumberField label="Rows" min={1} max={24} value={draft.rows} onChange={(rows) => setCoonsGrid(ctx, rows, draft.cols)} />
        <NumberField label="Cols" min={1} max={24} value={draft.cols} onChange={(cols) => setCoonsGrid(ctx, draft.rows, cols)} />
      </div>
      <div
        className="studio-segmented"
        style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}
        role="group"
        aria-label="Coons Patch preset"
      >
        {COONS_PRESET_OPTIONS.map((preset) => {
          const active = draft.preset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`studio-seg-btn${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => setCoonsPreset(ctx, preset.id)}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      <div className="studio-grid-2">
        <button
          type="button"
          className="studio-btn studio-btn-primary"
          onClick={() => {
            if (applyCoonsStaging(ctx).ok) {
              onApplied();
            }
          }}
        >
          Apply
        </button>
        <button type="button" className="studio-btn studio-btn-subtle" onClick={() => cancelCoonsStaging(ctx)}>
          Cancel
        </button>
      </div>
    </>
  );
}

/** Controls bound to the staged stamp (shown while staging). */
export function StampSection({ ctx }: SectionProps) {
  const placement = useStore(ctx.transient, (s) => s.stampDraft?.placement);
  if (placement === undefined) {
    return null;
  }
  return (
    <InspectorSection ctx={ctx} id="stamp" title="Stamp">
      <>
        <div className="studio-grid-2">
          <CommittedNumberField
            label="Rotation"
            step={15}
            value={Number(placement.rotationDeg.toFixed(2))}
            onCommit={(deg) => setStampRotation(ctx, deg)}
          />
          <CommittedNumberField
            label="Scale"
            step={0.1}
            value={Number(placement.scale.toFixed(3))}
            onCommit={(scale) => setStampScale(ctx, scale)}
          />
        </div>
        <div className="studio-grid-2">
          <button type="button" className="studio-btn" onClick={() => rotateStampQuarter(ctx)}>
            Rotate 90°
          </button>
          <button type="button" className="studio-btn" onClick={() => flipStamp(ctx)}>
            Flip
          </button>
          <button type="button" className="studio-btn studio-btn-primary" onClick={() => applyStampStaging(ctx)}>
            Apply
          </button>
          <button type="button" className="studio-btn studio-btn-subtle" onClick={() => cancelStampStaging(ctx)}>
            Cancel
          </button>
        </div>
      </>
    </InspectorSection>
  );
}

const EXTRUSION_PROFILE_OPTIONS: readonly { readonly id: ExtrusionProfile; readonly label: string }[] = [
  { id: "flat", label: "Flat" },
  { id: "beveled", label: "Bevel" },
  { id: "dome", label: "Dome" },
  { id: "tube", label: "Tube" },
];

const BASEPLATE_OPTIONS: readonly { readonly id: BaseplateMode; readonly label: string }[] = [
  { id: "none", label: "None" },
  { id: "silhouette", label: "Silh." },
  { id: "rectangle", label: "Rect" },
  { id: "circle", label: "Circle" },
];

const QUALITY_OPTIONS: readonly { readonly id: MeshQuality; readonly label: string }[] = [
  { id: "draft", label: "Draft" },
  { id: "standard", label: "Standard" },
  { id: "fine", label: "Fine" },
];

export function Extrusion3dSection({ ctx }: SectionProps) {
  const ext = useStore(ctx.ui, (s) => s.extrusion3d);
  const allLayers3d = useStore(ctx.ui, (s) => s.allLayers3d);
  const knotLayerCount = useStore(ctx.doc, (s) => getKnotLayers(s.document).length);
  const setExtrusion3d = ctx.ui.getState().setExtrusion3d;

  const isDefault =
    ext.profile === DEFAULT_EXTRUSION_3D_PREFERENCES.profile &&
    ext.thickness === DEFAULT_EXTRUSION_3D_PREFERENCES.thickness &&
    ext.weaveHeight === DEFAULT_EXTRUSION_3D_PREFERENCES.weaveHeight &&
    ext.baseplate === DEFAULT_EXTRUSION_3D_PREFERENCES.baseplate &&
    ext.baseplateThickness === DEFAULT_EXTRUSION_3D_PREFERENCES.baseplateThickness &&
    ext.baseplateMargin === DEFAULT_EXTRUSION_3D_PREFERENCES.baseplateMargin &&
    ext.quality === DEFAULT_EXTRUSION_3D_PREFERENCES.quality &&
    ext.wireframe === DEFAULT_EXTRUSION_3D_PREFERENCES.wireframe;

  return (
    <InspectorSection ctx={ctx} id="extrusion3d" title="3D Extrusion">
      <>
        <Segmented
          label="Profile"
          options={EXTRUSION_PROFILE_OPTIONS}
          columns={4}
          value={ext.profile}
          onChange={(profile) => setExtrusion3d({ profile })}
        />

        <SliderRow
          label="Thickness"
          min={1}
          max={30}
          step={0.5}
          decimals={1}
          value={ext.thickness}
          onChange={(thickness) => setExtrusion3d({ thickness })}
        />

        <SliderRow
          label="Weave Height"
          min={0}
          max={25}
          step={0.5}
          decimals={1}
          value={ext.weaveHeight}
          onChange={(weaveHeight) => setExtrusion3d({ weaveHeight })}
        />

        <Segmented
          label="Baseplate"
          options={BASEPLATE_OPTIONS}
          columns={4}
          value={ext.baseplate}
          onChange={(baseplate) => setExtrusion3d({ baseplate })}
        />

        {ext.baseplate !== "none" && (
          <>
            <SliderRow
              label="Baseplate Thickness"
              min={0.5}
              max={20}
              step={0.5}
              decimals={1}
              value={ext.baseplateThickness}
              onChange={(baseplateThickness) => setExtrusion3d({ baseplateThickness })}
            />
            <SliderRow
              label="Baseplate Margin"
              min={0}
              max={40}
              step={1}
              decimals={0}
              value={ext.baseplateMargin}
              onChange={(baseplateMargin) => setExtrusion3d({ baseplateMargin })}
            />
          </>
        )}

        <Segmented
          label="Quality"
          options={QUALITY_OPTIONS}
          columns={3}
          value={ext.quality}
          onChange={(quality) => setExtrusion3d({ quality })}
        />

        <label className="studio-switch-row">
          <span>Wireframe</span>
          <input
            type="checkbox"
            checked={ext.wireframe}
            onChange={(e) => setExtrusion3d({ wireframe: e.target.checked })}
          />
        </label>

        {knotLayerCount > 1 && (
          <label className="studio-switch-row" title="Off: only the layer being edited is shown and exported in 3D">
            <span>All layers</span>
            <input
              type="checkbox"
              checked={allLayers3d}
              onChange={(e) => ctx.ui.getState().setAllLayers3d(e.target.checked)}
            />
          </label>
        )}

        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-block"
          disabled={isDefault}
          onClick={() => ctx.ui.getState().resetExtrusion3d()}
        >
          Reset 3D defaults
        </button>
      </>
    </InspectorSection>
  );
}
