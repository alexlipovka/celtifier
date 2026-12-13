# Knotwork theory

This document explains why a polygon mesh with marked edges is enough to define a Celtic knot, and what the Topology panel reports. Sources are listed in [References](./REFERENCES.md).

## 1. From a graph to a knot

The construction Celtifier uses was popularised by Christian Mercat and formalised for computer graphics by Matthew Kaplan and Elaine Cohen. It starts from any **planar graph**: points joined by lines that do not cross.

1. Put a small cross on the midpoint of every edge of the graph.
2. Join the arms of neighbouring crosses, staying inside each region and never crossing a graph edge.
3. At each cross, decide which strand goes over.

Mercat describes the graph as a labyrinth: its edges are walls, and each edge has one door in the middle where two strands pass and cross. The result is always a set of closed strands, a knot or a link.

![Three strokes of a triangle graph (blue) give the three crossings of a trefoil](./images/sketch-trefoil.png)

In knot theory this weave is the **medial graph** of the starting graph, with over/under information added at each of its vertices.

### Breaklines

A plain grid gives a plain plait. Celtic designs get their character from **breaklines**: places where the two strands at a crossing are cut and rejoined so that they do not cross. There are two ways to rejoin them:

- along the graph edge, so the strands bounce off it;
- across the graph edge, so the strands ignore it.

Iain Bain taught this by hand on a square grid, simplifying the methods his father George Bain had reconstructed. Kaplan and Cohen call the two cases breakpoint Type 1 and Type 2. Mercat calls them barring an edge and closing a door.

## 2. How Celtifier represents it

Celtifier stores the **dual** picture. Instead of the graph, it stores a mesh of faces:

| Mercat's graph | Celtifier's mesh |
| --- | --- |
| Vertex | Face |
| Edge with a crossing | Interior edge in state **cross** |
| Edge removed | Interior edge in state **wall** |
| Edge contracted, its two ends merged | Interior edge in state **straight** |
| The wall around a boxed motif | The mesh boundary, which is always wall |

![Cross, Wall and Straight on a two-face mesh](./images/edge-states.png)

A mesh is exactly what Mercat calls a **capsule**: a motif boxed in by a wall all the way round. That is why any mesh gives a closed, self-contained knot, and why meshes can be stamped side by side and joined later by opening doors in the shared wall.

The Sketch tool accepts the graph itself and builds the enclosing mesh from the Voronoi cells of its junctions. Because a mesh edge there runs *across* the stroke, wall and straight swap meaning on sketched edges ([ADR 0001](./adr/0001-planar-graph-sketch.md)).

### Solving the strands

`solveKnot` walks the mesh. A strand enters a face through the midpoint of one edge and leaves through the next, and at each edge the state decides what happens:

- **cross**: continue into the neighbouring face, switching sides of the edge;
- **straight**: continue into the neighbouring face on the same side;
- **wall**: turn back into the same face.

Every walk closes into a loop, unless the strand has been cut. This is the same thread construction as Kaplan and Cohen's, expressed on half-edges.

### Over and under

A strand that goes over at one crossing should go under at the next. Celtifier gets this without any search: over or under follows from the direction in which the strand passes the edge. This local rule is the one Mercat teaches, and it makes every knot **alternating** by default.

Each crossing also stores a **chirality**, left or right. The Breakline tool's **Flip** mode switches it, which swaps over and under at that one crossing. Mixed chirality is what makes a knot non-alternating.

### From strands to ribbons

| Stage | What it does | Source of the method |
| --- | --- | --- |
| Curves | Cubic Bézier segments between edge midpoints, leaving each at the Weave Angle | Kaplan & Cohen §3.3 |
| Smoothing | Blends each crossing's direction toward the chord between its neighbours | Kaplan & Cohen §3.7 |
| Straight style | Straight runs that meet at a point between crossings | Mercat's "Arabic" treatment |
| Ribbon | Offsets the centreline to both sides, and breaks the under strand by the Gap | Kaplan & Cohen Fig. 7a |
| Interlaced style | Treats each ribbon edge as its own thread | Kaplan & Cohen §3.8 |
| Cat's Ear | Sharpens only the outer outline at an acute corner | Kaplan & Cohen §3.4; Mercat's *oreille de chat* |
| Fit Width | Finds the widest ribbon that stays clear of vertices and other strands | Mercat's "as wide as possible" rule |

Mercat's advice for a good-looking knot applies to meshes too: keep edge lengths similar and avoid very sharp angles. Fit Width shows where a mesh breaks that rule.

## 3. The Tait graph

