import { useState, useEffect, useRef } from "react";

export function useSvgResize(svgRef: React.RefObject<SVGSVGElement | null>) {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (!svgRef?.current) return;

    const observer = new ResizeObserver((entries) => {
      window.requestAnimationFrame(() => {
        if (!entries[0]) return;
        const { width, height } = entries[0].contentRect;
        // Floor values to prevent the "growing" loop
        setDimensions({ width: Math.floor(width), height: Math.floor(height) });
      });
    });

    observer.observe(svgRef.current);
    return () => observer.disconnect();
  }, [svgRef]);

  return dimensions;
}
