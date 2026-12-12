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

export const CORNER_STYLE_OPTIONS: readonly LabelledOption<CornerStyle>[] = labelled(CORNER_STYLES);

export const VERTEX_CORNER_STYLE_OPTIONS: readonly LabelledOption<VertexCornerSetting>[] = [
  { id: "inherit", label: "Inherit" },
  ...labelled(VERTEX_CORNER_STYLES),
];

export const CORNER_BRUSH_STYLES: readonly LabelledOption<CornerBrushStyle>[] = [
  { id: "default", label: "Default" },
  ...labelled(CORNER_STYLES),
];

export const VERTEX_CORNER_BRUSH_STYLES: readonly LabelledOption<VertexCornerBrushStyle>[] = [
  { id: "default", label: "Default" },
  ...labelled(VERTEX_CORNER_STYLES),
];

export const CORNER_JOIN_OPTIONS: readonly LabelledOption<CornerJoin>[] = [
  { id: "round", label: "Round" },
  { id: "miter", label: "Miter" },
];

export const END_CAP_OPTIONS: readonly LabelledOption<EndCapStyle>[] = [
  { id: "flat", label: "Flat" },
  { id: "round", label: "Round" },
];
