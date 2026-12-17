# Glossary

Terms as the app uses them, with the name used in the code and in the papers where it differs. See [Knotwork theory](./KNOTWORK_THEORY.md) for how they fit together.

## Mesh

| Term | Meaning |
| --- | --- |
| **Mesh** | The set of vertices and convex polygon faces a knot is solved from. Stored as a half-edge mesh (`HalfEdgeMesh`) |
| **Face** | One convex polygon of the mesh. Corresponds to a vertex of Mercat's graph |
| **Edge** | A side of a face. An *interior* edge is shared by two faces. A *boundary* edge belongs to one |
| **Boundary** | The outline of the mesh. Always acts as a wall |
| **Half-edge** | One of the two directed sides of an edge. The data structure the solver walks |
| **Edge state** | What strands do at an interior edge: cross, wall or straight (`EdgeState`) |
| **Cross** | Edge state. Two strands cross at the edge midpoint |
| **Wall** | Edge state. Strands turn back. Kaplan & Cohen's breakpoint Type 1; Mercat's barred edge |
| **Straight** | Edge state. Strands pass side by side without crossing. Kaplan & Cohen's breakpoint Type 2; Mercat's closed door |
| **Breakline** | A wall or straight edge: a place where the plain plait is broken. Also the tool that paints edge states |
| **Seam** | An edge where a stamped piece was welded to the mesh. Starts as a wall |
| **Door** | A seam that has been opened, so strands pass between the pieces |
| **Generator** | A procedure that builds a whole mesh from a few numbers |
| **Zone** | An area of similar tone or colour in a picture, woven as a knot of its own by the *Zones* style of the Image generator (`PictureZones`); or one outlined by hand with the Zone tool (`ZoneArea`) |
| **Ring** (of a zone) | A closed outline drawn with the Zone tool. One inside a zone cuts a hole |
| **Fill** | A small design of walls and straight edges repeated over a zone (`ZoneFill`). Not to be confused with a *motif*, a saved design |
| **Subdivision** | Catmull-Clark refinement: every face becomes quads |
| **Coons patch** | A grid stretched between four boundary curves |

## Knot

| Term | Meaning |
| --- | --- |
| **Strand** | One continuous thread of the knot. Closed unless cut. Kaplan & Cohen's *thread* |
| **Crossing** | A point where one strand passes over another. There is one per cross edge |
| **Over / under** | Which strand is on top at a crossing |
| **Chirality** | The left or right label of a crossing, which decides over and under. Flipped with Breakline → Flip (`CrossingChirality`) |
| **Knot** | A design with a single closed strand |
| **Link** | A design with several closed strands. Also, separately, the Strand tool's Link mode |
| **Open tangle** | A design with at least one cut strand |
| **Alternating** | Every strand goes over, under, over, under along its whole length |
| **Cut** | A boundary edge where the strand is severed, leaving two free ends. Kaplan & Cohen's *terminus* |
| **Link (Strand tool)** | Two cut boundary edges whose free ends are joined by a pair of ribbons. Kaplan & Cohen's *escape*; gives a connected sum |
| **Capsule** | Mercat's term for a motif boxed in by walls all the way round. Every mesh is one |
| **Motif** | A design saved in the browser library to be stamped again |
| **Stamp** | Placing a project file or saved motif onto the canvas and welding it in |

## Shape and style

