import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { useStore } from "zustand";
import { boundaryOutline, projectDataToMesh } from "../core/index.ts";
import type { ProjectData } from "../core/index.ts";
import { findSelectedFaceIds } from "../editor/index.ts";
import type { Capsule, EditorContext } from "../editor/index.ts";
import { InspectorSection } from "./inspectorControls.tsx";
import { addCapsuleFromFile, deleteCapsule, renameCapsule, saveDesignAsCapsule, stampCapsule } from "./capsuleActions.ts";

const THUMBNAIL_VIEW = 40;
const THUMBNAIL_PADDING = 3;

/** SVG path of the project's boundary, centred in the thumbnail's square view. */
function outlinePath(project: ProjectData): string {
  const { edges, center } = boundaryOutline(projectDataToMesh(project));
  const reach = edges.reduce((max, { a }) => Math.max(max, Math.abs(a.x - center.x), Math.abs(a.y - center.y)), 0);
  const scale = reach === 0 ? 0 : (THUMBNAIL_VIEW / 2 - THUMBNAIL_PADDING) / reach;
  const at = (p: { readonly x: number; readonly y: number }): string =>
    [p.x - center.x, p.y - center.y].map((d) => (THUMBNAIL_VIEW / 2 + d * scale).toFixed(1)).join(" ");
  return edges.map(({ a, b }) => `M${at(a)}L${at(b)}`).join("");
}

function CapsuleThumbnail({ project }: { readonly project: ProjectData }) {
  const path = useMemo(() => outlinePath(project), [project]);
  return (
    <svg className="studio-capsule-thumb" viewBox={`0 0 ${THUMBNAIL_VIEW} ${THUMBNAIL_VIEW}`} aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function CapsuleRow({ ctx, capsule }: { readonly ctx: EditorContext; readonly capsule: Capsule }) {
  const { id, name } = capsule;
  /** The name being typed, or null when not renaming. */
  const [draft, setDraft] = useState<string | null>(null);

  const handleRename = (e: FormEvent): void => {
    e.preventDefault();
    if (draft !== null && renameCapsule(ctx, id, draft)) {
      setDraft(null);
    }
  };

  const handleDelete = (): void => {
    if (window.confirm(`Delete the capsule "${name}"? This cannot be undone.`)) {
      deleteCapsule(ctx, id);
    }
  };

  return (
    <li className="studio-capsule">
      <CapsuleThumbnail project={capsule.project} />
      {draft === null ? (
        <div className="studio-capsule-main">
          <span className="studio-capsule-name" title={name}>
            {name}
          </span>
          <div className="studio-capsule-actions">
            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-compact"
              aria-label={`Stamp ${name}`}
              title="Place a copy on the canvas"
              onClick={() => stampCapsule(ctx, capsule)}
            >
              Stamp
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-compact"
              aria-label={`Rename ${name}`}
              onClick={() => setDraft(name)}
            >
              Rename
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-compact"
              aria-label={`Delete ${name}`}
              onClick={handleDelete}
            >
              Delete
            </button>
          </div>
        </div>
      ) : (
        <form className="studio-capsule-main" onSubmit={handleRename}>
          <input
            type="text"
            className="studio-input studio-capsule-input"
            aria-label={`New name for ${name}`}
            autoFocus
            value={draft}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(null);
              }
            }}
          />
          <div className="studio-capsule-actions">
            <button
              type="submit"
              className="studio-btn studio-btn-primary studio-btn-compact"
              aria-label={`Save new name for ${name}`}
              disabled={draft.trim() === ""}
            >
              Save
            </button>
            <button
              type="button"
              className="studio-btn studio-btn-subtle studio-btn-compact"
              aria-label={`Cancel renaming ${name}`}
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

interface CapsulesSectionProps {
  readonly ctx: EditorContext;
}

export function CapsulesSection({ ctx }: CapsulesSectionProps) {
  const capsules = useStore(ctx.capsules, (s) => s.capsules);
  const hasDesign = useStore(ctx.doc, (s) => s.project.faces.length > 0);
  const selectedVertexIds = useStore(ctx.transient, (s) => s.selectedVertexIds);
  const savesSelection = useStore(ctx.doc, (s) => findSelectedFaceIds(s.project, selectedVertexIds).length > 0);
  const subject = savesSelection ? "selection" : "design";
  const [name, setName] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleSave = (e: FormEvent): void => {
    e.preventDefault();
    if (saveDesignAsCapsule(ctx, name)) {
      setName("");
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      await addCapsuleFromFile(ctx, file);
    }
  };

  return (
    <InspectorSection ctx={ctx} id="capsules" title="Capsules" summary={capsules.length > 0 ? capsules.length : undefined}>
          <form className="studio-capsule-form" onSubmit={handleSave}>
            <input
              type="text"
              className="studio-input studio-capsule-input"
              aria-label={`Name for the current ${subject}`}
              placeholder={`Name this ${subject}`}
              value={name}
              disabled={!hasDesign}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="submit"
              className="studio-btn studio-btn-primary"
              aria-label={`Save current ${subject} as a capsule`}
              title={savesSelection ? "Saves only the selected faces" : undefined}
              disabled={!hasDesign || name.trim() === ""}
            >
              Save
            </button>
          </form>
          {!hasDesign && <p className="studio-note">Draw or generate a design to save it.</p>}

          {capsules.length === 0 ? (
            <p className="studio-note">
              Save a design here to stamp copies of it into other designs. Capsules stay in this browser.
            </p>
          ) : (
            <ul className="studio-capsule-list" aria-label="Saved capsules">
              {capsules.map((capsule) => (
                <CapsuleRow key={capsule.id} ctx={ctx} capsule={capsule} />
              ))}
            </ul>
          )}

          <button
            type="button"
            className="studio-btn studio-btn-subtle studio-btn-block"
            title="Add a saved project JSON to the capsules"
            onClick={() => fileInputRef.current?.click()}
          >
            Add from file…
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="studio-sr-only"
            tabIndex={-1}
            aria-label="Capsule project file"
            onChange={handleFileChange}
          />
    </InspectorSection>
  );
}
