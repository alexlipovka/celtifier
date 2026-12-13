import { escapeXmlAttr, formatSvgNumber } from "./svgShared.ts";

/** A standalone SVG document of one layer, as `exportToSvg` or the fabrication export writes it. */
export interface SvgLayer {
  readonly id: string;
  readonly name: string;
  /** Left out, or 1, for an opaque layer. */
  readonly opacity?: number;
  readonly svg: string;
}

export interface CombineSvgOptions {
  readonly backgroundColor?: string;
  /** Unit of `targetWidth` and of the document size; `"px"` by default. */
  readonly unit?: "px" | "mm" | "in";
  /** Width of the whole document in `unit`; the height follows. By default 1 unit per world unit. */
  readonly targetWidth?: number;
}

interface ParsedLayer {
  readonly box: readonly [number, number, number, number];
  readonly body: readonly string[];
}

function parseLayer(svg: string): ParsedLayer {
  const lines = svg.split("\n");
  const open = lines.findIndex((line) => line.startsWith("<svg "));
  const close = lines.lastIndexOf("</svg>");
  const box = /viewBox="([^"]+)"/.exec(lines[open] ?? "")?.[1]?.split(" ").map(Number);
  if (open < 0 || close < 0 || box?.length !== 4 || box.some((n) => !Number.isFinite(n))) {
    throw new Error("Cannot combine an SVG without a viewBox");
  }
  return { box: box as [number, number, number, number], body: lines.slice(open + 1, close) };
}

/**
 * One SVG document with a group per layer, listed bottom to top. Ids inside a layer are prefixed with the
 * layer's id, as two layers may both have a `strand-0`.
 */
export function combineSvgLayers(layers: readonly SvgLayer[], options?: CombineSvgOptions): string {
  const parsed = layers.map((layer) => ({ layer, ...parseLayer(layer.svg) }));
  const boxes = parsed.map(({ box }) => box).filter(([, , width, height]) => width > 0 && height > 0);
  const minX = Math.min(...boxes.map(([x]) => x));
  const minY = Math.min(...boxes.map(([, y]) => y));
  const width = boxes.length > 0 ? Math.max(...boxes.map(([x, , w]) => x + w)) - minX : 0;
  const height = boxes.length > 0 ? Math.max(...boxes.map(([, y, , h]) => y + h)) - minY : 0;
  const [x, y] = boxes.length > 0 ? [minX, minY] : [0, 0];

  const unit = options?.unit ?? "px";
  const outWidth = options?.targetWidth ?? width;
  const outHeight = options?.targetWidth !== undefined && width > 0 ? (outWidth * height) / width : height;
  const size = (value: number): string => `${formatSvgNumber(value)}${unit === "px" ? "" : unit}`;
  const viewBox = [x, y, width, height].map(formatSvgNumber).join(" ");

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${size(outWidth)}" height="${size(outHeight)}">`,
  ];
  if (options?.backgroundColor !== undefined) {
    lines.push(
      `  <rect x="${formatSvgNumber(x)}" y="${formatSvgNumber(y)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}" fill="${escapeXmlAttr(options.backgroundColor)}" />`,
    );
  }
  for (const { layer, body } of parsed) {
    const id = escapeXmlAttr(layer.id);
    const opacity = layer.opacity !== undefined && layer.opacity < 1 ? ` opacity="${formatSvgNumber(layer.opacity)}"` : "";
    lines.push(`  <g id="${id}" class="layer" data-name="${escapeXmlAttr(layer.name)}"${opacity}>`);
    lines.push(...body.map((line) => `  ${line.replaceAll(' id="', ` id="${id}-`)}`));
    lines.push("  </g>");
  }
  lines.push("</svg>");
  return lines.join("\n");
}
