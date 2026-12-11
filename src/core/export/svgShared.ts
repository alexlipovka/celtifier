export function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatSvgNumber(n: number): string {
  if (!Number.isFinite(n)) {
    throw new Error(`Non-finite numeric value in SVG export: ${String(n)}`);
  }
  if (Math.abs(n) < 1e-12) {
    return "0";
  }
  return String(Number(n.toPrecision(10)));
}

export function validateSvgPadding(padding: number | undefined): number {
  const resolved = padding ?? 0;
  if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved < 0) {
    throw new Error(`padding must be a finite number >= 0, received ${String(padding)}`);
  }
  return resolved;
}
