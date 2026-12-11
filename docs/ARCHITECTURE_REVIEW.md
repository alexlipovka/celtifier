# Celtifier — Architecture Review, Algorithmic Research & Roadmap

## 1. Executive Summary & Current Repository State

Celtifier is currently in transition between two codebases across git branches:

1. **Working Proof-of-Concept (repository root on `main` / `bun_svg`):**
   - [index.html](../index.html), [sketch.js](../sketch.js), [knotCell.js](../knotCell.js), [helper_geom.js](../helper_geom.js)
   - An interactive arbitrary-quad Celtic knotwork generator built with **p5.js**, supporting matrix, polar ring, and perspective patterns, freehand quad clicking, vertex/grid snapping, edge breaklines, and PNG export (`saveCanvas`).
2. **Branch Experiments (`curved`, `ts_main`, `ts_curved`):**
   - `curved` explores neighbor-aware `curveVertex` spline crossings in `knotCell.js`.
   - `ts_main` and `ts_curved` explore migrating the p5.js PoC to TypeScript.
3. **New App Scaffold (`src/` on `bun_svg`):**
   - [src/index.ts](../src/index.ts), [src/index.html](../src/index.html), [src/frontend.tsx](../src/frontend.tsx), [src/App.tsx](../src/App.tsx), [src/Sketch.tsx](../src/Sketch.tsx), [src/utils.ts](../src/utils.ts), [src/hooks.ts](../src/hooks.ts), [src/index.css](../src/index.css)
   - A **Bun + React 19 + SVG + `three` (`Vector2`)** scaffold containing a minimal cursor/point-clicking prototype and DOM-based SVG serialization (`saveSvg`).

This document audits the current codebase, diagnoses architectural and geometric limits, surveys proven algorithms and libraries for computational Celtic knotwork, and defines a clean target architecture and phased roadmap.

---

## 2. Codebase Audit

