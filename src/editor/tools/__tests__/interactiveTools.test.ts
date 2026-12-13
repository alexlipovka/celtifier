import { describe, expect, test } from "bun:test";
import type { Vec2 } from "../../../core/index.ts";
import { click, edgeAt, hasVertex, makeGridContext } from "./toolTestFixtures.ts";

describe("Breakline Corner brush", () => {
  test("paints boundary and interior wall edges, ignores non-wall edges, and undoes the stroke in 1 step", () => {
    const { ctx, controller } = makeGridContext();
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, { x: 100, y: 50 }); // interior edge (100,0)-(100,100) -> wall
    const undoBefore = ctx.doc.temporal.getState().pastStates.length;

    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("pinched");
    controller.onPointerDown({ x: 50, y: 0 }); // boundary top-left
    controller.onPointerMove({ x: 100, y: 50 }); // interior wall
    controller.onPointerMove({ x: 150, y: 100 }); // interior cross: ignored
    controller.onPointerUp({ x: 150, y: 100 });

    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 0, y: 0 }, { x: 100, y: 0 }))).toBe("pinched");
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 100, y: 0 }, { x: 100, y: 100 }))).toBe("pinched");
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 100, y: 100 }, { x: 200, y: 100 }))).toBeUndefined();
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(2);
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    ui.setCornerBrushStyle("default");
    click(controller, { x: 50, y: 0 });
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(1);

    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(0);
  });

  test("an Arc stroke styles boundary walls and skips interior walls", () => {
    const { ctx, controller } = makeGridContext();
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("wall");
    click(controller, { x: 100, y: 50 });

    ui.setActiveTool("shape");
    ui.setShapeMode("edge");
    ui.setCornerBrushStyle("arc");
    // An interior wall first, then a boundary wall.
    controller.onPointerDown({ x: 100, y: 50 });
    controller.onPointerMove({ x: 50, y: 0 });
    controller.onPointerUp({ x: 50, y: 0 });

    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 100, y: 0 }, { x: 100, y: 100 }))).toBeUndefined();
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 0, y: 0 }, { x: 100, y: 0 }))).toBe("arc");
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(1);
  });

  test("hover in corner mode targets boundary edges", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("edge");
    controller.onPointerMove({ x: 50, y: 0 });
    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(ctx.transient.getState().hoveredEdgeId).toBe(edgeAt(mesh, { x: 0, y: 0 }, { x: 100, y: 0 }));
  });
});

describe("Vertex Corner brush", () => {
  const vertexAt = (ctx: ReturnType<typeof makeGridContext>["ctx"], p: Vec2) =>
    ctx.doc.getState().project.vertices.find((v) => v.x === p.x && v.y === p.y)!.id;

  test("paints wall->wall vertices along a stroke, skips other vertices, and undoes in 1 step", () => {
    const { ctx, controller } = makeGridContext();
    const ui = ctx.ui.getState();
    ui.setActiveTool("shape");
    ui.setShapeMode("vertex");
    ui.setVertexCornerBrushStyle("bevel");
    const undoBefore = ctx.doc.temporal.getState().pastStates.length;

    // Outer corner, then a flat boundary vertex with no wall->wall corner, then the next outer corner.
    controller.onPointerDown({ x: 3, y: 2 });
    controller.onPointerMove({ x: 100, y: 0 });
    controller.onPointerMove({ x: 198, y: 1 });
    controller.onPointerUp({ x: 198, y: 1 });

    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(mesh.getVertexCornerStyle(vertexAt(ctx, { x: 0, y: 0 }))).toBe("bevel");
    expect(mesh.getVertexCornerStyle(vertexAt(ctx, { x: 200, y: 0 }))).toBe("bevel");
    expect(mesh.getVertexCornerStyle(vertexAt(ctx, { x: 100, y: 0 }))).toBeUndefined();
    expect(ctx.doc.getState().project.vertexCornerOverrides).toHaveLength(2);
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    ui.setVertexCornerBrushStyle("default");
    click(controller, { x: 0, y: 0 });
    expect(ctx.doc.getState().project.vertexCornerOverrides).toEqual([
      { vertexId: vertexAt(ctx, { x: 200, y: 0 }), cornerStyle: "bevel" },
    ]);

    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.vertexCornerOverrides ?? []).toHaveLength(0);
  });

  test("hover targets only eligible vertices", () => {
    const { ctx, controller } = makeGridContext();
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("vertex");
    controller.onPointerMove({ x: 2, y: 3 });
    expect(ctx.transient.getState().hoveredVertexId).toBe(vertexAt(ctx, { x: 0, y: 0 }));
    // The interior vertex has no walls.
    controller.onPointerMove({ x: 100, y: 100 });
    expect(ctx.transient.getState().hoveredVertexId).toBeNull();
  });
});

