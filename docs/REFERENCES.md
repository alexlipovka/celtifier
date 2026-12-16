# References

Every entry says where its details come from:

- **K&C**: the reference list of Kaplan & Cohen 2003, by its number there.
- **M&A**: the reference list or the text of Mercat & Artigue 2021.
- **Tutorial**: named or linked in Mercat's tutorial.
- **Research notes**: opened and linked during the project's own research on image dithering. Those notes are not published.
- **Catalogue**: not in any of the above. Publication details checked against Crossref, a library catalogue or another bibliography.

## Primary sources

These were read in full, and they shaped the algorithms directly.

| Source | Used for |
| --- | --- |
| **Matthew Kaplan and Elaine Cohen** (University of Utah), "Computer Generated Celtic Design", *Eurographics Symposium on Rendering 2003*, eds. Per Christensen and Daniel Cohen-Or | Thread construction, breakpoint types, Hermite curve directions, tangent smoothing, interlaced borders, cat's-ear corners, terminus and escape connections, stroke input for sketching |
| **Christian Mercat**, *Entrelacs celtes : LE tutoriel*, [entrelacs.net](http://www.entrelacs.net/), last updated 20 December 2019 | The graph method itself, the labyrinth picture, the local over/under rule, capsules and doors, balanced graphs, straight ("Arabic") strands, tangles with free ends, the lattice and frieze motifs |
| **Christian Mercat**, *Learn to draw Celtic Knotwork* (poster, English and French), entrelacs.net | A short form of the tutorial |
| **Christian Mercat and Michèle Artigue**, "Arts and Mathematics: Knots and Links", *14th International Congress on Mathematical Education (ICME-14)*, Shanghai, July 2021. HAL [`hal-03615299`](https://hal.science/hal-03615299v1). Also published as a [Klein vignette](https://blog.kleinproject.org/art-and-mathematics-knots-and-links/) | Signed planar graphs, duality, Reidemeister moves on graphs, the Kauffman bracket as a sum over walls and cuts, the prime knot table, the braid frieze |

Two earlier papers by Mercat stand behind these. They were not read for this project.

| Source | From | Note |
| --- | --- | --- |
| **C. Mercat**, "Les entrelacs des enluminures celtes", *Dossier Pour La Science* No. 15, 1997 | K&C [16] | The paper Kaplan & Cohen cite for "the Mercat algorithm" |
| **C. Mercat**, article in *L'Ouvert* No. 84, IREM de Strasbourg ([PDF](https://mathinfo.unistra.fr/fileadmin/upload/IREM/Publications/L_Ouvert/n084/o_84_1-22.pdf)) | Tutorial | The article the tutorial says it grew from. Its title is not given there |
| **C. Mercat**, "De beaux entrelacs", in A. Alvarez (ed.), *Destination Géométrie et Topologie avec Thurston*, Le Pommier, 2013, pp. 15–26 | M&A [5] | Also on [Images des Mathématiques](http://images.math.cnrs.fr/de-beaux-entrelacs/) |

## Celtic knotwork: construction by hand

| Source | From | Relevance |
| --- | --- | --- |
| **George Bain**, *Celtic Art: The Methods of Construction*, William MacLellan, Glasgow, 1951 | K&C [1] | Rediscovered the construction methods; the classic manual |
| **Iain Bain**, *Celtic Knotwork*, Sterling Publishing | K&C [2] | Simplified his father's method to a grid with breaklines. K&C give the year as 1966, but the first edition is Constable, 1986 |
| **Aidan Meehan**, *Celtic Design: A Beginner's Manual*, Thames and Hudson, 1991 | K&C [11] | Extends Iain Bain's method. Mercat's tutorial recommends Meehan's books for the techniques it does not cover |
| **Aidan Meehan**, *Celtic Design: Knotwork: The Secret Method of the Scribes*, Thames and Hudson, 1991 | K&C [12] | |
| **Aidan Meehan**, *Celtic Design: Illuminated Letters*, Thames and Hudson, 1992 | K&C [13] | |
| **Aidan Meehan**, *Celtic Borders*, Thames and Hudson, 1999 | K&C [14] | The source K&C lean on most for border and encapsulation patterns |
| **A. Sloss**, *How to Draw Celtic Knotwork: A Practical Handbook*, Brockhampton Press, 1995 | K&C [19] | |
| **J. Romilly Allen**, *Celtic Art in Pagan and Christian Times*, Methuen, London, 1904 ([Project Gutenberg](https://www.gutenberg.org/ebooks/76733)) | Catalogue | Early analysis of knotwork as plaits modified by breaks |
| **Peter R. Cromwell**, "Celtic Knotwork: Mathematical Art", *The Mathematical Intelligencer* 15(1), 1993, pp. 36–47 ([DOI](https://doi.org/10.1007/BF03025256)) | Catalogue | Knotwork friezes and their symmetry |

## Celtic knotwork: computer methods

| Source | From | Relevance |
| --- | --- | --- |
| **Andrew Glassner**, "Andrew Glassner's Notebook: Celtic Knotwork, Part 1", *IEEE Computer Graphics and Applications*, September/October 1999, pp. 78–84 | K&C [7] | Threads computed with Iain Bain's grid method, on deformable grids |
| **Andrew Glassner**, "Andrew Glassner's Notebook: Celtic Knotwork, Part 2", *IEEE Computer Graphics and Applications*, November/December 1999, pp. 82–86 | K&C [6] | K&C print the page range of Part 1; Part 2 is on pp. 82–86 ([DOI](https://doi.org/10.1109/38.799751)) |
| **Andrew Glassner**, *Andrew Glassner's Other Notebook*, AK Peters, 2002 | K&C [5] | Collects the columns. A third part, on knots in three dimensions, appeared in the magazine in January/February 2000, pp. 70–75 ([DOI](https://doi.org/10.1109/MCG.2000.6111418)) |
| **Cameron Browne**, "Font Decoration by Automatic Mesh Fitting", *Proceedings of EP/RIDT '98*, 1998, pp. 23–43 | K&C [3] | Filling letter outlines with a mesh and laying knotwork on it |
| **Cameron Browne**, US patent [6,542,157](https://patents.google.com/patent/US6542157) | Research notes | The same idea; prior art for the Image generator |
| **Robert Scharein**, *Interactive Topological Drawing*, PhD thesis, University of British Columbia, 1998 | K&C [18] | KnotPlot; relaxation and display of mathematical knots |
| **Michael T. Wong, Douglas E. Zongker and David H. Salesin**, "Computer-Generated Floral Ornament", *Proceedings of SIGGRAPH 98*, pp. 423–432 | K&C [17] | Procedural ornament in general. K&C print the third author as "D. S." |
| **Elaine Cohen, Richard F. Riesenfeld and Gershon Elber**, *Geometric Modeling with Splines*, AK Peters, 2001 | K&C [4] | Spline background for K&C's curve smoothing. K&C print the third author as "G. E." |

Programs named in the papers: Steven Abbott's Knots3D (K&C [0], Tutorial), R. Godfrey's Celtic Knots Designer (K&C [8]), T. Guionnet's *Les nœuds celtiques* (K&C [9], Tutorial), Mercat's own Celtic knots program (K&C [15]), [KnotPlot](http://knotplot.com/), KnotScape, and Géraud Bousquet's KnotsBag (Tutorial). The tutorial also points to Craig S. Kaplan's Taprats for Islamic star patterns.

## Knot theory

Mercat & Artigue name the people and dates in their text. They cite only the books below.

| Source | From | Relevance |
| --- | --- | --- |
| **Louis H. Kauffman**, *Knots and Physics*, 4th ed., World Scientific, Singapore, 2013 | M&A [2] | The bracket and the state sum the Topology panel evaluates |
| **Dale Rolfsen**, *Knots and Links*, 2nd printing with corrections, Publish or Perish, Houston, 1990 | M&A [8] | The knot table and its notation, used for knot names. First published 1976 |
| **Alexei Sossinsky**, *Knots: Origins of a Mathematical Theory* (*Nœuds*), Éditions du Seuil, Paris, 1999 | M&A [9] | History and a general introduction |
| **Jean-Pierre Petit**, *Topo the World*, The Adventures of Archibald Higgins, Belin, 1981 | M&A [6] | A comic-book introduction to topology |
| **Lisa Piccirillo**, "How you too can solve 50+ year old problems", Talks at Google | M&A [7] | The Conway knot is not slice, proved in 2020 |

Results the text attributes without a citation:

| Result | As stated in M&A |
| --- | --- |
| Knot tables and the idea of prime knots | William Thomson (Lord Kelvin) and Peter Guthrie Tait |
| Tait graph | "The planar graph with signed edges of a regular projection is called its Tait graph" (Tutorial) |
| Linking number | Carl Friedrich Gauss |
| Checkerboard colouring | Follows from Jordan's theorem |
| The three moves | Briggs and Reidemeister, "in the twenties" |
| Alexander polynomial | James Waddell Alexander, 1923 |
| Conway's skein form | John Horton Conway, 1969 |
| Jones polynomial | Vaughan Jones, 1984 |
| Kauffman bracket | Louis Kauffman, 1987 |
| HOMFLY-PT polynomial | Hoste, Ocneanu, Millett, Freyd, Lickorish, Yetter; Przytycki and Traczyk |
| *Dessins d'enfants* | Alexander Grothendieck |

The original papers, for readers who want them, with details from Crossref:

- P. G. Tait, "On Knots", *Transactions of the Royal Society of Edinburgh* 28(1), 1877, pp. 145–190 ([DOI](https://doi.org/10.1017/S0080456800090633)).
- K. Reidemeister, "Elementare Begründung der Knotentheorie", *Abhandlungen aus dem Mathematischen Seminar der Universität Hamburg* 5, 1927, pp. 24–32 ([DOI](https://doi.org/10.1007/BF02952507)).
- J. W. Alexander, "Topological Invariants of Knots and Links", *Transactions of the AMS* 30(2), 1928, pp. 275–306 ([DOI](https://doi.org/10.1090/S0002-9947-1928-1501429-1)).
- V. F. R. Jones, "A polynomial invariant for knots via von Neumann algebras", *Bulletin of the AMS* 12(1), 1985, pp. 103–111 ([DOI](https://doi.org/10.1090/S0273-0979-1985-15304-2)).
- L. H. Kauffman, "State models and the Jones polynomial", *Topology* 26(3), 1987, pp. 395–407 ([DOI](https://doi.org/10.1016/0040-9383%2887%2990009-7)).
- L. Piccirillo, "The Conway knot is not slice", *Annals of Mathematics* 191(2), 2020, pp. 581–591 ([DOI](https://doi.org/10.4007/annals.2020.191.2.5)).

## Geometry and meshes

None of these are cited in the papers above.

| Source | From | Relevance |
| --- | --- | --- |
| **Edwin Catmull and James Clark**, "Recursively generated B-spline surfaces on arbitrary topological meshes", *Computer-Aided Design* 10(6), 1978, pp. 350–355 ([DOI](https://doi.org/10.1016/0010-4485%2878%2990110-0)) | Catalogue | Subdivision |
| **Steven A. Coons**, "Surfaces for Computer-Aided Design of Space Forms", MIT, 1967 ([DOI](https://doi.org/10.21236/AD0663504)) | Catalogue | The Coons Patch generator |
| **Angus Johnson**, Clipper2 polygon clipping and offsetting library; `clipper2-ts` port | Library in use | Fabrication outlines |
| `delaunator` (Mapbox) | Library in use | Delaunay triangulation for the Image generator's Dots and Stipple styles |
| `three.js` | Library in use | The 3D view and GLB export |

## Dithering and stippling

Used by the Image generator. The original 1976 Floyd–Steinberg paper was not obtained; kernels were taken from later papers.

| Source | From | Relevance |
| --- | --- | --- |
| **Victor Ostromoukhov**, "A Simple and Efficient Error-Diffusion Algorithm", *SIGGRAPH 2001* ([PDF](https://perso.liris.cnrs.fr/victor.ostromoukhov/publications/pdf/SIGGRAPH01_varcoeffED.pdf)) | Research notes | Floyd–Steinberg's known artifacts and serpentine scanning |
| **Qiang Du, Vance Faber and Max Gunzburger**, "Centroidal Voronoi Tessellations: Applications and Algorithms", *SIAM Review* ([PDF](https://people.sc.fsu.edu/~mgunzburger/files_papers/gunzburger-cvt-siamreview.pdf)) | Research notes | The relaxation behind the Stipple style |
| **Yongyi Yang, Miles Wernick and Jovan Brankov**, 2003 ([abstract](https://manuscript.isc.ac/Inventory/49/756416.htm)) | Research notes | Dither dots as mesh vertices with Delaunay triangulation |
| **Jie Xu and Craig S. Kaplan**, "Image-Guided Maze Construction", *SIGGRAPH 2007* ([PDF](https://cgl.uwaterloo.ca/jiexu/paper/xu_siggraph07.pdf)) | Research notes | A related problem with the same density limit |
| **Robert W. Floyd and Louis Steinberg**, "An adaptive algorithm for spatial greyscale", *Proceedings of the SID* 17(2), 1976, pp. 75–77 | Catalogue | Error diffusion, used by the Rings and Dots styles |
| **Stuart P. Lloyd**, "Least squares quantization in PCM", *IEEE Transactions on Information Theory* 28(2), 1982, pp. 129–137 ([DOI](https://doi.org/10.1109/TIT.1982.1056489)) | Catalogue | Lloyd relaxation |
| **Adrian Secord**, "Weighted Voronoi Stippling", *NPAR 2002*, pp. 37–43 ([DOI](https://doi.org/10.1145/508530.508537)) | Catalogue | Weighted stippling |
