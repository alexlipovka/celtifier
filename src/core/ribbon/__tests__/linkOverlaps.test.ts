import { describe, expect, test } from "bun:test";
import { HalfEdgeMesh, findLinkOverlaps } from "../../index.ts";
import type { RibbonParams } from "../../index.ts";

const RIBBON: Partial<RibbonParams> = { ribbonWidth: 14, crossingGap: 4 };

interface Panel {
  readonly left: readonly string[];
  readonly right: readonly string[];
}

/** A column of `rows` squares of 100 units with its lower left corner at (`x`, `y`). */
function addPanel(mesh: HalfEdgeMesh, x: number, y: number, rows: number): Panel {
  const column = (cx: number): string[] =>
    Array.from({ length: rows + 1 }, (_, r) => mesh.addVertex({ x: cx, y: y + r * 100 }).id);
  const a = column(x);
  const b = column(x + 100);
  for (let r = 0; r < rows; r++) {
    mesh.addFace([a[r]!, b[r]!, b[r + 1]!, a[r + 1]!]);
  }
  const edges = (ids: string[]): string[] => ids.slice(1).map((id, r) => mesh.findEdgeBetween(ids[r]!, id)!.id);
  return { left: edges(a), right: edges(b) };
}

function facingPanels(): { mesh: HalfEdgeMesh; a: Panel; b: Panel } {
  const mesh = new HalfEdgeMesh();
  return { mesh, a: addPanel(mesh, 0, 0, 4), b: addPanel(mesh, 500, 0, 4) };
}

describe("findLinkOverlaps", () => {
  test("links between facing edges are clear, side by side too", () => {
    const { mesh, a, b } = facingPanels();
    for (let r = 0; r < 4; r++) {
      mesh.linkEdges(a.right[r]!, b.left[r]!);
    }
    expect(findLinkOverlaps(mesh, RIBBON)).toEqual([]);
  });

  test("a link between two edges of the same side bows out clear of the panel", () => {
    const { mesh, a } = facingPanels();
    mesh.linkEdges(a.right[0]!, a.right[2]!);
    expect(findLinkOverlaps(mesh, RIBBON)).toEqual([]);
  });

  test("a link over a panel in between overlaps the mesh", () => {
    const { mesh, a, b } = facingPanels();
    addPanel(mesh, 250, 0, 4);
    mesh.linkEdges(a.right[1]!, b.left[1]!);
    const overlaps = findLinkOverlaps(mesh, RIBBON);
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]!.kind).toBe("mesh");
    expect([...overlaps[0]!.edgeIds].sort()).toEqual([a.right[1]!, b.left[1]!].sort());
    expect(overlaps[0]!.point.x).toBeGreaterThan(200);
    expect(overlaps[0]!.point.x).toBeLessThan(400);
  });

  test("a link between edges facing away from each other overlaps its own panels", () => {
    const { mesh, a, b } = facingPanels();
    mesh.linkEdges(a.left[1]!, b.right[1]!);
    expect(findLinkOverlaps(mesh, RIBBON).map((o) => o.kind)).toEqual(["mesh"]);
  });

  test("a link doubling straight back through its own edge overlaps the mesh", () => {
    const mesh = new HalfEdgeMesh();
    const { left, right } = addPanel(mesh, 0, 0, 1);
    mesh.linkEdges(left[0]!, right[0]!);
    expect(findLinkOverlaps(mesh, RIBBON).map((o) => o.kind)).toEqual(["mesh"]);
  });

  test("a ribbon brushing past a panel overlaps it, a narrower one does not", () => {
    const { mesh, a, b } = facingPanels();
    // The upper thread runs at y = 175, 10 below this panel.
    addPanel(mesh, 250, 185, 1);
    mesh.linkEdges(a.right[1]!, b.left[1]!);
    expect(findLinkOverlaps(mesh, { ribbonWidth: 24, crossingGap: 4 }).map((o) => o.kind)).toEqual(["mesh"]);
    expect(findLinkOverlaps(mesh, RIBBON)).toEqual([]);
  });

  test("links that cross are both reported", () => {
    const { mesh, a, b } = facingPanels();
    mesh.linkEdges(a.right[0]!, b.left[3]!);
    mesh.linkEdges(a.right[3]!, b.left[0]!);
    const overlaps = findLinkOverlaps(mesh, RIBBON);
    expect(overlaps.map((o) => o.kind)).toEqual(["link", "link"]);
  });
});
