export const saveSvg = (svgElement: SVGSVGElement, filename = "sketch.svg") => {
  // 1. Serialize the SVG to a string
  const serializer = new XMLSerializer();
  let source = serializer.serializeToString(svgElement);

  // 2. Add namespaces if they are missing (crucial for opening in Illustrator/Inkscape)
  if (!source.match(/^<svg[^>]+xmlns="http\:\/\/www\.w3\.org\/2000\/svg"/)) {
    source = source.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (
    !source.match(
      /^<svg[^>]+xmlns\:xlink="http\:\/\/www\.w3\.org\/1999\/xlink"/,
    )
  ) {
    source = source.replace(
      /^<svg/,
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink"',
    );
  }

  // 3. Create a Blob and trigger download
  const svgBlob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();

  // Cleanup
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};
