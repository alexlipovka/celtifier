import { CORNER_STYLES, VERTEX_CORNER_STYLES } from "../core/index.ts";
import type { CornerJoin, CornerStyle, EndCapStyle, VertexCornerSetting, VertexCornerStyle } from "../core/index.ts";
import type { CornerBrushStyle, VertexCornerBrushStyle } from "../editor/index.ts";

export interface LabelledOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

const CORNER_STYLE_LABELS: Readonly<Record<CornerStyle | VertexCornerStyle, string>> = {
  round: "Round",
  sharp: "Sharp",
  pike: "Pike",
  pinched: "Pinched",
  arc: "Arc",
  bevel: "Bevel",
  catsEar: "Cat's Ear",
};

function labelled<T extends CornerStyle | VertexCornerStyle>(ids: readonly T[]): LabelledOption<T>[] {
  return ids.map((id) => ({ id, label: CORNER_STYLE_LABELS[id] }));
}

// The UI calls the corner style of a wall edge a Bend and that of a vertex a Corner; the core and saved projects
// call them `cornerStyle` and `vertexCornerStyle`.
export const BEND_STYLE_OPTIONS: readonly LabelledOption<CornerStyle>[] = labelled(CORNER_STYLES);

export const CORNER_STYLE_OPTIONS: readonly LabelledOption<VertexCornerSetting>[] = [
  { id: "inherit", label: "As Bend" },
  ...labelled(VERTEX_CORNER_STYLES),
];

export const BEND_BRUSH_STYLES: readonly (LabelledOption<CornerBrushStyle> & { readonly title?: string })[] = [
  { id: "default", label: "Default", title: "Clear the override (use the Inspector bend style)" },
  ...labelled(CORNER_STYLES),
];

export const CORNER_BRUSH_STYLES: readonly (LabelledOption<VertexCornerBrushStyle> & { readonly title?: string })[] = [
  { id: "default", label: "Default", title: "Clear the override (use the Inspector corner style)" },
  ...labelled(VERTEX_CORNER_STYLES),
];

export const CORNER_JOIN_OPTIONS: readonly LabelledOption<CornerJoin>[] = [
  { id: "round", label: "Round" },
  { id: "miter", label: "Miter" },
  { id: "miter-clip", label: "Clip" },
  { id: "bevel", label: "Bevel" },
  { id: "arcs", label: "Arcs" },
];

export const END_CAP_OPTIONS: readonly LabelledOption<EndCapStyle>[] = [
  { id: "flat", label: "Flat" },
  { id: "round", label: "Round" },
  { id: "square", label: "Square" },
];
