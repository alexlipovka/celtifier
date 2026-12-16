import type { ReactNode } from "react";
import type { CornerStyle, RibbonStyle, VertexCornerSetting } from "../core/index.ts";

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