Colour the regions of a knot diagram like a chessboard, so that regions sharing a strand differ. Put a vertex in each dark region and an edge through each crossing. The result is the diagram's **Tait graph**, named after Peter Guthrie Tait. With a left or right label on every edge it is a **signed planar graph**, and it holds everything needed to redraw the knot.

This is the graph from section 1, read backwards. In Celtifier:

- a Tait vertex is a face, or a group of faces joined across straight edges;
- a Tait edge is a cross edge, labelled with its chirality.

Turn on **Tait Graph** in the Topology section to see it. Using the light regions instead gives the planar dual graph, which describes the same knot with every chirality reversed.

## 4. When are two knots the same?

Two diagrams show the same knot when one can be deformed into the other without cutting. In the 1920s Briggs and Reidemeister showed that three local moves are enough:

| Move | On the diagram | On the Tait graph |
| --- | --- | --- |
| R-I, twist | Add or remove a single curl | Add or remove a dangling edge or a self-loop |
| R-II, poke | Slide one strand over another, or back | Add or remove a pair of parallel edges of opposite chirality, or the same in series |
| R-III, slide | Move a strand across a crossing | Exchange a three-pointed star for a triangle |

**Highlight Redundant Crossings** marks the crossings that R-I and R-II would remove. The reduced crossing count in the Topology section is what remains.

## 5. Invariants

An invariant is a quantity that does not change under the three moves. If two diagrams disagree on one, they are different knots.

| Invariant | Meaning | Notes |
| --- | --- | --- |
| Strand count | Number of components. One is a knot, more is a link | |
| Alternating | Over and under alternate along every strand | A property of the diagram |
| Writhe *w* | Sum of crossing signs, +1 or −1 each | Changed by R-I, so not a true invariant, but needed below |
| Linking number | Half the sum of signs at crossings between two different strands | Gauss |
| Kauffman bracket ⟨*K*⟩ | A polynomial built by replacing every crossing with both of its smoothings | Kauffman |
| Jones polynomial *V*(*t*) | The bracket corrected by the writhe | Jones |

The two smoothings of a crossing are exactly the wall and straight states of its edge. The Kauffman bracket therefore sums over every way of turning all cross edges into walls or straights, weighting each result by the number of loops it leaves:

- ⟨edge⟩ = *a* ⟨wall⟩ + *a*⁻¹ ⟨straight⟩
- a diagram of *k* separate loops counts as (−*a*² − *a*⁻²)^(*k*−1)

Multiplying by (−*a*)^(−3*w*) removes the dependence on twists, and substituting *t* = *a*⁻⁴ gives the Jones polynomial. For the left-handed trefoil, *V*(*t*) = −*t*⁻⁴ + *t*⁻³ + *t*⁻¹.

The sum has 2ⁿ terms for *n* crossings. Celtifier first reduces the Tait graph with R-I and R-II, then evaluates by deletion and contraction with a cache, and gives up beyond 16 reduced crossings.

### Naming the knot

A knot that cannot be split into two simpler knots is **prime**. Prime knots are listed by crossing number in the Rolfsen table: 3₁ is the trefoil, 4₁ the figure-eight, and so on. Celtifier compares the Jones polynomial and the strand count with a built-in table:

- the unknot;
- all 14 prime knots up to 7 crossings, 3₁ to 7₇;
- the Hopf, Solomon and Whitehead links.

A knot and its mirror image have Jones polynomials with *t* and *t*⁻¹ exchanged, which is how *(mirror)* is detected. Knots equal to their mirror image, such as 4₁, are **amphichiral**.

Limits to keep in mind:

- The Jones polynomial is not a complete invariant. Different knots can share one, so a name is a match against a small table, not a proof.
- Every prime knot up to 7 crossings is alternating. Non-alternating primes first appear at 8 crossings and are outside the table.
- Open tangles, made with Cut, are not knots and get no name.

## 6. Building blocks beyond one knot

| Idea | In the papers | In Celtifier |
| --- | --- | --- |
| Boxing a motif | Mercat's capsule, built from the dual graph | Any mesh; the Capsules library |
| Joining motifs | Opening doors in shared walls | Stamp, seams, **Open doors** |
| One continuous strand | A traditional goal of knotwork | **Make Single Strand** |
| Free ends | Mercat's *enchevêtrements*; Kaplan & Cohen's terminus | Strand → **Cut** |
| Joining two knots | Connected sum; Kaplan & Cohen's escapes | Strand → **Link** |
| Refining a mesh | | Catmull-Clark subdivision |
| Shaped panels | | Coons Patch generator |
| Tone from a picture | | Image generator: Floyd-Steinberg dithering and weighted Voronoi stippling |
