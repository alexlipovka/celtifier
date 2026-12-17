# Image to knot: experiments (2026-12-17)

Looks for ways to make knots from pictures beyond the Image generator's Rings, Dots and Stipple. The outcome is under *Chosen*. It became the **Zones** style of the Image generator, whose code is in `src/core/generators/zones/` and `src/editor/zones/`.

What is left here is the code of the methods that the app did not take (`run.ts`), and the notes and measurements of all of them. The sections from *Zones from thresholds* on describe code that has moved to the app or was dropped; the scripts and the playground they name are in this folder's git history. *Since the move* lists what the app does differently.

![Contact sheet](./contact-sheet.webp)

```sh
bun run.ts [all|image,image] [method-prefix,...]   # needs ImageMagick and rsvg-convert; photos go in img/
```

`img/` needs `pearl.jpg`, `wave.jpg` and `cat.jpg` (Wikimedia Commons: *Meisje met de parel*, *Tsunami by hokusai 19th century*, *Cat November 2010-1a*, 960 px wide) and `face.jpg` (`pearl.jpg` cropped to 480x520+250+170). The cat photo is by [Alvesgaspar](https://commons.wikimedia.org/wiki/File:Cat_November_2010-1a.jpg), [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0); sheets that show it or knots made from it are under the same licence. Each run writes an SVG, a PNG and a project JSON to `out/`; the JSON opens in the studio.

## Methods

| | Method | How |
| --- | --- | --- |
| 1 | Dots as crossings (`crossings.ts`) | Delaunay over the dots; remove edges until each dot has four; two-colour the regions; dark regions become mesh vertices, light ones faces, dots edges |
| 2 | Lines as the knot (`lineMeshes.ts`) | Extracted lines become strokes for `encloseSketch` |
| 3 | Grid snapped to lines | Grid vertices near a line move onto it, the edges along it become walls, the rest relaxes |
| 4 | Mosaic | Points relaxed with a square distance turned along the picture's structure (the idea of Hausner 2001, from memory, not re-read), with points on the lines fixed, then joined into quads |
| 5 | Width halftone (`paintWidths`) | Each crossing gets the ribbon width that matches the ink there. Combines with any mesh |

## Results

Tone match is the correlation between source and render, both blurred by about one cell. Room is the widest ribbon that fits divided by the one drawn, so below 1 something touches at the worst spot. Both over five images.

| Method | Mean tone match | Room, worst to best | Slowest, ms |
| --- | --- | --- | --- |
| Stipple as today, about the same number of crossings | 0.958 | 0 | 555 |
| The same mesh idea, width halftone | 0.970 | 0 | 573 |
| 1. Dots as crossings, stippled | 0.967 | 0 | 1186 |
| 1. Dots as crossings, Floyd-Steinberg | 0.924 | 0 to 0.15 | 5202 |
| 1b. Even dots, width halftone | 0.981 | 0 | 2136 |
| 2. Lines as the knot | not meaningful | 1.28 to 2.69 | 97 |
| 3. Snapped grid, walls only | 0.889 | 0 to 0.53 | 78 |
| 3b. Snapped grid, width halftone | 0.982 | 0 to 0.55 | 83 |
| 4. Mosaic, width halftone | 0.966 | 0.06 to 0.57 | 2522 |
| 5. Plain grid, width halftone | 0.979 | 1.05 to 1.28 | 103 |

- **Width carries tone better than density.** It also keeps the weave regular, and works at a fixed cell count.
- **Dots as crossings works.** On the sphere, portrait and cat 94 to 98% of stippled dots became crossings; 85% on the wave and 58% on the fish, whose shapes are only a few dots wide. The weave is squarer than the triangle-based Stipple, but the tone gain is small. Floyd-Steinberg dots are worse: rows of dots on a thin or ragged outline leave no four-ended graph.
- **Walls alone do not show the lines.** They need a change of width across them, or bold ribbons along them (3c).
- **Lines as the knot is clean** on line art. On photos it is only as good as the line extraction, which picks up background branches and misses facial features.
- **Mosaic has the most hand-drawn look**, but breaks up on shapes thinner than about two cells.
- **Pinches are the main defect** of every irregular mesh, today's Stipple included. Screen and SVG output tolerate them; cutting and 3D may not.

## Zones from thresholds

![Zones](./zones-sheet.webp)

```sh
bun runZones.ts find|weave [image,image]
```

`zones.ts` evens out texture without blurring edges (bilateral filter), labels every pixel, rounds ragged borders, absorbs zones under 5 cells and traces the outlines between zones. Outlines are either closed or end at a junction or the picture's edge, unlike the gradient lines above.

| Labels from | Verdict |
| --- | --- |
| Three tone steps (multi-level Otsu) | Cleanest silhouettes and shadow shapes; 9 to 16 zones |
| Five tone steps | Adds the planes of a face; splits flat backgrounds too |
| Local shadow (darker or lighter than the surroundings) | Rejected: draws a halo around the subject, alone or on top of tone steps |
| Colour clusters (k-means in Lab) | Separates things tone cannot, such as turban from forehead and foam from sky; most fragments |

| Woven as | Verdict |
| --- | --- |
| Outlines as knot | The only one free of pinches (room 1.05 or more). Best with three tone steps; crowded with more |
| Grid panels | Walls between zones and one width per zone: every zone is its own knot. Crisp and graphic. Faces that snapping carries into an undrawn zone are dropped |
| Mosaic panels | Same, with the weave bending along the outlines. Best looking; handles thin zones better than the gradient-line mosaic |
| Mosaic joined | No walls, so strands run through zones. Far fewer loops, softer borders |
| Mosaic shaded | Walls from zones, width from the picture. Closest to the photo, least graphic |

## How the mesh follows the traces

![Close-up](./mesh-closeup.webp)

Every run also writes `*-mesh.svg` and `.png`: traces orange, inner walls red, mesh outline purple, crossing edges blue, knot faded. All pictures: `mesh-sheet.webp`. Means over 12 runs (4 pictures, 3 ways to find zones):

| | Grid panels | Mosaic panels |
| --- | --- | --- |
| Trace within 1/4 cell of a wall or the mesh outline | 93% | 97% |
| Wall length within 1/4 cell of a trace | 95% | 94% |
| Angle between a trace and the mesh edges beside it (random is 22.5°) | 18.3° | 13.0° |
| Corner error from square | 10.5° | 20.3° |
| Faces that are quads | 81% | 66% |

- **Grid:** walls follow the trace but the weave does not turn with it. Where a trace runs diagonally it leaves cut-off triangles, which weave as small tight loops beside the wall.
- **Mosaic:** cells beside a trace line up with it, but the order fades after a row or two, and a third of the faces are triangles. That gives the lively, less even weave.
- **Outlines as knot:** the mesh is a strip of quads centred on the trace, so the rope follows it closely. Gaps are places where a trace ran too near an earlier one. The figures above do not apply to it.

## Rows parallel to the outline, tone by cell size

![Rows](./rows-sheet.webp)
![Close-up](./rows-closeup.webp)

`rows.ts` (method `rows-size`). One ribbon width everywhere; darker zones get smaller cells.

1. Every zone is a separate mesh, set slightly inside its outline. Nothing has to match across a border, so cell sizes are free.
2. The outline is inset row by row with Clipper. The row height is adjusted so a half row is left at the deepest point, which makes a strip of full cells there.
3. Each row takes its points from the row outside it, so cells line up across rows. Points merge where a row gets shorter and are added where gaps open.
4. Delaunay, then triangles pair into quads, then a light smoothing.
5. Narrow zones get smaller cells than their tone asks for, so they keep their shape. This makes some thin light zones too dark.

Means over the same 12 runs:

| | Grid panels | Mosaic panels | Rows |
| --- | --- | --- | --- |
| Trace within 1/4 cell of a wall or the mesh outline | 93% | 97% | 98% |
| Angle to the trace, beside it | 18.3° | 13.0° | 7.9° |
| Angle to the nearest trace, whole mesh | 19.3° | 15.0° | 9.2° |
| Corner error from square | 10.5° | 20.3° | 11.5° |
| Faces that are quads | 81% | 66% | 79% |
| Room, worst to best | 0.03 to 0.67 | 0.01 to 0.53 | 0.28 to 0.62 |
| Faces | 1085 | 956 | 1819 |
| Build time, ms | 37 | 654 | 5033 |

- Triangles collect along the middle line where rows from opposite sides meet, and at sharp corners. They show as a seam in the weave.
- Ribbons still touch at the worst spots, mostly in sharp tips.
- Small slivers of a zone become lone rings.
- The build is slow because distances are found by brute force.

## Flow: a lattice that blends between the outlines

![Close-up](./flow-closeup.webp)
![Flow](./flow-sheet.webp)

`flow.ts` (methods `flow` and `flow-graded`). Rows copy the outline inwards, so they must collide in the middle. Here the outline only sets the weave's direction at the edge. The method is the idea of Jakob et al., *Instant Field-Aligned Meshes* (2015), reduced to the plane and written from memory, not from the paper.

1. Sharp tips are rounded and thin slivers dropped (Clipper opening).
2. A direction field, fixed along the outline, evens out across the zone.
3. A square lattice settles into that field, coarse to fine, with a line held on the outline.
4. Points where samples gather become vertices; Delaunay, then quads. Leftover triangles join a neighbour as a pentagon where that stays round.
5. Every cell is pulled towards a regular shape while outline points slide along the outline.

`flow-graded` also lets cells grow and shrink inside a zone with the picture's tone, 0.8 to 1.5 times.

| Means over 12 runs | Rows | Flow | Flow graded |
| --- | --- | --- | --- |
| Trace within 1/4 cell of the mesh outline | 98% | 95% | 93% |
| Angle to the nearest trace, whole mesh | 9.2° | 9.5° | 10.2° |
| Corner error from square | 11.5° | 8.0° | 9.1° |
| Faces that are quads | 79% | 89% | 86% |
| Room, worst to best | 0.28 to 0.62 | 0.11 to 0.66 | 0 to 0.80 |
| Room, mean | 0.47 | 0.48 | 0.46 |
| Build time, ms | 5033 | 7990 | 7660 |

- The middle seam is gone. What irregular cells remain are spread out, mostly near corners.
- Grading shades a zone softly. Points on the outline are spaced by the local cell size too; without that, rows were squeezed at the edge. Two of 12 runs still have a spot where strands collide.
- Rounding costs a little outline accuracy, at tips and in narrow hooks.

## Chosen: graded flow, with width by tone as a touch-up

![Width variability](./width-sheet.webp)

`playground.ts` puts this on a page with two steps:

```sh
bun playground.ts   # http://localhost:4321
```

*Detail*, 16 to 72 cells along the picture, comes first. Default 32, where motifs read well; the comparisons in this file were made at 56. Fewer cells give a bolder knot and a quicker weave (the face takes 0.8 s at 24 and 2.4 s at 56).

1. **Zones**, previewed as flat greys. Split by tone or colour, quantity (steps), smallest zone, brightness and contrast. Brightness and contrast move the picture's tones across the steps found in the untouched picture; recomputing the steps would cancel them out. Dashed zones stay paper.
2. **Weave**
   - *Space between zones*, 0 to 5 strand widths. Default 0.7.
   - *Shading by cell size*, 0 to 1: one cell size per zone, or cells that follow the tone inside it. Default 1.
   - *Shading smoothness*, 1 to 8 cells: how broad the tone changes are that cells follow. Default 4.
   - *Follow the flow*, 0 to 40 cells: how far cell sizes may drift from the tone to suit the way rows turn. Default 10. See [TOPOLOGY.md](./TOPOLOGY.md).
   - *Tidy row ends*, 0 to 40 cells: how far a row may be drawn on or erased to be rid of its end. Default 15. See [TOPOLOGY.md](./TOPOLOGY.md).
   - *Width variability*, 0 to 1: one ribbon width, or 0.35 times the width in the lightest tones up to 1.35 times in the darkest, as far as the cells leave room. Default 0.

3. **Motifs** for shadows, midtones and highlights, each plain weave by default. See *Motifs* below.

Click a zone to hide it, show it, or merge it into one it touches, with undo. Edits are kept as points deep inside the zones, so they carry over when other settings change, as long as a zone still covers that point.

Changing a zone setting while looking at the knot shows the new zones first, then the knot. Newer settings interrupt a weave at once.

### Motifs

![Motifs](./motif-sheet.webp)

Plain weave crosses everywhere. A motif is a small tile of breaks, walls and straight passes, repeated over a zone (`motifs.ts`). The six tiles were picked by eye from a random search of symmetric ones of 2x2 to 4x4 cells: Braids, Loops, Rings, Chains, Hearts and Medallions.

1. Cells are numbered across and down from neighbour to neighbour, starting in the calmest part of a zone and getting to irregular spots last. The numbering then only breaks up behind those.
2. Of all ways to line the tiles up, the one with the most whole tiles is used. Cells outside whole tiles stay plain weave.
3. Parts of a zone that irregular cells cut off from each other are lined up separately.
4. Breaks that leave a loop with fewer than three crossings are taken back.

- On the face, 75% of cells are in whole tiles of 2x2, 58% for 3x3 and 51% for 4x4, at 24 cells of detail.
- Motifs read well at about 24 to 36 cells. At 56 only Braids and Loops stand out; the others turn into texture.
- Small or narrow zones hold few whole tiles and stay mostly plain.
- Braids and Chains have a direction. It follows the rows, so it can differ from zone to zone.
- Changing a motif leaves the mesh alone and takes 0.1 s.

### Speed

Building the mesh, in seconds, on a machine with 4 threads:

| | Face | Cat | Wave | Sphere |
| --- | --- | --- | --- | --- |
| At first | 21.2 | 9.9 | 6.7 | 23.1 |
| Now | 2.4 | 0.6 | 0.4 | 1.4 |

- Most came from plain loops over flat arrays, and from looking cell sizes up on a grid rather than among the points nearby.
- Zones do not touch, so they are built side by side in workers (`flowPool.ts`). A picture that is mostly one zone, like the face, gains little from that.
- A zone is rebuilt only if something that decides it changed: after hiding a zone, the rest takes 0.07 s.
- Solvers stop once nothing changes any more, and relaxing skips cells that have come to rest.
- Finding zones again takes 0.1 to 0.2 s, as the evened-out picture and its colour groups are kept.

### On the GPU

`gpuFlow.ts` does the heaviest step, settling the lattice, in a WebGPU compute shader. `bun gpuBench.ts` compares it with the CPU in a browser. In Chromium on a GeForce GTX 1050 Mobile and a Core i5-7300HQ, copying included:

| Points | CPU, ms | GPU, ms |
| --- | --- | --- |
| 400 | 3 | 7 |
| 1 600 | 10 | 6 |
| 6 400 | 44 | 8 |
| 25 600 | 150 | 22 |
| 102 400 | 626 | 95 |

It is not wired into the weave:

- **Small gain.** The face's main zone has 27 000 points. There the step takes 0.32 s on the CPU and 0.09 s on the GPU, out of 1.6 s. Moving row ends, joining cells and insetting outlines cannot run on a GPU, so three times as fast for the whole is out of reach.
- **Stopping early did as much.** Fitting sizes took 0.30 s on the CPU and 0.09 s on the GPU for 400 rounds. Stopping once nothing changes took it to 0.10 s on the CPU. Its shader was dropped.
- **Another path to keep.** Points are solved in groups rather than one by one, so a picture weaves a little differently with and without a GPU, and not every browser has WebGPU. On a single grid the GPU also ended slightly less settled (0.26 against 0.19 cells); over all levels of a real zone the two were alike.

It would pay off for zones of 100 000 points or more, which is about twice the cells the app allows in a whole picture.

### Tight spots

Three strands squeeze each other round a triangle, and also round an inner point where only three cells meet. Both cannot be avoided: wherever cell size changes, spots with three sides must pair with spots with five.

- Triangles now merge with a neighbour into cells of up to six sides, over several passes with relaxing in between: from about 7% of cells to 0.5%. Often this leaves a three-sided point instead, which has about 1.7 times the room.
- Cells follow only broad tone changes, so fewer such spots arise.
- Sides at the remaining spots are kept slightly long. Making them much longer gave the best numbers and the worst picture: visible warts with squashed cells round them.

On the face at four steps, spots where strands touch fell from 24 of 308 to 1 of 185 at smoothness 5. Mean room over 12 runs rose from 0.46 to 0.62. The pictures and the table above predate this change.

### Learned from hand edits

Alex moved 28 points of a face by hand, leaving the cells and the outline alone. Each rule below was scored by whether it would move each of those points the way it was moved:

| Rule | Points moved the same way | Mean agreement (1 is the same direction) |
| --- | --- | --- |
| Cells have the area their place asks for | 26 of 28 | 0.74 |
| Openings between strands are equal | 23 | 0.63 |
| Sides are equally long | 20 | 0.32 |
| Crossings are square | 19 | 0.27 |
| Strands bend less | 12 | -0.16 |

The earlier relaxing, towards regular shapes, moved 10 or 11 of the 28 the same way. It now ends with 12 rounds that mainly even out area. Applied to the same starting mesh, these move 23 of the 28 the same way, by 5.2 units on average against 5.9 by hand. All the evidence is from one patch of one picture.

Two limits came from looking at the result: corners stay between 60 and 165 degrees, as pentagons otherwise collapsed into wedges that show as dark dots, and outline points stay put, as thin ropes otherwise broke. Neighbouring cells now differ in area by 7 to 11% on four pictures, from 13 to 20%. Longer sides at three-way points, described above, are gone: equal area does that job.

A first version of the second dial gave each crossing the width that matched the picture's exact coverage. It made large light cells bold and flattened the contrast, so it was replaced by darker means thicker. Alex prefers graded flow, and accepts some touching ribbons.

## Since the move

- Motifs are called *fills* in the app, where a motif is a saved design. Zones split by tone start with 3 steps.
- Transparent parts of a picture never belong to a zone. A picture in one flat tone can be woven.
- Edits by hand are kept as fractions of the picture, so they stay on their zone when the detail changes.
- Cells keep a shortest side, and cells that would lie on another zone are left out. Before that, about 1% of zones had a side close to nothing, where a strand has no room, and a few weaves failed altogether. Over 40 weaves (5 pictures, 4 details, 3 and 5 steps) the ribbon width that clears everything went from 0.80 to 0.90 of the intended one at the median, and from 0.59 to 0.77 at the lower quarter.
- A weave may have at most about 4000 cells, estimated before it starts.

### Cutting and printing

Measured on the face, cat, wave, portrait and sphere at 32 cells of detail:

- Every zone is a piece of its own. Rings, Chains, Hearts and Medallions keep it in one piece. Loops turn it into one ring per 2x2 cells (the face falls into 110 pieces), Braids into strips (19).
- Ribbons touch where they should not in a few places, over at most 0.2% of their area, and not at all after Fit Width.
- All 3D solids are closed. Solids overlap over at most 0.2% of the area, and not at 0.7 times the width.
- The ribbon is 0.21 of a cell, so its width over the picture's longer side is 0.21 divided by the detail: 1.3 mm for 200 mm at 32.

## Limits

- Likeness was judged by eye, by one viewer; the score says nothing about beauty.
- Tone settings and line thresholds were tuned by hand per image.
- Fabrication and 3D export were not tried for the meshes of `run.ts`.
