# Mesh topology: what 3D artists and remeshing research advise (2026-12-17)

In a knot, a spot with other than four sides is either a cell or an inner point of the mesh: the weave treats both alike. Modellers call such points *poles*. Three sides squeeze the strands, five or more leave a hole.

## What the sources say

| Advice | Source | For knots |
| --- | --- | --- |
| A three next to a five is the standard way to end a row ("redirect") | [Learning wiki][mvl] | This is nearly all we have: 70 to 95% of our three-sided spots touch a five |
| Reduce rows 3 to 1, 4 to 2 or 5 to 3, turning the spare rows back on themselves. 2 to 1 and 4 to 1 distort most | [Topology Guides][tg] | End rows two at a time, in one tidy figure. Not tried |
| Put poles where they show least; avoid six or more | [Learning wiki][mvl] | Put them in dark, dense areas or at zone edges. Not tried |
| One pole cannot be removed or moved alone; a pair can be moved together | [Peng et al. 2011][peng] | Merging triangles only changes a spot's kind, as we found |
| A pair of three and five cancels only with another irregular point involved | [Peng et al. 2011][peng] | Two row ends facing each other could cancel |
| Pairs can be moved any distance along strips of cells | [Feng et al. 2021, Q-zip][zip] | The tool for the two ideas above |
| Simplify by collapsing cells, turning sides and smoothing, aiming at even sides and diagonals rather than at regular points | [Tarini et al. 2010][tarini] | Close to our relaxing |
| A solver adds pairs of three and five to reach a wanted size change | [Couplet et al.][odeco] | Size changes cost irregular spots |
| No irregular spots are needed inside when size changes at a constant rate (triangle meshes) | [GRAPP 2021][grapp] | The same holds for squares if sizes and directions fit together, see below |
| Knots are only as good as their mesh. Unroll the surface onto a plane, tile that with one regular pattern, and accept seams where the tiling meets itself | [Kaplan, Praun and Cohen 2004][kpc] | Supports sizes that follow the flow: a zone without irregular spots is exactly such an unrolling. A whole zone as one tiling would ignore tone and most of the outline. Its other idea, repeating tiles with their own breaks, is untried here |

## What caused ours

Not the shading. With one cell size per zone there were as many: 190 against 203 on the face.

The cause is turning. Rows that fan out round a bend must grow wider, or extra rows must start in between. A square lattice bends without that only if size rises *across* the rows as fast as direction changes *along* them, which makes it a conformal map. We fixed size and direction separately, so they disagreed nearly everywhere.

`fitSizes` in `flow.ts` now finds sizes that suit the turning, pulled back to the tone over a chosen distance (*Follow the flow*).

![No drift, 10 cells, 30 cells](./topology-drift.webp)

| Three-sided spots, with shading | Off | 10 cells | 30 cells |
| --- | --- | --- | --- |
| Face | 203 | 142 | 113 |
| Cat | 100 | 96 | 85 |
| Wave | 92 | 88 | 92 |

It helps where zones are large. Small zones are ruled by their outlines, and the wave does not gain in number, only per cell (10.6 to 9.5 per 100). The price is tone: at 30 the brow loses much of its dark patch. Sizes drift at most 1.6 times either way.

## Moving row ends

![Before, after](./topology-ends.webp)

In these meshes a row ends at a point with three sides that sits on a side of a five-sided cell. `rowEnds.ts` moves it one cell at a time: draw a line from the point across the cell to extend the row, or erase the line that leads to it to shorten the row. The end is gone when it gets to the outline or meets another one. No strips of cells have to be edited, unlike in Q-zip, because cells with five sides are allowed.

Every end is tried in both directions and the best move kept. A move pays for its length, for rows drawn where cells are already narrow, and for rows erased where they are already big. Without those last two the count was about 10% lower still, but rows piled up in places. Spots cost more where cells are big, so remaining ends drift to dense areas.

| Three-sided spots | At first | With sizes that follow the flow | And row ends moved |
| --- | --- | --- | --- |
| Face | 203 | 142 | 65 |
| Cat | 100 | 96 | 58 |
| Wave | 92 | 88 | 48 |
| Portrait | 63 | 42 | 22 |

Neighbouring cells differ in area about as much as before the moves. Sizes that follow the flow do cost evenness, though: 10% against 7% on the face, 21% against 10% on the cat.

## Not done

- **Sideways moves.** An end can only move along its own row, so two ends that nearly face each other cannot meet.
- **Ending rows two at a time**, the figure modellers prefer.
- **Simpler outlines**: each corner of a zone asks for irregular spots.

[mvl]: https://michael-vl.github.io/learning-wiki/blender/topology/
[tg]: https://topologyguides.com/loop-reduction
[peng]: https://web.engr.oregonstate.edu/~zhange/images/ConnectivityEditingForQuadrilateralMeshes.pdf
[zip]: https://geometry.caltech.edu/pubs/FTD21.pdf
[tarini]: https://vcg.isti.cnr.it/Publications/2010/TPCPP10
[odeco]: https://arxiv.org/pdf/2604.03889
[grapp]: https://www.scitepress.org/Papers/2021/102592/102592.pdf
[kpc]: http://www.matt-kaplan.com/npr/remesh/Remesh.pdf
