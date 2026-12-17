# Celtifier

A browser studio for designing Celtic knotwork on arbitrary polygon meshes. Build or generate a mesh, mark its edges as crossings, walls or straight passes, and Celtifier solves the knot (strands and over/under weave) and renders it as smooth ribbons. Export it as styled SVG, a fabrication-ready cut SVG, or a 3D mesh (STL / GLB) for printing.

![The Celtifier studio](docs/images/studio-overview.webp)

**Documentation:** [celtifier.com/help](https://celtifier.com/help/), built from `docs/`: [user guide](docs/USER_GUIDE.md) · [knotwork theory](docs/KNOTWORK_THEORY.md) · [glossary](docs/GLOSSARY.md) · [references](docs/REFERENCES.md) · [all docs](docs/README.md)

Built with Bun, React 19, Zustand (with zundo undo/redo), Canvas 2D, three.js for the 3D view, and Clipper2 for polygon offsetting.

## Getting started

```bash
bun install
bun dev      # dev server with hot reload
bun test     # unit and end-to-end tests
bun run build  # production bundle in dist/, with the offline worker
bun run build:help  # help pages in dist-help/
bun start    # serve in production mode
```

## Features

**Mesh generators**: Matrix, Polar Ring, Perspective, Hexagonal, and Coons Patch (Rectangle, Arch, Wave, Lens and Banner presets). *Image* turns a picture into a mesh that is denser where the picture is darker, as Rings (Floyd-Steinberg dots as cells), Dots (dots joined as vertices), Stipple (evenly spaced points joined as vertices), or Zones (areas of similar tone or colour, each woven as a knot of its own in rows along its outline, in background workers, and optionally filled with a repeating design). Width and Height set its size in the image's proportions, and Detail sets how many grid cells cover the image (up to 3600, or 72 along the longer side for Zones), with the ribbon scaled to match. It generates over an image layer, following the layer's position, size and rotation, and updates live as you change its controls. Any mesh can be Catmull-Clark subdivided, with the boundary pinned at its corners or smoothed.

**Tools**

| Tool | Key | What it does |
| --- | --- | --- |
| Select | `V` | Drag vertices, or drag a box to select several and move them together; with symmetry on, move the symmetry gizmo |
| Draw | `D` | Add faces, as quads or free polygons, snapped to existing vertices |
| Zone | `Z` | Outline an area, with holes, and fill it with a knot whose rows follow the outline; previewed while you change its settings. Click a zone to change it later, or drag its corners with Select |
| Sketch | `S` | Draw a planar graph with freehand or straight strokes, or erase them; each straight stroke is one crossing |
| Breakline | `B` | Paint edge states (toggle, wall, cross, straight) and flip which strand of a crossing goes over |
| Strand | `T` | Paint the width of a strand, cut it at a boundary edge, or link two boundary edges |
| Shape | `C` | Paint how strands turn back: a *Bend* style on a wall edge, or a *Corner* style at a vertex. *Adjust* drags the point where a strand turns |
| Delete Face | `X` | Remove faces |
| Extrude | `E` | Pull new faces out of boundary edges, optionally locked to the edge normal |
| Pan | `H` | Pan the canvas (or hold `Space`) |

Other shortcuts: `F` fit to view, `M` toggle mesh overlay, `G` toggle grid, `Ctrl/Cmd+Z` undo, `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` redo, `Enter` / `Esc` / `Backspace` to finish, cancel or step back while drawing.

**Sketching**: The *Sketch* tool weaves a knot around a graph you draw, updating after every stroke. Strokes split where they cross, ends join nearby junctions and strokes, small overshoots are dropped, and clearly curved strokes keep their shape. Wall, Straight, Flip and Width edits on sketched edges are kept as you go on: Wall disconnects a stroke's two ends, and Straight lets the strands run along it. Sketching adds to the canvas: a mesh that was not sketched stays, and the sketch grows beside it; a stroke that would overlap that mesh is refused. After you move the sketch's vertices, change its faces or subdivide, the next stroke starts a new sketch beside it. `docs/adr/0001-planar-graph-sketch.md` explains how it works.

**Strand widths**: The Strand tool's *Width* mode paints how wide a strand is where it passes an edge, from 0.25 to 3 times the ribbon Width. The two strands at a crossing have separate widths, so a thick one can pass over a thin one, and each eases smoothly to its next crossing. Drag along a strand to paint a run of it, or `Shift`-click to paint all of it. Painting at 1× clears the width, and *Reset widths* in the inspector clears them all. Widths reach every export; in 3D the thickness stays the same.

**Cuts and links**: The Strand tool's other two modes work on boundary edges. *Cut* severs the strand that bounces off an edge, leaving two free ends. *Link* joins two edges, on the same piece or on separate ones: click one, then the other, and both cuts are made and their free ends run across as two parallel ribbons. `Esc` drops the first pick, and clicking a linked edge unlinks it. A link that would run over a face or another link is refused; if a later change makes one overlap, the spot is ringed and the knot is not identified until it is clear.

**Stamping**: *Stamp from file* places a saved project on the canvas as a ghost. Drag it to move, or use its handles to rotate (`Shift` for 15° steps) and scale; it snaps to matching boundary edges. `R` rotates by 90°, `F` flips, `Enter` welds it in with walls along the shared edges and `Esc` cancels.

**Motifs**: *Motifs* in the inspector keeps saved designs in the browser. Save the current design under a name or add a project file, then stamp, rename or delete it from the list. The library is separate from the project, so undo, loading and reset leave it alone.

**Symmetry**: D1, D2, Cn and Dn modes. Edits are mirrored across the mesh.

**Knot styling**
- Ribbon width, gap and tension, with per-strand widths at each crossing; Solid, Outlined, Double or Interlaced ribbons.
- Bend styles for wall edges (Round, Sharp, Pike, Pinched, Arc) and Corner styles for wall vertices (Round, Sharp, Pike, Pinched, Bevel, Cat's Ear), each set project-wide or painted with the Shape tool, plus a line join for sharp corners (Round, Miter, Clip, Bevel, Arcs) and an end cap for cut strands (Flat, Round, Square). *Cat's Ear*, for corners between two walls, sharpens only the outer outline of the ribbon; **Ear Reach** sets how far its tip reaches toward the vertex.
- Moved turns: the Shape tool's *Adjust* mode puts a handle on every turn at an uncut wall or boundary edge. Drag it to move where the strand turns, inside its own face or, on a boundary edge, up to one edge length outside it. The Bend style still shapes the turn around the handle, and the mesh and the weave do not change. The handle snaps to the line straight out from the middle of the edge and to the turn's rest position; `Shift` turns snapping off, `Esc` cancels the drag and a double-click puts the turn back. With symmetry on, matching turns move together.
- **Reset shapes** button: clears every painted Bend and Corner style and puts every moved turn back.
- Strand palettes, per-strand colors, ink and background colors, and a Theme menu: match the device, light or dark.
- **Make Single Strand** button: flips edges until the knot is one continuous strand.
- **Open doors** / **Close doors** buttons, on projects with welded seams: join the pieces through their seams only, or wall the seams up again.
- **Fit Width** button: sets the widest ribbon that clears mesh vertices and neighbouring strands, taking strand widths into account, and rings the spot that limits it. It ignores an end vertex of a moved turn's edge only when the turn moved nearer to it.

**3D view**: Extrudes the knot with Flat, Bevel, Dome or Tube profiles, a raised weave at crossings, and an optional baseplate (silhouette, rectangle or circle).

**Export**
- *Visual SVG*: the styled knot as you see it.
- *Fabrication SVG*: closed cut contours as hairlines or filled shapes, in px, mm or in, scaled to a target width.
- *3D Mesh*: STL or GLB.
- *Project JSON*: save and load the whole project. The current project and UI preferences also autosave to `localStorage`; pictures of image layers are kept in IndexedDB.

The inspector has three tabs, Design, Style and Info; it remembers the tab, and which sections were open. Works with touch: on a phone the tools and inspector tabs dock at the bottom. On the 2D canvas, two fingers pan and zoom, a two-finger tap undoes and a three-finger tap redoes; while you draw a face, a two-finger tap takes back the last corner. Once you use a pen on the canvas, the pen edits and fingers only navigate: one finger pans, and a palm resting beside the pen is ignored. To edit with fingers again, turn on **Finger drawing** beside the tools.

**Install and offline use**: The published site can be installed as an app, and works fully offline after the first visit, 3D view and exports included. The help pages need a connection.
- *iPad*: in Safari, Share → Add to Home Screen. *Chrome or Edge*: the install button in the address bar.
- On iPad the installed app keeps its own storage, apart from Safari's. To bring a project over, save it as Project JSON in Safari and load it in the app. Motifs do not carry over: save each one's design as a project file and add it to *Motifs* in the app.
- A new version downloads in the background and offers a *Reload*. Reloading keeps the project but clears the undo history. Otherwise the new version starts once every Celtifier window is closed.

## Layout

```
src/
  core/        pure geometry, with no UI dependencies
    mesh/        half-edge mesh, corner overrides, Catmull-Clark subdivision
    generators/  matrix, polar ring, perspective, hexagonal, Coons patch, image dithering and zones
    knot/        knot solving: strands and over/under from edge states
    curves/      strand Bézier curves, corner styles and widths along a strand
    ribbon/      ribbon outlines and crossing bridges
    style/       palettes, layers, style params
    fabrication/ cut contours (Clipper2 offsetting)
    mesh3d/      sweep profiles, weave, baseplate, triangulation
    sketch/      planar graphs from strokes, and the mesh that encloses them
    stamp/       placing, snapping and welding one project into another
    export/      SVG, fabrication SVG, STL, JSON (schema v2)
  editor/      stores (document / UI / transient / motifs), derived pipeline, tools, persistence
  pwa/         offline worker and update detection
  renderers/   canvas2d (2D studio), three3d (3D viewport and GLB export)
  ui/          React studio chrome: tool rail, inspector, action bar, export popover
  icons/       app icons; the PNGs are rendered from icon.svg
scripts/       build steps that add the offline worker and third-party licenses to dist/, and make the help pages
```

The editor derives everything from the project document in stages: mesh → topology → geometry, each with its own version number so that only stale stages recompute. `docs/ARCHITECTURE_REVIEW.md` records the original design research and roadmap.

## Deploy

Pushes to `main` run `.github/workflows/deploy.yml`: typecheck, test, `bun run build`, then publish `dist/` to [celtifier.com](https://celtifier.com/) on Cloudflare Workers, set up in `wrangler.jsonc`. The workflow needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the domain must be in the same Cloudflare account.

The help pages are a second Worker, `celtifier-help`, set up in `wrangler.help.jsonc`. `.github/workflows/deploy-help.yml` publishes it only when the docs or `scripts/help/` change, and a push that changes nothing else skips the app's workflow. Its route `celtifier.com/help*` takes precedence over the app's custom domain, so help keeps its address and its origin, through which it follows the studio's theme. The API token therefore also needs *Workers Routes: Edit* on the zone.

The app's build, with a copy of the help pages, then goes to the old GitHub Pages address, where it shows a notice to move to the new one.

Offline use is only set up in this build, not by `bun dev` or `bun start`; to try it locally, serve `dist/` with a static file server on `localhost`. The build also writes `licenses.txt`, the licenses of the bundled packages.