| Term | Meaning |
| --- | --- |
| **Ribbon** | The drawn band around a strand's centreline |
| **Width** | Ribbon width. Strand widths are multiples of it painted per edge |
| **Gap** | The break in the under strand at a crossing (`crossingGap`) |
| **Weave angle** | The angle at which a strand passes an edge midpoint |
| **Tension** | Length of the curve handles between crossings |
| **Smoothing** | Blending of crossing directions toward neighbouring crossings |
| **Strand style** | Curved, or Straight (Mercat's "Arabic" treatment) |
| **Bend** | How a strand turns back along one wall edge. `cornerStyle` in code and saved projects |
| **Corner** | How a strand turns at a vertex where two walls meet. `vertexCornerStyle` in code and saved projects |
| **Turn** | Where a strand bounces off an uncut wall, on one side of it. An interior wall can have two, a boundary edge has one |
| **Rest position** | Where a turn is when nobody has moved it, given its Bend style and the ribbon width |
| **Moved turn** | A turn whose position was set by hand with the Shape tool's Adjust mode. `turnPositions` in saved projects |
| **Cat's ear** | A corner whose outer outline is pointed while the inner one stays round. Mercat's *oreille de chat* |
| **Ribbon style** | Solid, Outlined, Double or Interlaced |
| **Interlaced** | Ribbon style where each edge of the ribbon weaves as its own thread |
| **Palette** | A list of colours assigned to strands in turn |
| **Pinned strand** | A strand selected with the Select tool, so it can be given its own colour |
| **Pinch** | The spot that limits Fit Width, ringed on the canvas |

## Topology panel

| Term | Meaning |
| --- | --- |
| **Planar graph** | Points joined by lines that do not cross. What the Sketch tool draws |
| **Medial graph** | The graph with a vertex on each edge midpoint of another graph. A knot's strands follow it |
| **Dual graph** | The graph with a vertex per region and an edge across each original edge |
| **Tait graph** | The graph of a knot diagram's dark regions, with an edge through each crossing. Also *checkerboard graph* |
| **Signed planar graph** | A Tait graph with a chirality on every edge |
| **Reidemeister moves** | The three local changes (R-I twist, R-II poke, R-III slide) that connect all diagrams of one knot |
| **Redundant crossing** | A crossing that R-I or R-II removes |
| **Reduced crossings** | The crossings left after removing redundant ones |
| **Invariant** | A quantity shared by all diagrams of the same knot |
| **Writhe** | Sum of crossing signs |
| **Linking number** | How many times two strands wind round each other |
| **Kauffman bracket** | A polynomial obtained by smoothing every crossing both ways |
| **Jones polynomial** | *V*(*t*). The Kauffman bracket corrected for writhe |
| **Smoothing (of a crossing)** | Replacing a crossing with two strands that do not cross. The two choices are wall and straight |
| **Prime knot** | A knot that is not two simpler knots joined |
| **Connected sum** | Two knots cut open and joined end to end |
| **Rolfsen notation** | Names such as 3₁ or 4²₁: crossing number, component count as a superscript, and index in the table |
| **Mirror** | The knot with every crossing flipped |
| **Amphichiral** | Equal to its own mirror image |

## Editor

| Term | Meaning |
| --- | --- |
| **Layer** | One entry in the design's stack: a knot or an image, with its own visibility and opacity (`Layer`) |
| **Knot layer** | A layer holding one independent knot. Its strands never weave with another layer's |
| **Image layer** | A layer holding a picture to trace over |
| **Active layer** | The layer picked in the Layers section. Tools edit it |
| **Document** | All the layers of a design, as saved in a project file (`DocumentData`) |
| **Tool rail** | The column of tools on the left, or the row of them at the bottom on a phone |
| **Mode pill** | The row beside the tool rail with the active tool's modes |
| **Action bar** | The toolbar at the top right |
| **Inspector** | The panel on the right, with the Design, Style and Info tabs |
| **View bar** | The toolbar at the bottom left, with the view options, Fit and the zoom |
| **Status pill** | The readout at the bottom |
| **Mesh overlay** | The drawing of vertices and edges on top of the knot |
| **Symmetry gizmo** | The on-canvas handle for the symmetry centre and angle |
| **D1, D2, Cn, Dn** | Symmetry modes: one mirror, two mirrors, *n*-fold rotation, *n*-fold rotation with mirrors |
| **Staging** | A preview step before a Coons patch or stamp is applied |
| **Ghost** | The translucent preview of a stamp being placed |
| **Weld** | Merging a stamp into the mesh along shared edges |
| **Visual SVG** | Export of the styled knot |
| **Fabrication SVG** | Export of closed outlines for cutting |
| **Baseplate** | The optional slab under the 3D knot |
| **Profile** | The cross-section of the 3D ribbon: Flat, Bevel, Dome or Tube |
