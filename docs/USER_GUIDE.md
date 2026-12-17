# User guide

This guide covers the studio screen, the tools, and the usual ways of making a knot. For the reasoning behind edges, walls and crossings, see [Knotwork theory](./KNOTWORK_THEORY.md). Unfamiliar words are in the [Glossary](./GLOSSARY.md).

## The idea in one minute

A Celtifier design is a **mesh** of polygon faces. The knot is not drawn by hand. It is solved from the mesh:

1. A strand passes through the midpoint of every interior edge.
2. Each interior edge has a **state** that says what the two strands do there.
3. Every boundary edge is a wall, so strands always turn back at the outline.

![The three edge states on a two-face mesh](./images/edge-states.webp)

| State | Overlay colour | What strands do |
| --- | --- | --- |
| **Cross** | Thin grey line | Cross each other, one over and one under |
| **Wall** | Orange line | Turn back; nothing passes the edge |
| **Straight** | Blue dashed line | Pass the edge side by side, without crossing |

Everything else, such as ribbon width, corner shapes, colours and 3D height, is styling on top of that solved knot.

## The screen

![Breakline tool active, with the mesh overlay on](./images/breakline-mesh.webp)

| Area | Where | What it holds |
| --- | --- | --- |
| **Tool rail** | Left | The nine tools. Hover one to see its shortcut key |
| **Mode pill** | Beside the tool rail | The active tool's modes and brush settings |
| **Action bar** | Top right | 2D / 3D switch, undo, redo, Export, and the `⋯` menu with Save, Load, Stamp, Clear, Reset and Help |
| **View bar** | Bottom left | **View** with snapping, overlays and theme, then Fit and the zoom |
| **Inspector** | Right | Three tabs: **Design**, **Style** and **Info** |
| **Status pill** | Bottom centre | The knot's name or crossing count, and a hint for the current tool |
| **Canvas** | Everything else | The knot, with the mesh overlay and grid on top |

Things worth knowing:

- The inspector collapses with its chevron. The design refits to the free space, unless you have panned or zoomed.
- On a phone, the tools sit along the bottom edge with the inspector's tabs below them. Tap a tab to open it as a sheet, and the chevron to get the tools back. There is no Pan tool, as two fingers pan. Fit is in the action bar, and the view options are in its `⋯` menu.
- The inspector remembers its tab, and which of its sections you collapsed.
- The status pill says what the current tool expects. On a phone it clears after a few seconds. Warnings appear above it and can be dismissed.
- The project and your preferences save themselves in the browser. **Clear** empties the canvas and can be undone. **Reset workspace** brings back the starting pattern and forgets the undo history.
- Undo and redo cover every change to the project. They do not cover the view, the theme or the motif library.

### Navigating

