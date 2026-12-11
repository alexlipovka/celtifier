import { useEffect, useRef, useState } from "react";
import { useSvgResize } from "./hooks";
import { saveSvg } from "./utils";
import { Vector2 } from "three";

export function Sketch() {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { width, height } = useSvgResize(svgRef);
  const [mouse, setMouse] = useState({ x: 50, y: 50 });
  const [pts, setPts] = useState<[Vector2][]>([]);

  const handleMouseMove = (e: React.MouseEvent) => {
    // Standard p5-style coordinate mapping
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;

    setMouse({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    setPts((prev) => [...prev, [new Vector2(mouse.x, mouse.y)]]);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();

        if (svgRef.current) {
          saveSvg(svgRef.current, `sketch-${Date.now()}.svg`);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <svg
      ref={svgRef}
      id="canvas"
      width="100%"
      height="100%"
      viewBox={`0 0 ${width} ${height}`}
      onMouseMove={handleMouseMove}
      onMouseDown={handleMouseDown}
      style={{
        display: "block",
        backgroundColor: "#242424",
      }}
    >
      <Cursor x={mouse.x} y={mouse.y} />
      {pts.map((pt, i) => (
        <circle
          key={i}
          cx={pt[0].x}
          cy={pt[0].y}
          r="10"
          fill="darkblue"
          style={{ transition: "fill 0.2s" }}
        />
      ))}
      {/* You can now map through arrays of data just like p5.js loops */}
      {[...Array(5)].map((_, i) => (
        <circle
          key={i}
          cx={mouse.x}
          cy={mouse.y}
          r={40 + i * 10}
          fill="none"
          stroke="#ffffff99"
          opacity={0.2}
        />
      ))}
    </svg>
  );
}

function Cursor(props: { x: number; y: number }) {
  const { x, y } = props;

  return (
    <circle
      cx={x}
      cy={y}
      r="20"
      z={10}
      fill="royalblue"
      style={{ transition: "fill 0.2s" }}
    />
  );
}
