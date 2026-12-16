import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { useStore } from "zustand";
import { canRemoveLayer, getActiveLayer, withLayerProps } from "../core/index.ts";
import type { Layer, LayerProps } from "../core/index.ts";
import {
  addImageLayer,
  addKnotLayer,
  copyLayer,
  deleteLayer,
  encodeImageFile,
  raiseLayer,
  selectLayer,
  isLayerMeshShown,
} from "../editor/index.ts";
import type { EditorContext } from "../editor/index.ts";
import { ChevronDownIcon, ChevronUpIcon, EyeIcon, EyeOffIcon, MeshIcon } from "./Icons.tsx";
import { InspectorSection, SliderRow, useSliderTransaction } from "./inspectorControls.tsx";

/** Add the picture in `file` as an image layer; a file that is not a readable image only leaves a warning. */
export async function addImageFile(ctx: EditorContext, file: File): Promise<void> {
  try {
    await addImageLayer(ctx, await encodeImageFile(file));
    ctx.ui.getState().clearWarning();
  } catch (err) {
    ctx.ui.getState().setWarningMessage(err instanceof Error ? err.message : "Could not read that image");
  }
}

/** Add image files dropped on the page or pasted into it as image layers. */
export function useImageDropAndPaste(ctx: EditorContext): void {
  useEffect(() => {
    const imagesOf = (data: DataTransfer | null): File[] =>
      Array.from(data?.files ?? []).filter((file) => file.type.startsWith("image/"));
    const addAll = async (files: readonly File[]): Promise<void> => {
      for (const file of files) {
        await addImageFile(ctx, file);
      }
    };
    const onDragOver = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent): void => {
      const files = imagesOf(e.dataTransfer);
      if (files.length > 0) {
        e.preventDefault();
        void addAll(files);
      }
    };
    const onPaste = (e: ClipboardEvent): void => {
      const files = imagesOf(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        void addAll(files);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, [ctx]);
}

interface LayerRowProps {
  readonly ctx: EditorContext;
  readonly layer: Layer;
  readonly active: boolean;
}

function LayerRow({ ctx, layer, active }: LayerRowProps) {
  const { id, name, visible } = layer;
  const meshShown = useStore(ctx.ui, (s) => isLayerMeshShown(s, id));
  /** The name being typed, or null when not renaming. */
  const [draft, setDraft] = useState<string | null>(null);

  const setProps = (props: LayerProps): void => {
    const doc = ctx.doc.getState();
    doc.setDocument(withLayerProps(doc.document, id, props));
  };

  const handleRename = (e: FormEvent): void => {
    e.preventDefault();
    if (draft !== null && draft.trim() !== "") {
      setProps({ name: draft.trim() });
    }
    setDraft(null);
  };

  return (
    <li className={`studio-layer${active ? " is-active" : ""}${visible ? "" : " is-hidden"}`}>
      <button
        type="button"
        className="studio-btn studio-icon-btn studio-btn-subtle"
        aria-label={visible ? `Hide ${name}` : `Show ${name}`}
        aria-pressed={visible}
        title={visible ? "Hide layer" : "Show layer"}
        onClick={() => setProps({ visible: !visible })}
      >
        {visible ? <EyeIcon /> : <EyeOffIcon />}
      </button>
      {layer.kind === "knot" ? (
        <button
          type="button"
          className="studio-btn studio-icon-btn studio-btn-subtle studio-layer-mesh"
          aria-label={`Mesh of ${name}`}
          aria-pressed={meshShown}
          title={`${meshShown ? "Hide mesh" : "Show mesh"}${active ? " [M]" : ""}`}
          onClick={() => ctx.ui.getState().toggleLayerMesh(id)}
        >
          <MeshIcon />
        </button>
      ) : (
        <span className="studio-icon-btn" aria-hidden="true" />
      )}
      {draft === null ? (
        <button
          type="button"
          className="studio-layer-name"
          aria-current={active}
          title={active ? "Double-click to rename" : "Edit this layer"}
          onClick={() => selectLayer(ctx, id)}
          onDoubleClick={() => setDraft(name)}
        >
          <span>{name}</span>
          <span className="studio-layer-kind">{layer.kind === "image" ? "Image" : "Knot"}</span>
        </button>
      ) : (
        <form className="studio-layer-rename" onSubmit={handleRename}>
          <input
            type="text"
            className="studio-input"
            aria-label={`New name for ${name}`}
            autoFocus
            value={draft}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={handleRename}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(null);
              }
            }}
          />
        </form>
      )}
    </li>
  );
}