describe("symmetry replication in brushes", () => {
  function makeMirrored() {
    const made = makeGridContext({ x: -100, y: -100 });
    made.ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 }); // mirror across x = 0
    return made;
  }

  test("breakline paints the mirrored interior edge in the same undo step", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setBreaklineMode("wall");
    click(controller, { x: -50, y: 0 });
    const mesh = ctx.doc.getState().getDerived().mesh;
    const mirrored = edgeAt(mesh, { x: 0, y: 0 }, { x: 100, y: 0 });
    expect(mesh.getEdge(edgeAt(mesh, { x: -100, y: 0 }, { x: 0, y: 0 }))!.state).toBe("wall");
    expect(mesh.getEdge(mirrored)!.state).toBe("wall");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getDerived().mesh.getEdge(mirrored)!.state).toBe("cross");
  });

  test("corner brush overrides the mirrored boundary edge", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("edge");
    ctx.ui.getState().setCornerBrushStyle("sharp");
    click(controller, { x: -50, y: -100 });
    const mesh = ctx.doc.getState().getDerived().mesh;
    expect(mesh.getEdgeCornerStyle(edgeAt(mesh, { x: 100, y: -100 }, { x: 0, y: -100 }))).toBe("sharp");
    expect(ctx.doc.getState().project.cornerOverrides).toHaveLength(2);
  });

  test("vertex corner brush styles the mirrored outer corner", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("shape");
    ctx.ui.getState().setShapeMode("vertex");
    ctx.ui.getState().setVertexCornerBrushStyle("pike");
    click(controller, { x: -100, y: -100 });
    const mesh = ctx.doc.getState().getDerived().mesh;
    const mirrored = mesh.getVertices().find((v) => v.x === 100 && v.y === -100)!.id;
    expect(mesh.getVertexCornerStyle(mirrored)).toBe("pike");
    expect(ctx.doc.getState().project.vertexCornerOverrides).toHaveLength(2);
  });

  test("delete face removes the mirrored face in one undo step", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: -50, y: -50 });
    expect(ctx.doc.getState().project.faces).toHaveLength(2);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
  });

  test("draw face adds the mirrored copy in one undo step", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("quad");
    for (const p of [{ x: -200, y: -100 }, { x: -100, y: -100 }, { x: -100, y: 0 }, { x: -200, y: 0 }]) {
      click(controller, p);
    }
    const project = ctx.doc.getState().project;
    expect(project.faces).toHaveLength(6);
    expect(project.vertices.some((v) => v.x === 200 && v.y === -100)).toBe(true);
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
  });

  test("draw face with vertex snap off does not weld onto nearby vertices", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setVertexSnapEnabled(false);
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("quad");
    for (const p of [{ x: -200, y: -100 }, { x: -105, y: -100 }, { x: -105, y: 0 }, { x: -200, y: 0 }]) {
      click(controller, p);
    }
    expect(ctx.doc.getState().project.faces).toHaveLength(6);
    expect(hasVertex(ctx, { x: -105, y: -100 })).toBe(true);
    expect(hasVertex(ctx, { x: 105, y: -100 })).toBe(true);
  });

  test("draw face is rejected whole when a mirrored copy is invalid", () => {
    const { ctx, controller } = makeMirrored();
    ctx.ui.getState().setActiveTool("draw");
    ctx.ui.getState().setDrawMode("quad");
    // Straddles x = 0 off-center, so its mirror image partly overlaps it.
    for (const p of [{ x: -50, y: 150 }, { x: 30, y: 150 }, { x: 30, y: 200 }, { x: -50, y: 200 }]) {
      click(controller, p);
    }
    expect(ctx.doc.getState().project.faces).toHaveLength(4);
    expect(ctx.ui.getState().warningMessage).not.toBeNull();
  });

  test("move vertex drags mirrored partners, slides on-axis vertices, and commits 1 step", () => {
    const { ctx, controller } = makeMirrored();
    const vertexAt = (p: Vec2) => ctx.doc.getState().project.vertices.find((v) => v.x === p.x && v.y === p.y);
    const undoBefore = ctx.doc.temporal.getState().pastStates.length;

    controller.onPointerDown({ x: -100, y: -100 });
    controller.onPointerMove({ x: -110, y: -105 });
    controller.onPointerMove({ x: -120, y: -110 });
    controller.onPointerUp({ x: -120, y: -110 });
    expect(vertexAt({ x: -120, y: -110 })).toBeDefined();
    expect(vertexAt({ x: 120, y: -110 })).toBeDefined();
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    controller.onPointerDown({ x: 0, y: -100 });
    controller.onPointerMove({ x: 15, y: -90 });
    controller.onPointerUp({ x: 15, y: -90 });
    expect(vertexAt({ x: 0, y: -90 })).toBeDefined();

    ctx.doc.getState().undo();
    ctx.doc.getState().undo();
    expect(vertexAt({ x: 100, y: -100 })).toBeDefined();
  });

  test("move vertex pins the rotation center in Dn", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setSymmetry({ mode: "dn", order: 4 });
    controller.onPointerDown({ x: 0, y: 0 });
    controller.onPointerMove({ x: 8, y: 6 });
    controller.onPointerUp({ x: 8, y: 6 });
    expect(ctx.doc.getState().project.vertices.some((v) => v.x === 0 && v.y === 0)).toBe(true);
    expect(ctx.doc.getState().canUndo()).toBe(false);
  });

  test("move vertex reports partners that could not move and leaves them in place", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    const vertexAt = (p: Vec2) => ctx.doc.getState().project.vertices.find((v) => v.x === p.x && v.y === p.y);
    ctx.ui.getState().setGridSnapEnabled(false);
    controller.onPointerDown({ x: 100, y: 0 });
    controller.onPointerMove({ x: 100, y: -50 });
    controller.onPointerUp({ x: 100, y: -50 });
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    const undoBefore = ctx.doc.temporal.getState().pastStates.length;

    controller.onPointerDown({ x: -100, y: -100 });
    controller.onPointerMove({ x: -100, y: -30 });
    expect(ctx.ui.getState().warningMessage).toContain("1 symmetric partner could not move");
    controller.onPointerUp({ x: -100, y: -30 });

    expect(vertexAt({ x: -100, y: -30 })).toBeDefined();
    expect(vertexAt({ x: 100, y: -100 })).toBeDefined();
    expect(vertexAt({ x: 100, y: -30 })).toBeUndefined();
    expect(ctx.ui.getState().warningMessage).toContain("1 symmetric partner could not move");
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);
  });

  test("symmetry off keeps single-target behaviour", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setActiveTool("deleteFace");
    click(controller, { x: -50, y: -50 });
    expect(ctx.doc.getState().project.faces).toHaveLength(3);
  });
});

