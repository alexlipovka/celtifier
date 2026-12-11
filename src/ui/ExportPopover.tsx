import { useState } from "react";
import { useStore } from "zustand";
import { DEFAULT_STL_TARGET_WIDTH_MM } from "../core/index.ts";
import type {
  CornerJoin,
  FabricationSvgAppearance,
  FabricationSvgUnit,
} from "../core/index.ts";
import {
  exportProjectFabricationSvg,
  exportProjectGlb,
  exportProjectStl,
  exportProjectSvg,
} from "../editor/index.ts";
import type { EditorContext } from "../editor/index.ts";
import { NumberField, Segmented } from "./inspectorControls.tsx";
import { downloadBinaryFile, downloadTextFile } from "./studioHelpers.ts";

export type ExportTabId = "visual" | "fabrication" | "mesh3d";

export interface ExportTabDefinition {
  readonly id: ExportTabId;
  readonly label: string;
}

/** Unified Export popover tabs. */
export const EXPORT_TABS: readonly ExportTabDefinition[] = [
  { id: "visual", label: "Visual SVG" },
  { id: "fabrication", label: "Fabrication SVG" },
  { id: "mesh3d", label: "3D Mesh (STL / GLB)" },
];

const APPEARANCE_OPTIONS: readonly { readonly id: FabricationSvgAppearance; readonly label: string }[] = [
  { id: "hairline", label: "Cut Hairline" },
  { id: "filled", label: "Filled Contours" },
];

const CORNER_JOIN_OPTIONS: readonly { readonly id: CornerJoin; readonly label: string }[] = [
  { id: "round", label: "Round" },
  { id: "miter", label: "Miter" },
];

const UNIT_OPTIONS: readonly { readonly id: FabricationSvgUnit; readonly label: string }[] = [
  { id: "px", label: "px" },
  { id: "mm", label: "mm" },
  { id: "in", label: "in" },
];

export type TargetWidthParseResult =
  | { readonly valid: true; readonly value: number | undefined }
  | { readonly valid: false };

export function parseTargetWidthInput(raw: string): TargetWidthParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { valid: true, value: undefined };
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) {
    return { valid: false };
  }
  return { valid: true, value: n };
}

export function resolveTargetWidthOnUnitChange(
  currentText: string,
  prevUnit: FabricationSvgUnit,
  nextUnit: FabricationSvgUnit,
): string {
  const trimmed = currentText.trim();
  if (nextUnit === "mm" && (trimmed === "" || (prevUnit === "in" && trimmed === "4"))) {
    return "100";
  }
  if (nextUnit === "in" && (trimmed === "" || (prevUnit === "mm" && trimmed === "100"))) {
    return "4";
  }
  if (
    nextUnit === "px" &&
    ((prevUnit === "mm" && trimmed === "100") || (prevUnit === "in" && trimmed === "4"))
  ) {
    return "";
  }
  return currentText;
}

export function resolveFabricationFilename(appearance: FabricationSvgAppearance): string {
  return appearance === "hairline"
    ? "celtifier-fabrication-hairline.svg"
    : "celtifier-fabrication-filled.svg";
}

export interface ExportPopoverProps {
  readonly ctx: EditorContext;
  readonly onClose: () => void;
}