### 2.1 What Worked Well in the PoC
- **Arbitrary-quad generality:** Supporting non-rectangular quadrilaterals (polar rings, perspective grids, and freehand user-clicked quads) differentiates Celtifier from rigid orthogonal grid knot generators.
- **Interactive breakline model:** Toggling shared edges as breaklines provides an intuitive design workflow aligned with traditional Celtic knot construction (George Bain's method).
- **Clear direction from branch experiments:** `curved` and `bun_svg` already identified the two highest-value next upgrades: smooth continuous curves with consistent ribbon width, and clean vector (SVG) export.

### 2.2 Concrete Bugs & Geometric Fragilities

1. **`resetLinks()` is a no-op** ([knotCell.js](../knotCell.js#L73-L78)):
   - `for (var l of this.links) { l = false; }` only reassigns the local loop variable `l`, leaving `this.links` unchanged (the same pattern affects `nbrKnots` on the `curved` branch). Removing breaklines or resetting links fails to clear stale state.
2. **Unbounded recursion / stack overflow on concave or bowtie quads** ([knotCell.js](../knotCell.js#L92-L118)):
   - `calcPts()` calls `if (!this.ptInKnotCell(this.cen)) { this.shiftOrder(); }`, and `shiftOrder()` calls `this.calcPts()`. On a concave or self-intersecting quad, the diagonal intersection `this.cen` can lie outside the quad under *both* vertex orderings, causing infinite recursion.
3. **Unchecked division by zero in line intersection** ([helper_geom.js](../helper_geom.js#L18-L31)):
   - `getIntersection()` divides by `z2 - z1` without an epsilon guard, producing `NaN`/`Infinity` on parallel or degenerate edges. (`getParallelLine()` in [helper_geom.js](../helper_geom.js#L1-L14) is also unused dead code.)
4. **Duplicated vertex instances & brittle exact-float adjacency**:
   - Each `KnotCell` owns 4 independent `p5.Vector` copies, and `sidesAreEqual()` ([helper_geom.js](../helper_geom.js#L33-L41)) checks exact coordinate equality. This forced `Math.round(...)` in `generateRingPattern()` ([sketch.js](../sketch.js#L65-L72)), visibly distorting polar cells and breaking under arbitrary transforms or vertex edits.
5. **Fourth edge omitted from `deriveLinesFromPts()`** ([sketch.js](../sketch.js#L119-L127)):
   - Skipping `i % 4 == 0` emits only 3 edges per quad (`0-1`, `1-2`, `2-3`) and omits the closing edge (`3-0` / `getTop()`), preventing unshared or top edges from being hovered or toggled as breaklines.
6. **Hardcoded `60px` Bézier handle fallback** ([knotCell.js](../knotCell.js#L218-L222)):
   - `drawPike()` ([knotCell.js](../knotCell.js#L228-L231)) and `drawColRow()` ([knotCell.js](../knotCell.js#L257-L260)) omit `mag2`, falling back to `60` pixels regardless of cell size and creating self-intersecting loops on small cells.
7. **Broken over/under parity on irregular meshes**:
   - `drawRegular()` ([knotCell.js](../knotCell.js#L307-L314)) hardcodes crossing orientation based on local quad vertex indices. This works on aligned rectangular grids, but produces invalid crossings whenever adjacent quads have rotated vertex orderings or meet at odd-valence vertices (e.g., 3 or 5 quads around a shared vertex).
8. **Scale-dependent edge hover hitbox** ([sketch.js](../sketch.js#L129-L137)):
   - `(d1 + d2) < (dl + 10)` tests an ellipse whose perpendicular thickness grows with edge length (becoming ~100px wide on a 500px edge) instead of true point-to-segment distance.
9. **Input & generator parameter edge cases** ([sketch.js](../sketch.js#L85-L96), [sketch.js](../sketch.js#L303-L326)):
   - `numC` and `numR` can decrement to `<= 0`; `generateRingPattern(numR, numC)` passes row/column counts in swapped order relative to `generateMatrixPattern`.

### 2.3 Structural & Performance Bottlenecks

- **Tight coupling:** Topology (adjacency, breaklines), geometry (intersections, control points), and rendering (p5 drawing calls) are mixed inside `KnotCell` and global mutable arrays in [sketch.js](../sketch.js).
- **$O(N^2)$ link resolution** ([sketch.js](../sketch.js#L99-L117)): Every cell creation or spacing change compares every cell against every other cell (16 edge equality checks per pair). Additionally, `mouseClicked()` invokes `checkKnotLinks()` twice ([sketch.js](../sketch.js#L291-L293)).
- **Per-frame geometry recomputation** ([knotCell.js](../knotCell.js#L316-L356)): `draw()` runs every frame and recomputes intersections, lengths, and intermediate vectors even when the mesh and parameters are static.
- **Early pitfalls in the `bun_svg` scaffold:**
  - [src/Sketch.tsx](../src/Sketch.tsx#L9-L21) stores high-frequency `mouse` coordinates in React state on the same component that renders the SVG scene, which would re-reconcile the entire knot DOM on every `mousemove`.
  - [src/utils.ts](../src/utils.ts#L1-L34) serializes `svgRef.current` directly, which exports editor chrome (cursor, grid dots, hover highlights) alongside the knot unless export is generated purely from knot data or an isolated export layer.
  - [package.json](../package.json#L11-L15) pulls in the full `three` package (~600KB+) only to use `Vector2`, and [src/index.ts](../src/index.ts) still contains unused `/api/hello` template routes.

---

## 3. Algorithmic Research: Moving Beyond Cell Tiles

The PoC relies on a **16-case local tile lookup** (`knotTypes` bitmask on each quad). As shown by the `curved` branch, local per-cell rendering hits a hard ceiling when moving to continuous smooth curves, uniform ribbon width, per-strand styling, irregular topologies, and clean vector export.

The computational ornament literature provides a unified pipeline that directly solves all of these constraints.

### 3.1 Mesh Representation: Half-Edge Mesh (DCEL)
Replace `pts[]` + `KnotCell[]` + coordinate-matching with a **Doubly-Connected Edge List (Half-Edge Mesh)**:
- **Primitives:**
  - `Vertex`: `id`, `x`, `y`, `incidentEdge`
  - `HalfEdge`: `id`, `origin`, `twin`, `next`, `prev`, `face`, `edge`
  - `Edge`: `id`, `halfEdge`, `state` (`"cross" | "wall" | "straight"`)
  - `Face`: `id`, `outerEdge`
- **Benefits:**
  - Neighbor lookups and breakline edits drop from **$O(N^2)$ to $O(1)$**.
  - Vertices are shared by ID — dragging a vertex deforms all incident quads cleanly without floating-point cracks.
  - **Polygon-agnostic:** Triangles, quads, pentagons, hexagons, Voronoi diagrams, and subdivided meshes all use the exact same structure.

### 3.2 Knot Topology: Mercat's Medial-Graph Algorithm & Kaplan–Cohen
Foundational references:
- **Christian Mercat (2001), *Entrelacs*** — arbitrary planar graph celtification via the medial graph.
- **Matthew Kaplan & Elaine Cohen (2003), *"Computer Generated Celtic Design"* (EGSR)** — explicit crossing tangents, spline smoothing, encapsulation, and 3D surface mapping.

**Pipeline:**
1. **Base Planar Mesh $G$:** Any planar polygon mesh (quads, triangles, mixed faces).
2. **Medial Graph $M(G)$:**
   - Place a crossing node at the midpoint of every edge of $G$.
   - Inside every face of $G$, connect consecutive edge midpoints. Every interior node of $M(G)$ has degree 4 — a valid mathematical knot/link projection.
3. **Breaklines as Edge States:**
   - `"cross"` (default): strands cross over/under at the edge midpoint.
   - `"wall"` (breakline): strands reflect along either side of the edge instead of crossing. (Dual walls across a face can also be supported for advanced knot designs.)
4. **Guaranteed Alternating Weave (Checkerboard Duality):**
   - Faces of $M(G)$ are **always 2-colorable** (each primal vertex of $G$ corresponds to one color, and each primal face of $G$ corresponds to the opposite color).
   - Assigning over/under parity from this 2-coloring mathematically guarantees **valid global alternating crossings on any planar mesh**, including odd-valence vertices and irregular mixed-polygon meshes.

### 3.3 Strand Tracing (Loop Extraction)
Instead of emitting disconnected per-cell fragments, traverse the medial graph (stepping straight across `"cross"` edges and reflecting at `"wall"` edges) to partition the knot into ordered closed loops: `Strand[]`.

**Capabilities unlocked by `Strand[]`:**
- **Global curve continuity:** Fit one continuous closed spline per strand instead of stitching local per-cell segments.
- **Per-strand styling & inspection:** Distinct colors per loop, hover highlighting of an entire strand, and live loop-count indicators.
- **Single-strand knot solver:** Two distinct loops meeting at a crossing can be merged into one loop by toggling that edge between `"cross"` and `"wall"`. Walking the loop-adjacency graph with a spanning tree enables a one-click *"Make single continuous strand"* operation.
- **Minimal SVG output:** One clean `<path>` per continuous strand rather than hundreds of tiny line segments.

### 3.4 Smooth Curves & Constant Ribbon Width
1. **Centerline First, Ribbon Second (Kaplan–Cohen Tangent Approach):**
   - Compute the **strand centerline** before generating ribbon borders.
   - At each crossing (edge midpoint of $G$), define explicit incoming/outgoing **crossing tangents** rotated by $\pm \theta$ (default $\theta = 45^\circ$, exposed as a user-tunable weave-angle parameter) relative to the mesh edge, with handle magnitudes proportional to local edge lengths.
   - Connect consecutive points with **cubic Bézier segments** using these explicit tangents for guaranteed $G^1$ continuity without the overshoot artifacts of naive Catmull-Rom splines.
   - Support corner/wall style variants (rounded loop, sharp pike, pinched cusp) by varying handle tension and angle at `"wall"` vertices.
   - *Optional enhancement:* **Hobby's algorithm** or discrete **elastica smoothing** for organic, hand-drawn curvature harmony.
2. **Consistent Ribbon Width & Over/Under Gaps:**
   - **Mode A — Layered Stroke (interactive screen & decorative SVG):** Render each strand centerline with a thick background-colored "halo/gap" stroke + inner ribbon stroke, then render short clipped **over-pass bridge segments** on top at each crossing. Fast, simple, and supports inner decoration lines and gradients.
   - **Mode B — Trimmed Offset Outlines (plotter / laser / CNC / Illustrator):** Compute left and right **parallel offset curves** at $\pm w/2$, and trim under-strand outlines at exact intersections with the expanded over-strand outline (`w/2 + gap`), producing true non-overlapping closed vector contours.

### 3.5 Procedural Mesh & Editing Upgrades
- **Spatial Indexing (`rbush` / `flatbush`):** $O(\log N)$ vertex snapping, edge hit-testing, and viewport culling for large meshes.
- **Advanced Generators:**
  - **Coons patches / bilinear warps:** Drag 4 curved Bézier boundary edges and subdivide the interior into a smooth quad grid.
  - **Catmull-Clark subdivision:** Draw a coarse polygon cage and subdivide into an all-quad mesh automatically.
  - **Symmetry modes:** Mirror ($D_1, D_2$), rotational ($C_n, D_n$ rosettes), and tiling/border repeat modes.

---

## 4. Tools, Libraries & Frameworks Research

### 4.1 Vector Geometry & Math Libraries (TypeScript / Browser)

| Library | Best For | Tradeoffs |
|---|---|---|
| **Custom `Vec2` + `DCEL`** (~300–500 LOC) | Core 2D math & Half-Edge mesh topology | Zero bloat, exact fit for Mercat edge states, removes the ~600KB `three` dependency for 2D work. |
| **[`bezier-js`](https://pomax.github.io/bezierjs/)** (Pomax) | Cubic Bézier splitting, curve-curve intersections (for exact under-strand trimming), arc-length sampling, offset approximations | Battle-tested single-segment Bézier math; pure JS/TS with no scene-graph lock-in. |
| **[`clipper2-js`](https://github.com/AngusJohnson/Clipper2)** (WASM) | Robust polygon boolean ops (union/difference/offset) for fabrication outlines | Polylines only (requires flattening Béziers to dense polylines first). |
| **[`ishape_wasm`](https://github.com/iShape-Rust/iShape-js)** (Rust → WASM) | Native curve-aware boolean overlays & offsetting (lines, quadratics, cubics) | Newer ecosystem; adds WASM loading overhead, avoids polyline flattening. |
| **`kurbo`** (Rust / Linebender → WASM) | High-precision analytical cubic Bézier offsetting & curve fitting | Requires maintaining a custom Rust→WASM build; justified only if CAD-grade offset Béziers are required. |
| **Paper.js (`paper-core`)** | All-in-one scene graph, cubic path booleans, SVG I/O | Heavy (~250KB+), plain JS internals, slower on dense self-intersecting boolean paths. |
| **`rbush` / `flatbush`** | 2D R-tree spatial indexing for snapping & hit-testing | Tiny (~5KB), high payoff on meshes with hundreds or thousands of cells. |

**Recommendation:** Start with **custom pure-TS `Vec2` + `DCEL` + `bezier-js`** (adding `rbush` as mesh sizes grow). Defer WASM (`clipper2-js` or `kurbo`) until fabrication-grade boolean outline export is prioritized and pure-TS trimming proves limiting.

### 4.2 Rendering Backend Comparison

| Backend | Strengths | Limitations | Fit for Celtifier |
|---|---|---|---|
| **SVG DOM (React)** *(current `bun_svg`)* | Crisp vector zoom, CSS styling, easy inspection | DOM lag past ~2,000–5,000 path nodes; sluggish if React reconciles on `mousemove` | Viable only for small-to-medium knots *if* interaction overlays are decoupled from memoized knot paths |
| **HTML5 Canvas 2D (`Path2D`) + Pure-TS SVG Exporter** | **60–120fps for 10,000+ curves**, smooth infinite pan/zoom (`ctx.setTransform`), zero DOM bloat, clean SVG output free of editor chrome | Requires custom hit-testing (fast and simple with `rbush` + segment distance) | **Recommended primary architecture** for an interactive vector editor |
| **WebGL / WebGPU (PixiJS or Three.js)** | 100k+ primitives, real-time shaders, **3D extruded knots** (STL/GLTF export) | Overkill for 2D vector editing alone | Best as an **optional 3D preview / export module** consuming the same core strand geometry |

### 4.3 Application Stack (Aligned with `CLAUDE.md` & `bun_svg`)
- **Runtime & Bundler:** **Bun + TypeScript** (`bun dev`, `bun build`, `bun test`). Drop unused `/api/hello` routes in [src/index.ts](../src/index.ts) so the app can also be built and deployed purely as static files.
- **UI & State Management:** **React 19** for panels/toolbars + **Zustand** (with **`zundo`** middleware for Undo/Redo history on mesh and breakline edits). Keep high-frequency transient state (pointer position, camera pan/zoom, drag previews) out of React render cycles.
- **Controls:** **Tweakpane** or a lightweight custom inspector panel for live parameter tuning (ribbon width, crossing gap, crossing angle $\theta$, handle tension, corner style, symmetry).

---

## 5. Recommended Target Architecture

The central architectural principle is **strictly separating the headless mathematical kernel from rendering and UI**:

```text
src/
├── core/                      # 100% pure TypeScript — zero DOM / React / Canvas deps (tested via `bun test`)
│   ├── math/                  # Vec2, point-to-segment distance, guarded intersections, affine transforms
│   ├── mesh/                  # Half-Edge Mesh (DCEL), planar validators, vertex/edge CRUD, spatial index
│   ├── generators/            # Matrix, Polar Ring, Perspective, Hex/Tri, Coons Patch, Catmull-Clark
│   ├── knot/                  # Mercat medial graph, checkerboard parity, strand tracer, single-strand solver
│   ├── curves/                # Crossing tangent calculator, cubic Bézier strand builder, corner/pike variants
│   ├── ribbon/                # Over/under bridge splitter, optional trimmed offset-curve outlines
│   └── export/                # Pure-string SVG exporter (grouped by strand, clean viewBox), JSON project I/O
├── renderers/
│   ├── canvas2d/              # Interactive pan/zoom viewport (mesh overlay, breaklines, smooth ribbons, snap guides)
│   └── three3d/               # (Future) 3D tube/ribbon extrusion + STL/GLTF export
├── editor/                    # Tool state machine (Select/Drag, Draw Quad, Breakline Brush, Symmetry), Undo/Redo
└── ui/                        # React toolbar, inspector sliders, pattern presets, export modal
```

### Key Optimization Wins
1. **Dirty-Stage Memoized Pipeline:**
   - Pointer move / pan / zoom → **Canvas redraw only** (zero geometry recomputation).
   - Visual styling changes (ribbon width, color, gap) → **skip mesh and strand topology**, update curve/render pass only.
   - Breakline toggle → **re-run strand tracing** ($O(E)$, sub-millisecond for thousands of edges) without rebuilding the mesh.
   - Vertex drag → incrementally recompute only affected face midpoints and connected curve segments.
2. **Deterministic Unit Tests (`bun test`) on `src/core/`:**
   - Euler invariants on generated meshes.
   - Valid 2-colorability / alternating crossing parity on irregular and odd-valence meshes.
   - Zero `NaN`/`Infinity` outputs on degenerate/concave quads.
   - Known strand-count invariants (e.g., an $m \times n$ unbroken rectangular grid produces $\gcd(m, n)$ strands: $3 \times 4 \to 1$ strand, $4 \times 4 \to 4$ strands).
   - Valid, editor-chrome-free SVG export output.

---

## 6. Phased Development Roadmap

1. **Phase 1 — Headless Core & Medial-Graph Engine (`src/core/`)**
   - Implement `Vec2`, `DCEL` mesh, Matrix/Ring/Perspective generators, Mercat medial graph + checkerboard parity + strand tracer, and cubic Bézier centerline builder.
   - Add `bun test` unit tests covering topology, strand counts, and curve invariants. Remove unused `three` dependency for now.
2. **Phase 2 — Interactive Canvas 2D Editor & Clean SVG Exporter**
   - Build a pan/zoom Canvas 2D renderer with layered over/under ribbon rendering, live vertex dragging, quad drawing, vertex/grid snapping, and click + drag-brush breakline editing.
   - Implement a pure-TS SVG exporter emitting one clean `<path>` per strand/bridge, plus JSON project save/load.
   - Wire Zustand + `zundo` Undo/Redo and a parameter inspector (ribbon width, gap, angle $\theta$, handle tension, per-strand colors).
3. **Phase 3 — Stylization & Advanced Geometry**
   - Corner/wall style variants (rounded, sharp pike, pinched), mirror/rotational symmetry modes, one-click single-strand auto-solver, and Coons-patch / Catmull-Clark mesh generators.
4. **Phase 4 — Fabrication & 3D Extensions (Optional)**
   - Trimmed parallel offset-curve outlines (`bezier-js` / `clipper2-js` WASM) for pen plotters, laser cutters, and CNC.
   - Optional 3D ribbon/tube preview and STL/GLTF export (re-introducing `three` isolated to `src/renderers/three3d/`).