describe("Breakline Flip brush", () => {
  test("flips cross edges between left and right in 1 undo step and ignores wall, straight, and boundary edges", () => {
    const { ctx, controller } = makeGridContext();
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");

    // Set one interior edge to wall and one to straight
    ui.setBreaklineMode("wall");
    click(controller, { x: 100, y: 50 }); // (100,0)-(100,100) -> wall
    ui.setBreaklineMode("straight");
    click(controller, { x: 100, y: 150 }); // (100,100)-(100,200) -> straight

    const undoBefore = ctx.doc.temporal.getState().pastStates.length;
    ui.setBreaklineMode("flip");

    // Hovering boundary, wall, and straight edges yields null; hovering cross edge yields its id
    controller.onPointerMove({ x: 50, y: 0 }); // boundary
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
    controller.onPointerMove({ x: 100, y: 50 }); // wall
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
    controller.onPointerMove({ x: 100, y: 150 }); // straight
    expect(ctx.transient.getState().hoveredEdgeId).toBeNull();
    controller.onPointerMove({ x: 50, y: 100 }); // cross (0,100)-(100,100)
    const meshBefore = ctx.doc.getState().getDerived().mesh;
    const crossLeft = edgeAt(meshBefore, { x: 0, y: 100 }, { x: 100, y: 100 });
    expect(ctx.transient.getState().hoveredEdgeId).toBe(crossLeft);

    // Click to flip crossLeft left -> right
    click(controller, { x: 50, y: 100 });
    expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(crossLeft)).toBe("right");
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    // Click again to flip right -> left
    click(controller, { x: 50, y: 100 });
    expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(crossLeft)).toBe("left");
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 2);

    // Clicking boundary / wall / straight does not create undo entries
    click(controller, { x: 50, y: 0 });
    click(controller, { x: 100, y: 50 });
    click(controller, { x: 100, y: 150 });
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 2);

    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(crossLeft)).toBe("right");
    ctx.doc.getState().undo();
    expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(crossLeft)).toBe("left");
  });

  test("latches target chirality across a brush drag stroke and commits in 1 undo step", () => {
    const { ctx, controller } = makeGridContext();
    const ui = ctx.ui.getState();
    ui.setActiveTool("breakline");
    ui.setBreaklineMode("flip");

    const mesh0 = ctx.doc.getState().getDerived().mesh;
    const eWest = edgeAt(mesh0, { x: 0, y: 100 }, { x: 100, y: 100 });
    const eEast = edgeAt(mesh0, { x: 100, y: 100 }, { x: 200, y: 100 });
    const eNorth = edgeAt(mesh0, { x: 100, y: 0 }, { x: 100, y: 100 });

    // Pre-flip eEast to "right"
    click(controller, { x: 150, y: 100 });
    expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(eEast)).toBe("right");

    const undoBefore = ctx.doc.temporal.getState().pastStates.length;

    // Brush starts on eWest ("left" -> latches "right"), sweeps over eEast (already "right" -> stays "right") and eNorth ("left" -> becomes "right")
    controller.onPointerDown({ x: 50, y: 100 });
    expect(ctx.transient.getState().brushStroke?.latchedChirality).toBe("right");
    controller.onPointerMove({ x: 150, y: 100 });
    controller.onPointerMove({ x: 100, y: 50 });
    controller.onPointerUp({ x: 100, y: 50 });

    const mesh1 = ctx.doc.getState().getDerived().mesh;
    expect(mesh1.getEdgeChirality(eWest)).toBe("right");
    expect(mesh1.getEdgeChirality(eEast)).toBe("right");
    expect(mesh1.getEdgeChirality(eNorth)).toBe("right");
    expect(ctx.doc.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    // Undo reverts the entire stroke in 1 step
    ctx.doc.getState().undo();
    const meshUndone = ctx.doc.getState().getDerived().mesh;
    expect(meshUndone.getEdgeChirality(eWest)).toBe("left");
    expect(meshUndone.getEdgeChirality(eEast)).toBe("right");
    expect(meshUndone.getEdgeChirality(eNorth)).toBe("left");
  });

  test("preserves flipped chirality across symmetry partners under D1, D2, Cn, Dn (including on-axis edges)", () => {
    // D1 across x = 0: off-axis edge flips partner; on-axis edge flips itself
    {
      const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
      ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
      ctx.ui.getState().setActiveTool("breakline");
      ctx.ui.getState().setBreaklineMode("flip");

      const mesh0 = ctx.doc.getState().getDerived().mesh;
      const west = edgeAt(mesh0, { x: -100, y: 0 }, { x: 0, y: 0 });
      const east = edgeAt(mesh0, { x: 0, y: 0 }, { x: 100, y: 0 });
      const onAxis = edgeAt(mesh0, { x: 0, y: -100 }, { x: 0, y: 0 });

      click(controller, { x: -50, y: 0 });
      const mesh1 = ctx.doc.getState().getDerived().mesh;
      expect(mesh1.getEdgeChirality(west)).toBe("right");
      expect(mesh1.getEdgeChirality(east)).toBe("right");
      expect(mesh1.getEdgeChirality(onAxis)).toBe("left");

      click(controller, { x: 0, y: -50 });
      expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(onAxis)).toBe("right");

      ctx.doc.getState().undo();
      expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(onAxis)).toBe("left");
      ctx.doc.getState().undo();
      expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(west)).toBe("left");
      expect(ctx.doc.getState().getDerived().mesh.getEdgeChirality(east)).toBe("left");
    }

    // D2, C4, and D4
    for (const symConfig of [
      { mode: "d2" as const },
      { mode: "cn" as const, order: 4 },
      { mode: "dn" as const, order: 4 },
    ]) {
      const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
      ctx.ui.getState().setSymmetry(symConfig);
      ctx.ui.getState().setActiveTool("breakline");
      ctx.ui.getState().setBreaklineMode("flip");

      const mesh0 = ctx.doc.getState().getDerived().mesh;
      const west = edgeAt(mesh0, { x: -100, y: 0 }, { x: 0, y: 0 });
      const east = edgeAt(mesh0, { x: 0, y: 0 }, { x: 100, y: 0 });
      const north = edgeAt(mesh0, { x: 0, y: -100 }, { x: 0, y: 0 });
      const south = edgeAt(mesh0, { x: 0, y: 0 }, { x: 0, y: 100 });

      click(controller, { x: -50, y: 0 });
      const mesh1 = ctx.doc.getState().getDerived().mesh;
      expect(mesh1.getEdgeChirality(west)).toBe("right");
      expect(mesh1.getEdgeChirality(east)).toBe("right");
      if (symConfig.mode === "d2") {
        expect(mesh1.getEdgeChirality(north)).toBe("left");
        expect(mesh1.getEdgeChirality(south)).toBe("left");
      } else {
        expect(mesh1.getEdgeChirality(north)).toBe("right");
        expect(mesh1.getEdgeChirality(south)).toBe("right");
      }

      ctx.doc.getState().undo();
      const meshUndone = ctx.doc.getState().getDerived().mesh;
      expect(meshUndone.getEdgeChirality(west)).toBe("left");
      expect(meshUndone.getEdgeChirality(east)).toBe("left");
      expect(meshUndone.getEdgeChirality(north)).toBe("left");
      expect(meshUndone.getEdgeChirality(south)).toBe("left");
    }
  });

  test("breakline cut mode toggles boundary cuts with symmetry and undo/redo, ignoring interior edges", () => {
    const { ctx, controller } = makeGridContext({ x: -100, y: -100 });
    ctx.ui.getState().setSymmetry({ mode: "d1", angleDeg: 90 });
    ctx.ui.getState().setActiveTool("breakline");
    ctx.ui.getState().setActiveTool("strand");
    ctx.ui.getState().setStrandMode("cut");

    const mesh0 = ctx.doc.getState().getDerived().mesh;
    const westBoundary = edgeAt(mesh0, { x: -100, y: -100 }, { x: -100, y: 0 });
    const eastBoundary = edgeAt(mesh0, { x: 100, y: -100 }, { x: 100, y: 0 });
    const interior = edgeAt(mesh0, { x: 0, y: -100 }, { x: 0, y: 0 });

    // Interior edges are ignored in cut mode
    click(controller, { x: 0, y: -50 });
    expect(ctx.doc.getState().getDerived().topology.openStrandCount).toBe(0);
    expect(ctx.doc.getState().getDerived().mesh.isEdgeCut(interior)).toBe(false);

    // Clicking a boundary edge cuts it and its symmetric partner in one undo step
    click(controller, { x: -100, y: -50 });
    const mesh1 = ctx.doc.getState().getDerived().mesh;
    expect(mesh1.isEdgeCut(westBoundary)).toBe(true);
    expect(mesh1.isEdgeCut(eastBoundary)).toBe(true);
    expect(ctx.doc.getState().getDerived().topology.openStrandCount).toBe(2);

    ctx.doc.getState().undo();
    const meshUndone = ctx.doc.getState().getDerived().mesh;
    expect(meshUndone.isEdgeCut(westBoundary)).toBe(false);
    expect(meshUndone.isEdgeCut(eastBoundary)).toBe(false);
    expect(ctx.doc.getState().getDerived().topology.openStrandCount).toBe(0);
  });
});