interface LayersSectionProps {
  readonly ctx: EditorContext;
}

export function LayersSection({ ctx }: LayersSectionProps) {
  const document = useStore(ctx.doc, (s) => s.document);
  const tx = useSliderTransaction(ctx);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const active = getActiveLayer(document);
  const index = document.layers.indexOf(active);

  const setOpacity = (opacity: number): void => {
    const next = (doc: { readonly document: typeof document }) => withLayerProps(doc.document, active.id, { opacity });
    tx.change(
      (doc) => doc.updateDocumentLive(next(doc)),
      (doc) => doc.setDocument(next(doc)),
    );
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      await addImageFile(ctx, file);
    }
  };

  return (
    <InspectorSection ctx={ctx} id="layers" title="Layers" summary={document.layers.length > 1 ? document.layers.length : undefined}>
      <ul className="studio-layer-list" aria-label="Layers, top first">
        {document.layers.toReversed().map((layer) => (
          <LayerRow key={layer.id} ctx={ctx} layer={layer} active={layer.id === active.id} />
        ))}
      </ul>

      <SliderRow
        label="Opacity"
        value={Math.round(active.opacity * 100)}
        min={0}
        max={100}
        step={1}
        decimals={0}
        unit="%"
        title={`Opacity of ${active.name}`}
        tx={tx}
        onChange={(percent) => setOpacity(percent / 100)}
      />

      <div className="studio-layer-actions">
        <button
          type="button"
          className="studio-btn studio-icon-btn studio-btn-subtle"
          aria-label={`Move ${active.name} up`}
          title="Move up"
          disabled={index >= document.layers.length - 1}
          onClick={() => raiseLayer(ctx, active.id, 1)}
        >
          <ChevronUpIcon />
        </button>
        <button
          type="button"
          className="studio-btn studio-icon-btn studio-btn-subtle"
          aria-label={`Move ${active.name} down`}
          title="Move down"
          disabled={index <= 0}
          onClick={() => raiseLayer(ctx, active.id, -1)}
        >
          <ChevronDownIcon />
        </button>
        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-compact"
          aria-label={`Duplicate ${active.name}`}
          onClick={() => copyLayer(ctx, active.id)}
        >
          Duplicate
        </button>
        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-btn-compact"
          aria-label={`Delete ${active.name}`}
          title={canRemoveLayer(document, active.id) ? undefined : "A design needs at least one knot layer"}
          disabled={!canRemoveLayer(document, active.id)}
          onClick={() => deleteLayer(ctx, active.id)}
        >
          Delete
        </button>
      </div>

      <div className="studio-layer-actions">
        <button type="button" className="studio-btn studio-btn-subtle studio-layer-add" onClick={() => addKnotLayer(ctx)}>
          Add knot layer
        </button>
        <button
          type="button"
          className="studio-btn studio-btn-subtle studio-layer-add"
          title="Add a picture to trace over. You can also drop or paste one onto the page"
          onClick={() => fileInputRef.current?.click()}
        >
          Add image…
        </button>
      </div>
      {active.kind === "image" && (
        <p className="studio-note">Drag the image to move it, a corner to resize it, or the top grip to rotate it.</p>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="studio-sr-only"
        tabIndex={-1}
        aria-label="Image file for a new layer"
        onChange={handleFileChange}
      />
    </InspectorSection>
  );
}
