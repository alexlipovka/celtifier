import type { ReactNode } from "react";
import type { CornerJoin, CornerStyle, EndCapStyle, RibbonStyle, VertexCornerSetting } from "../core/index.ts";

function Glyph({ children }: { readonly children: ReactNode }) {
  return (
    <svg className="studio-glyph" viewBox="0 0 24 20" fill="none" stroke="currentColor" aria-hidden="true">
      {children}
    </svg>
  );
}

const ROUND = "M3 14C7 8 9 4 14 4C18 4 20 6 20 9.5C20 13 16 15 12 18";

/** A strand coming up from the left and turning back at the top right corner. */
function turn(d: string, rest?: ReactNode): ReactNode {
  return (
    <Glyph>
      <path d={d} strokeWidth="2.4" strokeLinejoin="miter" strokeMiterlimit="8" />
      {rest}
    </Glyph>
  );
}

const SHARED_TURNS = {
  round: turn(ROUND),
  sharp: turn("M3 14C6 9 8 4 12 4H20V10C20 13 16 15 12 18"),
  pike: turn("M3 14C6 9 8 5 12 5C15 5 18 4 21 2C20 5 19 8 19 10.5C19 13 16 15 12 18"),
  pinched: turn("M3 14C6 8 8 6 12 7C15 7.5 18 5 21 2C18 5 15.5 8 16.5 11C17 13.5 15 15 12 18"),
};

export const BEND_GLYPHS: Readonly<Record<CornerStyle, ReactNode>> = {
  ...SHARED_TURNS,
  arc: turn("M3 15C8 12 4 2.5 13 2.5C19 2.5 21.5 6 21.5 10.5C21.5 18 13 13 11 18.5"),
};

export const CORNER_GLYPHS: Readonly<Record<VertexCornerSetting, ReactNode>> = {
  ...SHARED_TURNS,
  inherit: (
    <Glyph>
      <path d={ROUND} strokeWidth="2.4" strokeDasharray="2.6 2.2" />
    </Glyph>
  ),
  bevel: turn("M3 14C6 9 8 4 13 4L20 11C20 13 16 15 12 18"),
  catsEar: turn(ROUND, <path d="M13 2.8H21.2V10C21 6 18 3.5 13 2.8Z" fill="currentColor" stroke="none" />),
};

/** The outer edge of a ribbon's corner over its centerline. */
function join(outer: string, inner = "M8 18V11H22", center = "M5 18V7.5H22"): ReactNode {
  return (
    <Glyph>
      <path d={outer + inner} strokeWidth="1.6" />
      <path d={center} strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
    </Glyph>
  );
}

export const JOIN_GLYPHS: Readonly<Record<CornerJoin, ReactNode>> = {
  round: join("M2 18V9A6 6 0 0 1 8 3H22"),
  miter: join("M2 18V3H22"),
  "miter-clip": join("M2 18V6L5 3H22"),
  bevel: join("M2 18V10L9 3H22"),
  arcs: join("M4.5 18C2.5 13 2 8 3 2.5C9 1.5 15 2 22 4.5", "M10 18C8.5 15 8 13 8.3 9.8C12 9 17 9.5 22 11.5", "M7 18C5 13.5 5 10 5.6 6.2C10 5.2 16 5.6 22 8"),
};

function cap(outline: string): ReactNode {
  return (
    <Glyph>
      <path d={outline} strokeWidth="1.6" />
      <path d="M2 10H14" strokeWidth="1" strokeDasharray="2 2" opacity="0.6" />
      <circle cx="14" cy="10" r="1.6" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

export const CAP_GLYPHS: Readonly<Record<EndCapStyle, ReactNode>> = {
  flat: cap("M2 4H14V16H2"),
  round: cap("M2 4H14A6 6 0 0 1 14 16H2"),
  square: cap("M2 4H20V16H2"),
};

export const RIBBON_GLYPHS: Readonly<Record<RibbonStyle, ReactNode>> = {
  solid: (
    <Glyph>
      <path d="M2 10H22" strokeWidth="9" />
    </Glyph>
  ),
  outlined: (
    <Glyph>
      <path d="M2 5.5H22M2 14.5H22" strokeWidth="1.2" />
    </Glyph>
  ),
  double: (
    <Glyph>
      <path d="M2 7H22M2 13H22" strokeWidth="3" />
    </Glyph>
  ),
  interlaced: (
    <Glyph>
      <path d="M2 5C9 5 15 15 22 15M2 15C5.5 15 8 13 10 11.2M14 8.8C16 7 18.5 5 22 5" strokeWidth="2.4" />
    </Glyph>
  ),
};