| Action | Mouse and keyboard | Touch |
| --- | --- | --- |
| Pan | Pan tool (`H`), or hold `Space` and drag | Two fingers |
| Zoom | Scroll wheel | Pinch |
| Fit the design to the view | `F` or **Fit** | **Fit** |
| Undo / redo | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` | Two-finger tap / three-finger tap |
| Mesh overlay on or off, for the layer you are editing | `M` | The mesh button beside the layer, or **View** |
| Grid on or off | `G` | **View**, or `⋯` on a phone |

After you use a pen on the canvas, the pen edits and fingers only navigate, so a resting palm is ignored. Turn on **Finger drawing** beside the tool rail to edit with fingers again.

## Four ways to start

### 1. Generate a mesh

Open **Generate** in the inspector, pick a pattern, set its numbers and press **Generate**. That replaces what is on the canvas. **Add** places the pattern as a stamp instead: move, rotate or scale it beside your design, or onto its edge to weld it, then apply.

![The eight generators](./images/generators.webp)

| Pattern | What it makes | Main controls |
| --- | --- | --- |
| Matrix | A rectangular grid of quads | Rows, Cols, Width, Height |
| Polar Ring | Rings of quads around a centre | Rings, Sectors, Inner R, Outer R |
| Perspective | A grid that narrows toward the top | Rows, Cols, Width, Height, Top Scale |
| Hexagonal | A honeycomb | Rows, Cols, Radius |
| Triangular | A triangle lattice | Rows, Cols, Side |
| Prime Knot | A mesh that solves to a named knot: the Hopf link and the 14 prime knots up to 7 crossings | Knot, Size |
| Braid Frieze | A strip of braid, with walls placed on a repeating pattern | Preset, Rows, Bays, Cell R, Period, Offset |
| Coons Patch | A grid stretched between four editable curves | Rows, Cols, Preset (Rectangle, Arch, Wave, Lens, Banner) |
| Image | A mesh that is denser where a picture is darker | Style (Rings, Dots, Stipple, Zones), Width, Height, Detail, Invert |

Coons Patch opens a staging step where you drag the boundary curves before applying. Image generates over an image layer: pick one under **Image layer**, or add a picture, which becomes a new image layer under the knot. The mesh follows the layer's position, size and rotation, so move or resize the layer and generate again. It updates live as you change its controls.

#### Zones

The **Zones** style of Image splits the picture into areas of similar tone and weaves each one as a knot of its own. Rows follow the outline of their zone, and cells get smaller where the picture is darker. The lightest areas and transparent parts stay empty.

![Zones woven over a painting, with Loops in the dark ones](./images/image-zones.webp)

Dark areas are what gets woven. For a light subject on a dark background, such as this portrait, turn on **Invert**.

The small picture in the panel shows the zones, as dark as they will be woven. It follows a slider while you drag it; the knot itself is woven when you let go. That takes a second or two, and you can keep working meanwhile. Editing the knot stops the weave.

| Control | Effect |
| --- | --- |
| Split By | **Tone** finds steps from dark to light, **Colour** finds groups of similar colour |
| Steps | Number of tones or colours. Fewer give bigger zones |
| Detail | More cells follow small shapes better. Zones narrower than a cell cannot be woven, so thin lines need more. A knot can have about 4000 cells; above that the panel asks for less Detail |
| Brightness, Contrast | Move the limits between the zones |
| Background Cutoff | Leaves out zones lighter than this |

**Edit Zones…** lets you change the zones by hand. They appear over the picture: tinted ones are woven, dashed ones stay empty. Click them on the canvas or in the small picture.

![Editing zones: the one under the pointer is highlighted](./images/edit-zones.webp)

| Action | Mouse and keyboard | Touch |
| --- | --- | --- |
| Hide a zone, or show it | Click it | Tap it |
| Merge two zones | `M`, click a zone, then a highlighted one to merge it into | **Merge**, then tap both |
| Take back the last edit | `Ctrl+Z` or Backspace | **Undo** |
| Weave the knot with the edits | `Enter` or **Done** | **Done** |
| Leave without changes | `Esc` or **Cancel** | **Cancel** |

**Clear All** drops every edit, also earlier ones. Edits are saved with the project as places on the picture, so they stay when you change the other settings; if the zones shift a lot, an edit applies to whatever zone is at its place then. Another picture starts without edits.

**Fill** repeats a small design over the zones, chosen separately for the dark, middle and light ones. *Plain Weave* leaves them as they are. A menu says *None here* when the picture has no zones of that tone, as is usual for the middle ones at 3 steps.

![The six fills](./images/zone-fills.webp)

A fill is made of Wall and Straight edges, so you can change it by hand with the Breakline tool afterwards; the next change in the panel replaces such edits. Cells where the rows do not line up stay plain weave. Fills need room: they show best in big zones, with few steps and a Detail of about 24 to 36, and Medallions need the most.

Under **Advanced**:

| Control | Effect |
| --- | --- |
| Smallest Zone | Zones with fewer cells join a neighbour |
| Zone Spacing | Space between zones, in ribbon widths |
| Shading | How much cells inside a zone shrink where the picture is darker. At 0% each zone has one cell size |
| Smoothness | How broad a change of tone must be for cells to follow it. Lower shows more of the picture, with more irregular cells |
| Flow | How far cell sizes may stray from the tone so that rows bend smoothly |
| Tidy Ends | How far a row may be extended or cut back so that it does not end inside a zone |
| Vary Width | Makes ribbons thinner in light tones and thicker in dark ones |

#### Cutting and printing zones

- Every zone is a separate piece. For cutting, glue them to a backing sheet. For 3D, add a **Rectangle** or **Circle** baseplate, or **Silhouette** with a Margin of about 20, which joins zones that lie side by side but not ones with empty picture between them.
- *Loops* turns a zone into many loose rings and *Braids* into strips. *Plain Weave*, *Rings*, *Chains*, *Hearts* and *Medallions* keep it in one piece.
- Press **Fit Width** first, so that ribbons do not fuse where they come close.
- The ribbon gets thin: its width is about 0.21 ÷ Detail of the picture's longer side, so 1.3 mm on a 200 mm piece at 32. For a thicker one, lower Detail or make the piece bigger.
- For 3D, raise **Thickness** and **Weave Height**. They are measured like the Width and Height of the picture, so at the usual 2600 the starting 6 makes a 100 mm print under 1 mm thick.

### 2. Sketch a graph

The **Sketch** tool (`S`) works the other way round. You draw the *graph* and each straight stroke becomes one crossing. This is how Celtic knots are taught on paper: three strokes in a triangle make a trefoil.

![A triangle sketched with three Line strokes becomes a trefoil](./images/sketch-trefoil.webp)

- **Freehand** follows your stroke, **Line** draws straight strokes, **Erase** removes them.
- A freehand stroke that bends gets a crossing at every cell it passes through, so nothing on it starts out as Straight.
- Strokes split where they cross. Ends join nearby junctions, and small overshoots are dropped.
- The knot updates after every stroke. Celtifier builds the surrounding mesh for you.
- Breakline, Strand width and Flip edits on sketched edges are kept as you draw more.
- Sketching adds to what is on the canvas: a mesh you built another way stays where it is, and the sketch grows beside it. A stroke that would overlap that mesh is refused, so use **Clear** or Delete Face to make room.
- If you then move the sketch's vertices, change its faces or subdivide, it becomes an ordinary mesh. The next stroke starts a new sketch beside it. Undo brings the old one back.

On a sketched edge, **Wall** means the strands ignore that stroke and **Straight** means they run along it. [Knotwork theory](./KNOTWORK_THEORY.md#2-how-celtifier-represents-it) explains why.

### 3. Draw faces by hand

The **Draw** tool (`D`) adds faces one at a time, as **Quad** or free **Polygon**. Points snap to existing vertices, so new faces share edges with old ones. `Enter` finishes a polygon, `Backspace` takes back the last corner and `Esc` cancels. Faces must be convex.

### 4. Outline a zone

The **Zone** tool (`Z`) fills any outline with a knot whose rows follow it, the way the [Zones](#zones) style does with areas of a picture. To trace a picture, add it as an image layer and make the knot layer active.

![A heart outlined on one side of a mirror axis, with a hole](./images/zone-tool.webp)

1. Click the corners. Click the first one again, or press `Enter`, to close the ring. Corners snap to the grid, vertices, other rings and mirror axes.
2. The knot appears as a preview. Draw more rings if you like: one inside the zone cuts a hole, one inside a hole is an island, and rings that overlap join up.
3. Change the settings in the **Zone** section of the inspector. The preview follows.
4. Press `Enter` or **Apply** to add the knot to the layer, as one undo step.

`Backspace` or `Ctrl+Z` takes back the last corner, and reopens the last ring when there is none. `Esc` drops the open ring, then the whole zone.

| Control | Effect |
| --- | --- |
| Fill | A design to repeat over the zone, as for [picture zones](#zones) |
| Cell Size | Size of the cells, in ribbon widths. Narrow zones get smaller ones |
| Zone Spacing | Space kept to other zones and knots, in ribbon widths. The outline gets half of it |
| Flow | How far cell sizes may stray so that rows bend smoothly |
| Tidy Ends | How far a row may be extended or cut back so that it does not end inside the zone |

- A zone never overlaps the knot that is on the layer already: it is woven around it, as a piece of its own.
- With symmetry on, the rings are copied. The outline is symmetric then, but the weave inside need not be.
- The ribbon **Width** decides how fine the weave is. A zone can have about 4000 cells.

#### Changing a zone

- **Reshape it:** with **Select**, drag one of its square corner handles. The weave bends with the corner, so small changes keep its pattern; once cells would get too distorted, it is woven anew. Corners show while the layer's mesh does.
- **Change its settings or add rings:** with the **Zone** tool, click the zone to open it, then press `Enter` or **Apply**. `Esc` leaves it as it was.

Either way is one undo step, and works after saving and loading too. Weaving a zone anew replaces edits made inside it with other tools, such as Breakline. A zone whose vertices were moved, whose faces were changed or joined to others, or that was subdivided becomes an ordinary mesh and cannot be opened; undo brings it back.

## Tools

| Tool | Key | Modes | Use it to |
| --- | --- | --- | --- |
| Select | `V` | | Move, merge and delete vertices; drag the corners of drawn zones; pin a strand; move the symmetry gizmo |
| Draw | `D` | Quad, Polygon | Add faces |
| Zone | `Z` | | Outline an area and fill it with a knot, or open such a zone to change it |
| Sketch | `S` | Freehand, Line, Erase | Draw a graph whose strokes become crossings |
| Breakline | `B` | Toggle, Wall, Cross, Straight, Flip | Set edge states, or flip which strand goes over |
| Strand | `T` | Width, Cut, Link | Paint strand widths; cut a strand at the boundary; link two boundary edges |
| Shape | `C` | Bend, Corner, Adjust | Paint how strands turn back at a wall edge or at a vertex, or drag the point where they turn |
| Delete Face | `X` | | Remove faces |
| Extrude | `E` | Lock to normal | Pull new faces out of a boundary edge |
| Pan | `H` | | Move the view |

### Select

- Drag a vertex to move it. Dropping it onto another vertex merges them, and dropping it onto the other end of an edge collapses that edge.
- Click a vertex to select it, or drag a box over empty space to select several, then drag any one of them to move them all. `Shift` adds a box or toggles one vertex. `Esc` or a click on empty space deselects.
- `Delete` removes the faces whose corners are all selected, and removes each other selected vertex: the faces around it merge into one, or are removed when they cannot merge into a strictly convex face.
- Click a strand to pin it, which shows its colour swatch in the inspector.
- With symmetry on, drag the symmetry gizmo to move it.

### Breakline

This is the main design tool. Click an interior edge, or drag across several.

- **Toggle** switches an edge between wall and cross.
- **Wall**, **Cross** and **Straight** paint that state.
- **Flip** swaps over and under at one crossing. In the Tait Graph overlay a flipped crossing's edge is dashed and takes a second colour. Flipping is how you make non-alternating knots.

### Strand

- **Width** paints how wide a strand is where it passes an edge, from 0.25× to 3× the ribbon Width. Drag along a strand to paint a run of it, or `Shift`-click to paint the whole strand. The two strands at a crossing have separate widths. Painting at 1× clears the override.
- **Cut** severs the strand that turns back at a boundary edge, leaving two free ends. Click again to rejoin.
- **Link** joins two boundary edges with a pair of parallel ribbons. Click one edge, then the other. The edges may be on separate pieces. `Esc` drops the first pick, and clicking a linked edge unlinks it. A link that would run over a face or another link is refused.

### Shape

A strand turns back in two kinds of place, and each has its own style:

- A **Bend** is the turn along a single wall edge.
- A **Corner** is the turn at a vertex where two walls meet.

Set either for the whole project in **Bends & Corners**, or paint individual ones with the Shape tool. The **Default** brush clears a painted override. **Reset shapes** in that section clears every painted style and puts every moved turn back; it is there whenever there is something to clear.

![Bend styles](./images/bend-styles.webp)

![Corner styles](./images/corner-styles.webp)

**Cat's Ear** sharpens only the outer outline of the ribbon. **Ear Reach** sets how far its tip reaches toward the vertex.

**Adjust** moves where a strand turns. It puts a handle on every turn at an uncut wall or boundary edge: an interior wall has one on each side, a boundary edge has one. The handle is the point the strand passes through, the top of a Round or Arc turn or the tip of a Sharp, Pike or Pinched one, and it carries the symbol of its Bend style. It is hollow while the turn is at its rest position and filled once you have moved it.

- Drag a handle to move its turn. The ribbon follows, and the Bend style still shapes the turn around the handle. The mesh and the over/under weave do not change.
- A turn stays inside its own face. On a boundary edge it can also go outward, by up to one edge length. At the limit the handle stops and follows the pointer along it. Nothing stops a turn from overlapping other strands; that is up to you.
- The handle snaps to the line straight out from the middle of the edge, and to the turn's rest position. Hold `Shift`, or put a second finger down, to turn snapping off. A drag that ends on the rest position puts the turn back.
- `Esc` cancels a drag. Double-click or double-tap a handle to put its turn back.
- With symmetry on, matching turns move and reset together, and a turn that mirrors onto itself stays on the axis.

A moved turn stays where you put it when you change the ribbon width or its Bend style, and it follows its edge when the mesh is moved, rotated or scaled. Painting **Default** clears the style but not the position. A moved turn is cleared when its wall becomes a crossing or straight, when its edge is cut, when the mesh is subdivided, and by the next Sketch stroke. Stamping, welding, motifs and vertex merges keep it.

## View options

**View**, at the bottom left, holds Vertex Snap and its radius, Grid Snap and its spacing, the Mesh Overlay, Grid and Fabrication Outlines toggles, and the theme. They change the editor, not the design. The 3D view has only the theme.

## The inspector

| Tab | Sections |
| --- | --- |
| **Design** | Layers, Generate, Motifs, Symmetry, Mesh, and Stamp while you place one |
| **Style** | Ribbon, Bends & Corners, Appearance, and 3D Extrusion in the 3D view |
| **Info** | Topology |

Picking the Shape tool or the 3D view opens **Style**, and placing a stamp opens **Design**.

### Layers

A design is a stack of layers, listed top first. There are two kinds:

- A **knot layer** is one independent knot with its own ribbon, colours and shape settings. Strands of different layers never weave with each other; to join two knots into one, use Stamp.
- An **image layer** is a picture to trace over. Add one with **Add image…**, or drop or paste a picture onto the page. It is reduced to at most 1600 px a side and saved inside the project file.

Click a layer to make it the active one. The tools and the rest of the inspector work on the active knot layer; the others are only drawn. While an image layer is active, drag it to move it, drag a corner to resize it, and drag the grip above it to rotate it (Shift snaps to 15°). Until you pick a knot layer again, inspector edits go to the nearest knot layer below the image.

| Control | Effect |
| --- | --- |
| Eye | Shows or hides the layer |
| Mesh | Shows or hides the mesh of a knot layer. `M` does it for the layer you are editing. The meshes of other layers are drawn fainter |
| Opacity | How see-through the active layer is. A new image starts at 50% |
| Up / Down | Moves the active layer in the stack |
| Duplicate, Delete | A design always keeps at least one knot layer |
| Double-click a name | Renames the layer |

The background colour is shared by the whole design.

### Ribbon

| Control | Effect |
| --- | --- |
| Width | Ribbon width |
| Fit Width | Sets the widest ribbon that clears mesh vertices and neighbouring strands, and rings the spot that limits it. It ignores an end vertex of a moved turn's edge only when the turn moved nearer to it |
| Gap | The break in the under strand at each crossing |
| Weave Angle | The angle at which strands cross an edge |
| Tension | How tight the curves are between crossings |
| Smoothing | Blends each crossing's direction toward its neighbours, which removes wobble on irregular meshes |
| Strand Style | **Curved**, or **Straight** with strands that run straight until they change direction |
| Reset widths | Clears every painted strand width |

![Curved and Straight strand styles on a hexagonal mesh](./images/strand-styles.webp)

### Appearance

![Ribbon styles](./images/ribbon-styles.webp)

- **Ribbon Style**: Solid, Outlined, Double (a slit down the middle) or Interlaced (each edge of the ribbon weaves as its own thread).
- **Outline Width**, **Outline Color** and **Inner Gap Ratio** refine the chosen style.
- **Line Join** shapes the outside of sharp corners. The joins are those of [SVG strokes](https://svgwg.org/specs/strokes/):

  | Join | Corner |
  | --- | --- |
  | Round | An arc around the corner |
  | Miter | The edges run on straight until they meet; a corner sharper than the miter limit becomes a bevel |
  | Clip | A miter that keeps part of its tip past the limit: as long as the tip of a corner right at it |
  | Bevel | Cut straight across |
  | Arcs | The edges run on along their own curve until they meet, cut off like Clip |

  **Miter Limit** is the angle of the sharpest corner that keeps its whole tip with Miter, Clip and Arcs. Lower it when a sharp corner loses its tip.

  In 3D, the join shapes Interlaced ribbons and the silhouette baseplate; other ribbons keep their own corners.
- **End Cap** finishes the free ends of cut strands: **Flat** stops at the end, **Round** and **Square** run on by half the ribbon's width.

![Line joins on a curved corner and on one sharper than the miter limit, and end caps past the end of a strand](./images/joins-and-caps.webp)

- **Strand Colors**: a single colour, or a palette (Studio, Celtic, Parchment, Nordic and others) with one colour per strand. Pin a strand to give it its own colour.
- **Ink** and **Background** set the canvas colours. **Reset to theme** appears once you have changed one.

### Topology

A live readout of the knot as mathematics:

| Row | Meaning |
| --- | --- |
| Knot / Link | The knot's name when it is recognised, for example *Trefoil (3₁)*, with *(mirror)* for the mirror image |
| Strands | How many strands, and whether the knot is alternating |
| Crossings | The count, plus the count after removing redundant crossings |
| Writhe *w* | The sum of crossing signs |
| *V*(*t*) | The Jones polynomial |

- **Tait Graph** overlays the graph the knot is built on.
- **Highlight Redundant Crossings** marks crossings that a twist or a poke would remove.
- **Make Single Strand** flips edges until the knot is one continuous strand.
- **Open doors** and **Close doors** appear when the project has welded seams. They join the stamped pieces through their seams, or wall the seams up again.

Identification is skipped when more than 16 crossings remain after reduction, and is unavailable for open tangles and overlapping links.

### Mesh

**Subdivide (Catmull-Clark)** splits every face into quads. **Boundary** chooses whether the outline keeps its corners or is smoothed.

### Symmetry

**D1** and **D2** mirror edits across one or two axes. **Cn** repeats them by rotation, and **Dn** by rotation and reflection. **Order** sets *n*. Position the centre and angle with the fields, or drag the gizmo with the Select tool. **Snap angle** holds the gizmo to 15° steps.

### Motifs

A library of saved designs kept in the browser. Save the current design under a name, or add a project file. While faces are selected with the Select tool, saving keeps only those faces. Each motif can be stamped, renamed or deleted. The library is separate from the project, so undo, Load and Reset leave it alone.

## Combining designs: stamping

**Stamp from file…** in the `⋯` menu, or the stamp button on a motif, places a saved design on the canvas as a ghost.

- Drag to move it. Use its handles to rotate (`Shift` for 15° steps) and scale.
- `R` rotates by 90° and `F` flips.
- It snaps to matching boundary edges of the existing mesh.
- `Enter` welds it in. `Esc` cancels.

Welded edges become **seams** and start as walls, so each piece keeps its own knot. Use **Open doors** to let the strands mingle through the seams.

## 3D view

![The 3D view with a Dome profile and a Circle baseplate](./images/view-3d.webp)

Switch to **3D** in the action bar. Drag to orbit, right-drag or `Shift`-drag to pan, scroll to zoom.

| Control | Options |
| --- | --- |
| Profile | Flat, Bevel, Dome, Tube |
| Thickness | Height of the ribbon |
| Weave Height | How far the over strand rises at a crossing |
| Baseplate | None, Silhouette, Rectangle, Circle, with Thickness and Margin |
| Quality | Draft, Standard, Fine |
| Wireframe | Shows the triangles |
| All layers | With several knot layers: shows and exports every visible one as its own body. Off shows only the layer being edited |

## Saving and exporting

![The Export popover on the Fabrication SVG tab](./images/export-fabrication.webp)

| Output | Where | Use |
| --- | --- | --- |
| Project JSON | **Save project** / **Load project…** | The whole project, with every layer and its pictures. Stamp and Motifs read the knot layer that was active |
| Visual SVG | **Export** | The styled knot as you see it. With several visible knot layers, one group per layer; images are left out |
| Fabrication SVG | **Export** | Closed cut contours, as hairlines or filled shapes, in px, mm or in, scaled to a target width. Joins and end caps are those of the design. One group per visible knot layer |
| 3D Mesh | **Export** | STL or GLB for printing or rendering. Each visible knot layer is its own body, unless **All layers** is off |

## Shortcut reference

| Key | Action |
| --- | --- |
| `V` `D` `Z` `S` `B` `T` `C` `X` `E` `H` | Select, Draw, Zone, Sketch, Breakline, Strand, Shape, Delete Face, Extrude, Pan |
| `Space` (hold) | Pan |
| `F` | Fit to view (flip, while placing a stamp) |
| `M` / `G` | Mesh overlay / Grid |
| `Ctrl/Cmd+Z` | Undo |
| `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` | Redo |
| `Enter` / `Esc` / `Backspace` | Finish / cancel / step back while drawing |
| `Shift` | Invert angle snap or normal lock; paint a whole strand; 15° stamp rotation |
| `R` | Rotate a stamp by 90° |

## Install and offline use

Celtifier installs as an app and works fully offline after the first visit, with 3D view and exports included. This help needs a connection.

- **iPad**: in Safari, use Share → Add to Home Screen.
- **Chrome or Edge**: use the install button in the address bar.

### Where your work is kept

Your project, preferences and motifs are stored in the browser, on your device. They do not sync between browsers or devices, and clearing the browser's site data deletes them, so save a Project JSON of anything you want to keep.

On iPad the installed app keeps its own storage, apart from Safari's. To bring a project over, use **Save project** in Safari and **Load project…** in the app. Motifs do not carry over by themselves: save each one's design as a project file and add it to **Motifs** in the app.

### Updates

A new version downloads in the background and offers a **Reload**. Reloading keeps the project but clears the undo history. If you don't reload, the new version starts once every Celtifier window is closed.
