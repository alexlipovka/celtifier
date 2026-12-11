import { useState } from "react";
import { useStore } from "zustand";
import { DEFAULT_STL_TARGET_WIDTH_MM } from "../core/index.ts";
import type { FabricationSvgAppearance, FabricationSvgUnit } from "../core/index.ts";
import {
  exportProjectFabricationSvg,
  exportProjectGlb,
  exportProjectStl,
  exportProjectSvg,
} from "../editor/index.ts";
import type { EditorContext, ExportOptionsState, ExportTabId } from "../editor/index.ts";
import { CORNER_JOIN_OPTIONS } from "./cornerStyleOptions.ts";
import { NumberField, Segmented } from "./inspectorControls.tsx";
import { downloadBinaryFile, downloadTextFile } from "./studioHelpers.ts";

export type { ExportTabId };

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

const FOLLOW_PROJECT = "project";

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
  const exportOptions = useStore(ctx.ui, (s) => s.exportOptions);
  const {
    activeTab,
    padding,
    transparentBackground,
    appearance,
    mergeSilhouette,
    unit,
    targetWidthText,
    meshWidthText,
  } = exportOptions;
  const projectCornerJoin = useStore(ctx.doc, (s) => s.project.ribbonStroke.cornerJoin);
  const cornerJoin = exportOptions.cornerJoin ?? projectCornerJoin;
  const projectJoinLabel = CORNER_JOIN_OPTIONS.find((o) => o.id === projectCornerJoin)!.label;
  const cornerJoinOptions = [
    { id: FOLLOW_PROJECT, label: `Project (${projectJoinLabel})` },
    ...CORNER_JOIN_OPTIONS,
  ] as const;

  const [exportingGlb, setExportingGlb] = useState(false);
  const hasMeshGeometry = useStore(ctx.doc, (s) =>
    s.getDerived().geometry.strands.some((strand) => strand.segments.length > 0),
  );
  const extrusion3d = useStore(ctx.ui, (s) => s.extrusion3d);

  const setExportOptions = (patch: Partial<ExportOptionsState>): void => {
    ctx.ui.getState().setExportOptions(patch);
  };

  const parsedTargetWidth = parseTargetWidthInput(targetWidthText);
  const parsedMeshWidth = parseTargetWidthInput(meshWidthText);

  const handleDownloadVisualSvg = (): void => {
    const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : 16;
    const svg = exportProjectSvg(ctx, {
      padding: safePadding,
      transparentBackground,
    });
    downloadTextFile("celtifier-knot.svg", svg, "image/svg+xml;charset=utf-8");
    onClose();
  };

  const handleDownloadFabricationSvg = (): void => {
    if (!parsedTargetWidth.valid) {
      return;
    }
    const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : 0;
    const svg = exportProjectFabricationSvg(ctx, {
      appearance,
      cornerJoin,
      mergeSilhouette,
      padding: safePadding,
      transparentBackground: appearance === "hairline" ? true : transparentBackground,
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
              onClick={() => setExportOptions({ activeTab: tab.id })}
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
            value={padding}
            onChange={(next) => {
              if (next >= 0) {
                setExportOptions({ padding: next });
              }
            }}
          />

          <label className="studio-checkbox-row">
            <input
              type="checkbox"
              checked={transparentBackground}
              onChange={(e) => setExportOptions({ transparentBackground: e.target.checked })}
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
            onChange={(next) => setExportOptions({ appearance: next })}
          />

          <Segmented
            label="Corner Join"
            options={cornerJoinOptions}
            columns={3}
            value={exportOptions.cornerJoin ?? FOLLOW_PROJECT}
            onChange={(next) => setExportOptions({ cornerJoin: next === FOLLOW_PROJECT ? null : next })}
          />

          <label className="studio-checkbox-row">
            <input
              type="checkbox"
              checked={mergeSilhouette}
              onChange={(e) => setExportOptions({ mergeSilhouette: e.target.checked })}
            />
            <span>Merge into single silhouette</span>
          </label>

          {appearance === "filled" && (
            <label className="studio-checkbox-row">
              <input
                type="checkbox"
                checked={transparentBackground}
                onChange={(e) => setExportOptions({ transparentBackground: e.target.checked })}
              />
              <span>Transparent background</span>
            </label>
          )}

          <NumberField
            label="Padding"
            min={0}
            max={256}
            step={2}
            value={padding}
            onChange={(next) => {
              if (next >= 0) {
                setExportOptions({ padding: next });
              }
            }}
          />

          <Segmented
            label="Units"
            options={UNIT_OPTIONS}
            columns={3}
            value={unit}
            onChange={(nextUnit) => {
              setExportOptions({
                unit: nextUnit,
                targetWidthText: resolveTargetWidthOnUnitChange(targetWidthText, unit, nextUnit),
              });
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
              onChange={(e) => setExportOptions({ targetWidthText: e.target.value })}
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
              onChange={(e) => setExportOptions({ meshWidthText: e.target.value })}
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
