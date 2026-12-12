import type { KnotClassification, LaurentPoly } from "../core/index.ts";

export const MINUS_SIGN = "\u2212";

const SUPERSCRIPTS: Readonly<Record<string, string>> = {
  "0": "\u2070",
  "1": "\u00b9",
  "2": "\u00b2",
  "3": "\u00b3",
  "4": "\u2074",
  "5": "\u2075",
  "6": "\u2076",
  "7": "\u2077",
  "8": "\u2078",
  "9": "\u2079",
};

const SUBSCRIPTS: Readonly<Record<string, string>> = {
  "0": "\u2080",
  "1": "\u2081",
  "2": "\u2082",
  "3": "\u2083",
  "4": "\u2084",
  "5": "\u2085",
  "6": "\u2086",
  "7": "\u2087",
  "8": "\u2088",
  "9": "\u2089",
};

const ROLFSEN_RE = /^(\d+)(?:\^(\d+))?_(\d+)$/;

function mapDigits(digits: string, table: Readonly<Record<string, string>>): string {
  return [...digits].map((ch) => table[ch] ?? ch).join("");
}

/** Format an integer using a typographic minus sign (`−`) for negative values. */
export function formatSignedInteger(n: number): string {
  if (n < 0) {
    return `${MINUS_SIGN}${Math.abs(n)}`;
  }
  return String(n);
}

/** Convert ASCII Rolfsen notation (e.g. `3_1`, `4^2_1`) to Unicode super/subscripts (`3₁`, `4²₁`). */
export function formatRolfsenUnicode(rolfsen: string): string {
  const match = ROLFSEN_RE.exec(rolfsen);
  if (!match) {
    return rolfsen;
  }
  const [, crossings, components, index] = match;
  const sup = components !== undefined ? mapDigits(components, SUPERSCRIPTS) : "";
  const sub = mapDigits(index!, SUBSCRIPTS);
  return `${crossings}${sup}${sub}`;
}

export interface RolfsenNotationProps {
  readonly rolfsen: string;
}

/** Typeset Rolfsen knot/link notation with HTML superscripts and subscripts. */
export function RolfsenNotation({ rolfsen }: RolfsenNotationProps) {
  const match = ROLFSEN_RE.exec(rolfsen);
  if (!match) {
    return <span className="studio-math studio-rolfsen">{rolfsen}</span>;
  }
  const [, crossings, components, index] = match;
  return (
    <span className="studio-math studio-rolfsen">
      {crossings}
      {components !== undefined ? (
        <span className="studio-rolfsen-scripts">
          <sup>{components}</sup>
          <sub>{index}</sub>
        </span>
      ) : (
        <sub>{index}</sub>
      )}
    </span>
  );
}

export interface ClassificationLabelProps {
  readonly classification: KnotClassification;
  readonly showMirror?: boolean;
}

/** Typeset knot/link name paired with its Rolfsen notation (and optional mirror marker). */
export function ClassificationLabel({ classification, showMirror = false }: ClassificationLabelProps) {
  const mirrorSuffix =
    showMirror && classification.isMirror && !classification.amphichiral ? " (mirror)" : null;

  if (classification.name === classification.rolfsen) {
    return (
      <>
        <RolfsenNotation rolfsen={classification.rolfsen} />
        {mirrorSuffix}
      </>
    );
  }

  return (
    <>
      {classification.name} (<RolfsenNotation rolfsen={classification.rolfsen} />)
      {mirrorSuffix}
    </>
  );
}

export interface JonesPolynomialProps {
  readonly poly: LaurentPoly;
}

/** Typeset a Jones polynomial (`halfExp -> coeff`, representing `t^(halfExp/2)`) with italic `<var>t</var>`, real `−`, and superscript exponents. */
export function JonesPolynomial({ poly }: JonesPolynomialProps) {
  const terms = [...poly.entries()]
    .filter(([, coeff]) => coeff !== 0)
    .sort(([a], [b]) => a - b);

  if (terms.length === 0) {
    return <span className="studio-math studio-topology-poly">0</span>;
  }

  return (
    <span className="studio-math studio-topology-poly">
      {terms.map(([halfExp, coeff], i) => {
        const abs = Math.abs(coeff);
        const sign = i === 0 ? (coeff < 0 ? MINUS_SIGN : "") : coeff < 0 ? ` ${MINUS_SIGN} ` : " + ";
        const showCoeff = halfExp === 0 || abs !== 1;
        const expLabel =
          halfExp === 0 || halfExp === 2
            ? null
            : halfExp % 2 === 0
              ? formatSignedInteger(halfExp / 2)
              : `${formatSignedInteger(halfExp)}/2`;

        return (
          <span key={halfExp} className="studio-math-term">
            {sign}
            {showCoeff && abs}
            {halfExp !== 0 && (
              <>
                <var>t</var>
                {expLabel !== null && <sup>{expLabel}</sup>}
              </>
            )}
          </span>
        );
      })}
    </span>
  );
}