export function ExportPopover({ ctx, onClose }: ExportPopoverProps) {
  const [activeTab, setActiveTab] = useState<ExportTabId>("visual");

  // Visual SVG state
  const [visualPadding, setVisualPadding] = useState(16);
  const [visualTransparentBg, setVisualTransparentBg] = useState(false);

  // Fabrication SVG state
  const [appearance, setAppearance] = useState<FabricationSvgAppearance>("hairline");
  const [cornerJoin, setCornerJoin] = useState<CornerJoin>("round");
  const [mergeSilhouette, setMergeSilhouette] = useState(false);
  const [fabPadding, setFabPadding] = useState(0);
  const [fabTransparentBg, setFabTransparentBg] = useState(false);
  const [unit, setUnit] = useState<FabricationSvgUnit>("px");
  const [targetWidthText, setTargetWidthText] = useState("");

  // 3D Mesh state
  const [meshWidthText, setMeshWidthText] = useState(String(DEFAULT_STL_TARGET_WIDTH_MM));
  const [exportingGlb, setExportingGlb] = useState(false);
  const hasMeshGeometry = useStore(ctx.doc, (s) =>
    s.getDerived().geometry.strands.some((strand) => strand.segments.length > 0),
  );
  const extrusion3d = useStore(ctx.ui, (s) => s.extrusion3d);

  const parsedTargetWidth = parseTargetWidthInput(targetWidthText);
  const parsedMeshWidth = parseTargetWidthInput(meshWidthText);

  const handleDownloadVisualSvg = (): void => {
    const safePadding = Number.isFinite(visualPadding) && visualPadding >= 0 ? visualPadding : 16;
    const svg = exportProjectSvg(ctx, {
      padding: safePadding,
      transparentBackground: visualTransparentBg,
    });
    downloadTextFile("celtifier-knot.svg", svg, "image/svg+xml;charset=utf-8");
    onClose();
  };

  const handleDownloadFabricationSvg = (): void => {
    if (!parsedTargetWidth.valid) {
      return;
    }
    const safePadding = Number.isFinite(fabPadding) && fabPadding >= 0 ? fabPadding : 0;
    const svg = exportProjectFabricationSvg(ctx, {
      appearance,
      cornerJoin,
      mergeSilhouette,
      padding: safePadding,
      transparentBackground: appearance === "hairline" ? true : fabTransparentBg,
      unit,
      targetWidth: parsedTargetWidth.value,
    });
    downloadTextFile(resolveFabricationFilename(appearance), svg, "image/svg+xml;charset=utf-8");
    onClose();
  };

  const handleDownloadStl = (): void => {
    if (!hasMeshGeometry || !parsedMeshWidth.valid || exportingGlb) {
      return;
    }
    const stl = exportProjectStl(ctx, {
      targetWidthMm: parsedMeshWidth.value ?? DEFAULT_STL_TARGET_WIDTH_MM,
    });
    downloadBinaryFile("celtifier-knot.stl", stl, "model/stl");
    onClose();
  };

  const handleDownloadGlb = async (): Promise<void> => {
    if (!hasMeshGeometry || !parsedMeshWidth.valid || exportingGlb) {
      return;
    }
    setExportingGlb(true);
    try {
      const glb = await exportProjectGlb(ctx, {
        targetWidthMm: parsedMeshWidth.value ?? DEFAULT_STL_TARGET_WIDTH_MM,
      });
      downloadBinaryFile("celtifier-knot.glb", glb, "model/gltf-binary");
      onClose();
    } catch (err) {
      ctx.ui
        .getState()
        .setWarningMessage(err instanceof Error ? err.message : "Could not export GLB");
    } finally {
      setExportingGlb(false);
    }
  };

  return (
    <div
      className="studio-panel studio-popover studio-popover-export"
      role="dialog"
      aria-label="Export options"
    >
      <div className="studio-popover-title">Export</div>

      <div
        className="studio-segmented"
        role="tablist"
        aria-label="Export format"
        style={{ gridTemplateColumns: `repeat(${EXPORT_TABS.length}, minmax(0, 1fr))` }}
      >
        {EXPORT_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`studio-seg-btn${selected ? " is-active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "visual" && (
        <>
          <NumberField
            label="Padding (px)"
            min={0}
            max={256}
            step={2}
            value={visualPadding}
            onChange={(next) => {
              if (next >= 0) {
                setVisualPadding(next);
              }
            }}
          />

          <label className="studio-checkbox-row">
            <input
              type="checkbox"
              checked={visualTransparentBg}
              onChange={(e) => setVisualTransparentBg(e.target.checked)}
            />
            <span>Transparent background (white crossing halos)</span>
          </label>

          <div className="studio-popover-actions">
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              onClick={handleDownloadVisualSvg}
            >
              Download SVG
            </button>
          </div>
        </>
      )}

      {activeTab === "fabrication" && (
        <>
          <Segmented
            label="Mode"
            options={APPEARANCE_OPTIONS}
            columns={2}
            value={appearance}
            onChange={setAppearance}
          />

          <Segmented
            label="Corner Join"
            options={CORNER_JOIN_OPTIONS}
            columns={2}
            value={cornerJoin}
            onChange={setCornerJoin}
          />

          <label className="studio-checkbox-row">
            <input
              type="checkbox"
              checked={mergeSilhouette}
              onChange={(e) => setMergeSilhouette(e.target.checked)}
            />
            <span>Merge into single silhouette</span>
          </label>

          {appearance === "filled" && (
            <label className="studio-checkbox-row">
              <input
                type="checkbox"
                checked={fabTransparentBg}
                onChange={(e) => setFabTransparentBg(e.target.checked)}
              />
              <span>Transparent background</span>
            </label>
          )}

          <NumberField
            label="Padding"
            min={0}
            max={256}
            step={2}
            value={fabPadding}
            onChange={(next) => {
              if (next >= 0) {
                setFabPadding(next);
              }
            }}
          />

          <Segmented
            label="Units"
            options={UNIT_OPTIONS}
            columns={3}
            value={unit}
            onChange={(nextUnit) => {
              setTargetWidthText((curr) => resolveTargetWidthOnUnitChange(curr, unit, nextUnit));
              setUnit(nextUnit);
            }}
          />

          <label className="studio-field-row">
            <span className="studio-field-label">Target Width ({unit})</span>
            <input
              type="number"
              className="studio-input studio-input-sm"
              min={0.1}
              step="any"
              placeholder="Auto"
              aria-invalid={!parsedTargetWidth.valid}
              value={targetWidthText}
              onChange={(e) => setTargetWidthText(e.target.value)}
            />
          </label>

          <div className="studio-popover-actions">
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              disabled={!parsedTargetWidth.valid}
              onClick={handleDownloadFabricationSvg}
            >
              Download SVG
            </button>
          </div>
        </>
      )}

      {activeTab === "mesh3d" && (
        <>
          <label className="studio-field-row">
            <span className="studio-field-label">Target Width (mm)</span>
            <input
              type="number"
              className="studio-input studio-input-sm"
              min={1}
              step="any"
              placeholder={String(DEFAULT_STL_TARGET_WIDTH_MM)}
              aria-invalid={!parsedMeshWidth.valid}
              value={meshWidthText}
              onChange={(e) => setMeshWidthText(e.target.value)}
            />
          </label>

          <div className="studio-field-label">
            {hasMeshGeometry
              ? `Profile: ${extrusion3d.profile} · Baseplate: ${extrusion3d.baseplate}`
              : "Add at least one face to export a 3D mesh."}
          </div>

          <div className="studio-popover-actions studio-popover-actions-2">
            <button
              type="button"
              className="studio-btn studio-btn-primary"
              disabled={!hasMeshGeometry || !parsedMeshWidth.valid || exportingGlb}
              onClick={handleDownloadStl}
            >
              Download STL
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-subtle"
              disabled={!hasMeshGeometry || !parsedMeshWidth.valid || exportingGlb}
              onClick={handleDownloadGlb}
            >
              {exportingGlb ? "Exporting…" : "Download GLB"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
