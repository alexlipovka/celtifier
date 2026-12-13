# 1. Sketch planar graphs by enclosing them in a mesh

Status: accepted, 2026-12-13

## Context

Celtic knots are usually designed as a planar graph: draw strokes, put a crossing on each one, and the strands follow (Kaplan & Cohen 2003, Mercat). Celtifier's `HalfEdgeMesh` works on closed, strictly convex faces, and its boundary edges are always walls. A bare graph such as a triangle therefore could not be drawn directly, because its outer strokes have no face on one side.

Two ways to support it:

- **A. Enclose the graph.** Generate a convex mesh around it in which each stroke is crossed by one mesh edge.
- **B. Traverse the graph itself.** Allow crossings on boundary edges and teach the solver and curve builder about the unbounded outer face.

## Decision

Option A. The stages after the mesh need no changes.

| | A. Enclose | B. Traverse directly |
| --- | --- | --- |
| Convexity | Kept: Voronoi cells are convex | Dropped for the outer face, and for every non-convex face in the graph |
| Corner styles | Work: walls are ordinary mesh walls | Outer strands have no wall or corner to style |
| Symmetry | Strokes are copied, then enclosed once | Strokes are copied, but face-based tools need a second path |
| Catmull-Clark | Works, and turns the result into an ordinary mesh | Undefined for an unbounded face |
| Fabrication SVG, 3D | Work unchanged | Work once curves exist, which need new outer-face geometry |
| Support in the papers | "Simply a bounded version of the same knot" (K&C 5.2) | None |
| Main cost | The graph is the source, so the mesh must be regenerated and kept in step | New geometry in every stage |

### How the mesh is built

1. Every junction, and every bend in a curved stroke, is a Voronoi site. Its cell becomes a face.
2. Extra sites around the graph cut the outer cells off about half a stroke out. Their own cells are discarded. This keeps bays and large holes open, and gives a regular grid a flat outline. A convex hull outline, tried first, filled the inside of a C shape.
3. The wall between the cells at a stroke's two ends carries its crossing. Walls between junctions with no stroke are `"wall"`.
4. If two ends do not share a wall, the stroke is split by a helper cell. One wall along it keeps the crossing and the others are `"straight"`, so it is still one graph edge.
5. A bent stroke is a path of graph edges: each segment between bends gets its own crossing, by rule 4 where it needs helpers. This also allows loops and several strokes between the same two junctions. (Until 2026-12-13 bends were `"straight"` like helpers, giving one crossing per stroke.) Only the crossing on the stroke's middle segment is stored with the stroke; edits to the others last until the next stroke.
6. Splitting has a budget. Beyond it the stroke is rejected with a message, because the ribbon would not fit there anyway.
7. Very short walls without a stroke are collapsed. Without this, a hand-drawn grid gets a kink at every almost-square corner.

### Source of truth

The strokes are stored in the project's generator metadata (kind `"sketch"`), so saving, undo and autosave need nothing new. A fingerprint of the mesh's vertices and faces is stored with them.

- While the fingerprint matches, each stroke's edge state and chirality are read back from the mesh, so Breakline edits survive the next stroke.
- Once vertices or faces are edited by other means, it no longer matches and the project is an ordinary mesh. The next stroke starts a new sketch. Undoing the edit reconnects the old one.

## Consequences

- **Wall and straight swap meaning relative to the paper.** The mesh edge runs across the stroke, not along it. `"wall"` makes strands ignore the stroke (K&C breakpoint type 2), and `"straight"` makes them run along it (type 1).
- **Handedness.** Sketched crossings use the default handedness, which weaves the triangle exactly like Fig. 1e of the paper. A grid built as a mesh weaves as the mirror image of the same grid sketched, for the same reason as above, so no single choice matches both. Matching the paper won; it also keeps Breakline edits alternating without special cases.
- Corner overrides, and edits to walls that carry no stroke, are lost at the next stroke.
- Strokes meeting at sharp angles, or running close together, get narrow cells. Fit Width shows where that limits the ribbon.
- Changing the enclosure algorithm does not disconnect saved sketches: the fingerprint is of the saved mesh, and the new algorithm applies from the next stroke.

## Later

- Drag junctions and bends.
- Turn an existing mesh into a sketch.
- Merge overlapping strokes when stamping one sketch onto another (K&C 5.2).
