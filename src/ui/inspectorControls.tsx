import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import type { DocumentStoreState, EditorContext, InspectorSectionId } from "../editor/index.ts";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons.tsx";
import { createLiveEditCommitter } from "./liveEdit.ts";
import type { LiveEditCommitter } from "./liveEdit.ts";
import { parseNumberInput } from "./studioHelpers.ts";

interface InspectorSectionProps {
  readonly ctx: EditorContext;
  readonly id: InspectorSectionId;
  readonly title: string;
  /** Shown beside the title, also while collapsed. */
  readonly summary?: ReactNode;
  readonly children: ReactNode;
}

/** An Inspector group that collapses to its heading; the state is a saved preference. */
export function InspectorSection({ ctx, id, title, summary, children }: InspectorSectionProps) {
  const open = useStore(ctx.ui, (s) => s.inspectorSections[id]);
  return (
    <section className="studio-section" aria-label={title} data-section={id}>
      <button
        type="button"
        className="studio-section-toggle"
        aria-expanded={open}
        onClick={() => ctx.ui.getState().setInspectorSectionOpen(id, !open)}
      >
        <span>{title}</span>
        {summary !== undefined && <span className="studio-section-summary">{summary}</span>}
        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
      </button>
      {open && <div className="studio-section-content">{children}</div>}
    </section>
  );
}

interface NumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
}

export function NumberField({ label, value, min, max, step = 1, onChange }: NumberFieldProps) {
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
          const parsed = parseNumberInput(e.target.value);
          if (parsed !== null) {
            onChange(parsed);
          }
        }}
      />
    </label>
  );
}

interface CommittedNumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly onCommit: (value: number) => void;
}

/** A number field that reports finished values (Enter, blur, stepping), not every keystroke. */
export function CommittedNumberField({ label, value, step = 1, disabled, onCommit }: CommittedNumberFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);

  const commitRef = useRef<(raw: string) => void>(() => {});
  commitRef.current = (raw) => {
    setDraft(null);
    const parsed = parseNumberInput(raw);
    if (parsed !== null && parsed !== value) {
      onCommit(parsed);
    }
  };

  // React's onChange is the native `input` event, so the native `change` needs its own listener.
  useEffect(() => {
    const input = inputRef.current;
    const commit = (): void => commitRef.current(input?.value ?? "");
    input?.addEventListener("change", commit);
    return () => input?.removeEventListener("change", commit);
  }, []);

  return (
    <label className="studio-field-row">
      <span className="studio-field-label">{label}</span>
      <input
        ref={inputRef}
        type="number"
        className="studio-input studio-input-sm"
        value={draft ?? value}
        step={step}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setDraft(null)}
      />
    </label>
  );
}

interface SegmentedOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

interface SegmentedProps<T extends string> {
  readonly label: string;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly columns?: number;
  /** Tooltip explaining the setting. */
  readonly hint?: string;
  /** A picture above each label. */
  readonly glyphs?: Readonly<Record<T, ReactNode>>;
  /** Put the label beside the choices rather than above them. */
  readonly inline?: boolean;
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  columns,
  hint,
  glyphs,
  inline = false,
}: SegmentedProps<T>) {
  return (
    <div className={inline ? "studio-field-inline" : "studio-field-stack"} title={hint}>
      <span className="studio-field-label">{label}</span>
      <div
        className={`studio-segmented${glyphs ? " has-glyphs" : ""}`}
        style={{ gridTemplateColumns: `repeat(${columns ?? options.length}, minmax(0, 1fr))` }}
        role="group"
        aria-label={label}
      >
        {options.map((option) => {
          const active = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              className={`studio-seg-btn${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => onChange(option.id)}
            >
              {glyphs?.[option.id]}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface SliderTransaction {
  readonly start: () => void;
  readonly finish: () => void;
  /** Live-update inside a drag transaction, or record one undo step (keyboard input). */
  readonly change: (live: (doc: DocumentStoreState) => void, recorded: (doc: DocumentStoreState) => void) => void;
}

/** Wrap a range-slider drag (pointerdown..pointerup) in one document transaction. */
export function useSliderTransaction(ctx: EditorContext): SliderTransaction {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const start = (): void => {
    cleanupRef.current?.();
    ctx.doc.getState().beginTransaction();
    const finish = (): void => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      cleanupRef.current = null;
      ctx.doc.getState().commitTransaction();
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    cleanupRef.current = finish;
  };

  const finish = (): void => {
    if (cleanupRef.current) {
      cleanupRef.current();
    } else {
      ctx.doc.getState().commitTransaction();
    }
  };

  const change: SliderTransaction["change"] = (live, recorded) => {
    const doc = ctx.doc.getState();
    if (doc.inTransaction) {
      live(doc);
    } else {
      recorded(doc);
    }
  };

  return { start, finish, change };
}

interface SliderRowProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
  readonly unit?: string;
  /** Shown instead of the formatted value. */
  readonly display?: string;
  readonly title?: string;
  readonly tx?: Pick<SliderTransaction, "start" | "finish">;
  readonly onChange: (value: number) => void;
}

export function SliderRow({ label, value, min, max, step, decimals, unit, display, title, tx, onChange }: SliderRowProps) {
  return (
    <label className="studio-slider-row" title={title}>
      <div className="studio-slider-header">
        <span>{label}</span>
        <span className="studio-mono">
          {display ?? `${value.toFixed(decimals)}${unit ?? ""}`}
        </span>
      </div>
      <input
        type="range"
        className="studio-range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={tx?.start}
        onPointerUp={tx?.finish}
        onChange={(e) => {
          const parsed = parseNumberInput(e.target.value);
          if (parsed !== null) {
            onChange(parsed);
          }
        }}
      />
    </label>
  );
}

/** One committer per component: colour picker bursts become one undo step each. */
export function useLiveEditCommitter(ctx: EditorContext): LiveEditCommitter {
  const ref = useRef<LiveEditCommitter | null>(null);
  ref.current ??= createLiveEditCommitter(ctx);
  const committer = ref.current;
  useEffect(() => {
    // Commit before any other interaction (canvas tool, undo key) can touch the open transaction.
    const flush = (): void => committer.flush();
    window.addEventListener("pointerdown", flush, true);
    window.addEventListener("keydown", flush, true);
    return () => {
      window.removeEventListener("pointerdown", flush, true);
      window.removeEventListener("keydown", flush, true);
      committer.flush();
    };
  }, [committer]);
  return committer;
}

interface ColorFieldProps {
  readonly label: string;
  readonly value: string;
  readonly live: LiveEditCommitter;
  readonly onLive: (doc: DocumentStoreState, color: string) => void;
}

export function ColorField({ label, value, live, onLive }: ColorFieldProps) {
  return (
    <label className="studio-color-field">
      <span>{label}</span>
      <input
        type="color"
        className="studio-color-input"
        value={value}
        onChange={(e) => {
          const color = e.target.value;
          live.edit((doc) => onLive(doc, color));
        }}
        onBlur={live.flush}
      />
    </label>
  );
}
