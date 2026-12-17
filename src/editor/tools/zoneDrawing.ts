import { HalfEdgeMesh, addDrawnZone, dist, drawnZoneUnit, findDrawnAreas, getEditedKnotLayer, planDrawnZone, warpZone } from "../../core/index.ts";
import type { DrawnZoneOptions, ProjectData, Vec2, ZoneCells } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { ActionResult } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { findProjectZoneAt, readProjectZones, withProjectZone } from "../projectZones.ts";
import type { AppliedZone, ZoneRecipe } from "../projectZones.ts";
import { EMPTY_ZONE_OUTLINE, isDrawingZone } from "../transientStore.ts";
import type { ZoneOutlineState } from "../transientStore.ts";
import { isLayerMeshShown } from "../uiStore.ts";
import type { UiStoreState } from "../uiStore.ts";
import type { ZoneWeaver } from "../zones/zoneWeaver.ts";
import { resolveSnap } from "./snap.ts";
import type { SnapUiSettings } from "./snap.ts";
import { getSymmetryTransforms, snapToSymmetryElements } from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";
import { getZoneWeaver } from "./zoneGenerator.ts";

const MIN_RING_CORNERS = 3;
const DRAG_THRESHOLD_PX = 4;
const FILL_PROBLEM = "The fill does not fit into this zone; try a smaller Cell Size or a bigger zone";

/** Everything that decides how the drawn zone is woven. */
interface Inputs extends ZoneRecipe {
  readonly vertices: ProjectData["vertices"];
  readonly faces: ProjectData["faces"];
  /** The zone that this one takes the place of. */
  readonly replaced: AppliedZone | null;
}

type OutlineOfZone = Pick<ZoneOutlineState, "edited"> | null;

export function getZoneOptions(outline: OutlineOfZone, ui: Pick<UiStoreState, "drawnZoneOptions">): DrawnZoneOptions {
  return outline?.edited?.options ?? ui.drawnZoneOptions;
}

export function getZoneSymmetry(outline: OutlineOfZone, ui: Pick<UiStoreState, "symmetry">): SymmetryConfig {
  return outline?.edited?.symmetry ?? ui.symmetry;
}

function readInputs(ctx: EditorContext): Inputs | null {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null || zoneOutline.rings.length === 0) {
    return null;
  }
  const ui = ctx.ui.getState();
  const { vertices, faces, ribbon } = ctx.doc.getState().project;
  return {
    rings: zoneOutline.rings,
    options: getZoneOptions(zoneOutline, ui),
    symmetry: getZoneSymmetry(zoneOutline, ui),
    ribbonWidth: ribbon.ribbonWidth,
    vertices,
    faces,
    replaced: zoneOutline.edited?.zone ?? null,
  };
}

function isSameInputs(a: Inputs, b: Inputs): boolean {
  return (Object.keys(a) as (keyof Inputs)[]).every((key) => a[key] === b[key]);
}

/** Whether weaving would only bring back the zone that is in the knot. */
function isUnchanged({ rings, options, symmetry, ribbonWidth, replaced }: Inputs): boolean {
  return (
    replaced !== null &&
    replaced.rings === rings &&
    replaced.options === options &&
    replaced.symmetry === symmetry &&
    replaced.ribbonWidth === ribbonWidth
  );
}

function findAreas({ rings, options, symmetry, ribbonWidth, vertices, faces, replaced }: Inputs): ZoneOutlineState["areas"] {
  const transforms = getSymmetryTransforms(symmetry);
  const copies = rings.map((ring) => transforms.map((transform) => ring.map(transform.apply)));
  const at = new Map(vertices.map((v) => [v.id, v]));
  const taken = faces.filter(({ id }) => !replaced?.faceIds.has(id)).map((f) => f.vertexIds.map((id) => at.get(id)!));
  // Weaving leaves the other half of the gap.
  return findDrawnAreas(copies, taken, (options.gap * ribbonWidth) / 2);
}

/** A weave that later outlines are bent from, so that dragging a corner does not shuffle the knot. */
interface Anchor {
  readonly inputs: Inputs;
  readonly areas: ZoneOutlineState["areas"];
  readonly cells: readonly ZoneCells[];
}

/** The weave that `replaced` has in the knot. */
function anchorOfZone(inputs: Inputs, replaced: AppliedZone): Anchor {
  const { rings, options, symmetry, ribbonWidth, faceIds, vertexIds } = replaced;
  const own = { ...inputs, rings, options, symmetry, ribbonWidth };
  const unit = drawnZoneUnit(ribbonWidth);
  const vertices = inputs.vertices.filter(({ id }) => vertexIds.has(id));
  const at = new Map(vertices.map(({ id }, i) => [id, i]));
  const points = vertices.map(({ x, y }) => ({ x: x / unit, y: y / unit }));
  const cells = inputs.faces.filter(({ id }) => faceIds.has(id)).map((f) => f.vertexIds.map((id) => at.get(id)!));
  return { inputs: own, areas: findAreas(own), cells: [{ points, cells }] };
}

/** The anchor's cells bent to fit `areas`, or null when they have to be woven anew. The fill does not matter to them. */
function bendAnchor(anchor: Anchor, { options, symmetry, ribbonWidth }: Inputs, areas: ZoneOutlineState["areas"]) {
  const { inputs: before } = anchor;
  const isSameWeave =
    before.symmetry === symmetry &&
    before.ribbonWidth === ribbonWidth &&
    (["cellSize", "gap", "drift", "tidy"] as const).every((key) => before.options[key] === options[key]);
  return isSameWeave ? warpZone(anchor.cells, anchor.areas, areas, drawnZoneUnit(ribbonWidth)) : null;
}

export interface ZoneDrawing {
  /** Add the woven zone to the knot being edited, or put it in place of the one it was opened from, as one undo step. */
  apply(): ActionResult;
}

/** Keep a preview of the drawn zone woven, in the background, for as long as `ctx` has rings. */
export function createZoneDrawing(ctx: EditorContext, weaver: ZoneWeaver = getZoneWeaver(ctx)): ZoneDrawing {
  let latest: Inputs | null = null;
  let running: AbortController | null = null;
  let woven: { readonly inputs: Inputs; readonly cells: readonly ZoneCells[] } | null = null;
  let anchor: Anchor | null = null;

  const patch = (change: Partial<ZoneOutlineState>): void => {
    if (ctx.transient.getState().zoneOutline !== null) {
      patchOutline(ctx, change);
    }
  };

  const apply = (): ActionResult => {
    const doc = ctx.doc.getState();
    if (woven === null || woven.inputs !== latest) {
      return { ok: false, error: ctx.transient.getState().zoneOutline?.problem ?? "The zone is not woven yet" };
    }
    const { cells, inputs } = woven;
    try {
      if (doc.inTransaction) {
        doc.cancelTransaction();
      }
      const { rings, options, symmetry, ribbonWidth, replaced } = inputs;
      const recipe: ZoneRecipe = { rings, options, symmetry, ribbonWidth };
      const next = withProjectZone(ctx.doc.getState().project, recipe, cells, replaced);
      // Letting go of the rings first keeps the new knot from being taken for something to weave around.
      ctx.transient.getState().resetTransientInteractions();
      doc.setProject(next);
      ctx.ui.getState().setPinnedStrandId(null);
      ctx.ui.getState().clearWarning();
      return { ok: true };
    } catch (err) {
      return fail(ctx, err);
    }
  };

  /** Finish a zone that only had a corner dragged; one that cannot be woven stays open instead. */
  const settle = (): void => {
    const { zoneOutline } = ctx.transient.getState();
    if (!zoneOutline?.edited?.appliesItself || zoneOutline.drag !== null || zoneOutline.isWeaving) {
      return;
    }
    const { preview, problem, edited } = zoneOutline;
    if (preview === null && problem !== null) {
      patch({ edited: { ...edited, appliesItself: false } });
      ctx.ui.getState().setWarningMessage(problem);
    } else if (preview !== null && !ctx.doc.getState().inTransaction) {
      apply();
    }
  };

  const weave = async (inputs: Inputs, signal: AbortSignal): Promise<void> => {
    try {
      const areas = findAreas(inputs);
      patch({ areas });
      if (areas.length === 0) {
        throw new Error("Nothing is left of the zone: the knot that is there already covers it");
      }
      const { ribbonWidth, options } = inputs;
      if (anchor === null && inputs.replaced !== null) {
        anchor = anchorOfZone(inputs, inputs.replaced);
      }
      let cells: readonly ZoneCells[] | null = anchor && bendAnchor(anchor, inputs, areas);
      if (cells === null) {
        cells = await weaver.weaveJobs(planDrawnZone(areas, ribbonWidth, options), signal);
        if (signal.aborted) {
          return;
        }
        anchor = { inputs, areas, cells };
      }
      if (latest !== inputs) {
        return;
      }
      const preview = new HalfEdgeMesh();
      const { isFilled } = addDrawnZone(preview, cells, ribbonWidth, options.fill);
      woven = { inputs, cells };
      patch({ preview, isWeaving: false, problem: isFilled ? null : FILL_PROBLEM });
    } catch (err) {
      if (latest === inputs) {
        patch({ preview: null, isWeaving: false, problem: err instanceof Error ? err.message : String(err) });
      }
    }
    settle();
  };

  /** Stopping a weave costs its workers, so a running one is finished and only the newest wish comes after it. */
  const work = async (controller: AbortController): Promise<void> => {
    let done: Inputs | null = null;
    while (latest !== null && latest !== done) {
      done = latest;
      await weave(done, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
    }
    running = null;
  };

  const update = (): void => {
    const { zoneOutline } = ctx.transient.getState();
    const edited = zoneOutline?.edited ?? null;
    if (edited !== null && !readProjectZones(ctx.doc.getState().project).includes(edited.zone)) {
      ctx.transient.getState().setZoneOutline(null);
      return;
    }
    const inputs = readInputs(ctx);
    if (inputs === null || isUnchanged(inputs)) {
      const hadWork = latest !== null;
      latest = null;
      woven = null;
      running?.abort();
      running = null;
      anchor = null;
      if (hadWork) {
        patch({ areas: [], preview: null, isWeaving: false, problem: null });
      }
      return;
    }
    if (latest !== null && isSameInputs(latest, inputs)) {
      return;
    }
    latest = inputs;
    patch({ isWeaving: true, problem: null });
    if (running === null) {
      running = new AbortController();
      void work(running);
    }
  };
  ctx.transient.subscribe(({ zoneOutline }, { zoneOutline: before }) => {
    if (zoneOutline?.rings !== before?.rings || zoneOutline?.edited !== before?.edited) {
      update();
    }
    if (before?.drag && !zoneOutline?.drag) {
      settle();
    }
  });
  ctx.doc.subscribe((state, before) => {
    update();
    if (before.inTransaction && !state.inTransaction) {
      // The store is still recording the step that ends here.
      queueMicrotask(settle);
    }
  });
  ctx.ui.subscribe(({ symmetry }, before) => {
    const edited = ctx.transient.getState().zoneOutline?.edited;
    if (edited && symmetry !== before.symmetry) {
      patch({ edited: { ...edited, symmetry } });
    }
    update();
  });
  update();

  return { apply };
}

const drawings = new WeakMap<EditorContext, ZoneDrawing>();

function getZoneDrawing(ctx: EditorContext): ZoneDrawing {
  let drawing = drawings.get(ctx);
  if (!drawing) {
    drawing = createZoneDrawing(ctx);
    drawings.set(ctx, drawing);
  }
  return drawing;
}

export function applyZoneDrawing(ctx: EditorContext): ActionResult {
  return getZoneDrawing(ctx).apply();
}

/** Drop every ring and corner without touching the document. */
export function cancelZoneDrawing(ctx: EditorContext): void {
  ctx.transient.getState().setZoneOutline(null);
  ctx.ui.getState().clearWarning();
}

/** `worldPt` on the nearest of `corners`, else on a mesh vertex, a symmetry axis or the grid. */
function snapToSurroundings(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings, corners: readonly Vec2[]): Vec2 {
  const { camera, zoneOutline } = ctx.transient.getState();
  if (snap.vertexSnapEnabled) {
    const nearest = findNearest(corners, (p) => distancePx(ctx, p, worldPt), snap.vertexSnapRadiusPx);
    if (nearest !== null) {
      return nearest;
    }
  }
  const onMesh = resolveSnap(worldPt, ctx.doc.getState().getDerived().mesh, camera, snap, {
    excludeVertexIds: zoneOutline?.edited?.zone.vertexIds,
  });
  if (onMesh.snappedVertexId === null && snap.vertexSnapEnabled) {
    const symmetry = getZoneSymmetry(zoneOutline, ctx.ui.getState());
    const onAxis = snapToSymmetryElements(symmetry, worldPt, snap.vertexSnapRadiusPx / camera.zoom);
    if (onAxis !== worldPt) {
      return onAxis;
    }
  }
  return onMesh.position;
}

function distancePx(ctx: EditorContext, a: Vec2, b: Vec2): number {
  return dist(a, b) * ctx.transient.getState().camera.zoom;
}

function findNearest<T>(items: readonly T[], distance: (item: T) => number, reach: number): T | null {
  let best: T | null = null;
  let bestDistance = reach;
  for (const item of items) {
    const d = distance(item);
    if (d <= bestDistance) {
      best = item;
      bestDistance = d;
    }
  }
  return best;
}

interface SnappedCorner {
  readonly position: Vec2;
  /** On the first corner of the open ring, which closes it. */
  readonly isClosing: boolean;
}

function snapNewCorner(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): SnappedCorner {
  const { corners, rings } = ctx.transient.getState().zoneOutline ?? EMPTY_ZONE_OUTLINE;
  if (corners.length >= MIN_RING_CORNERS && distancePx(ctx, corners[0]!, worldPt) <= snap.vertexSnapRadiusPx) {
    return { position: corners[0]!, isClosing: true };
  }
  return { position: snapToSurroundings(ctx, worldPt, snap, rings.flat()), isClosing: false };
}

function patchOutline(ctx: EditorContext, change: Partial<ZoneOutlineState>): void {
  const transient = ctx.transient.getState();
  transient.setZoneOutline({ ...(transient.zoneOutline ?? EMPTY_ZONE_OUTLINE), ...change });
}

export function zoneDrawMove(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): void {
  const { position: cursor, isClosing } = snapNewCorner(ctx, worldPt, snap);
  patchOutline(ctx, { cursor, isClosing });
}

/** Drop the rubber band, keeping rings and corners. */
export function clearZoneCursor(ctx: EditorContext): void {
  if (ctx.transient.getState().zoneOutline !== null) {
    patchOutline(ctx, { cursor: null, isClosing: false });
  }
}

export function zoneDrawClick(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): void {
  const { position, isClosing } = snapNewCorner(ctx, worldPt, snap);
  if (isClosing) {
    closeZoneRing(ctx);
    return;
  }
  const zone = findZoneToOpen(ctx, worldPt);
  if (zone !== null) {
    openZone(ctx, zone);
    return;
  }
  const corners = ctx.transient.getState().zoneOutline?.corners ?? [];
  const last = corners.at(-1);
  // The second press of a double-click is not a corner of its own.
  const isRepeated = last !== undefined && last.x === position.x && last.y === position.y;
  patchOutline(ctx, { corners: isRepeated ? corners : [...corners, position], cursor: position, isClosing: false });
}

export function canCloseZoneRing(outline: Pick<ZoneOutlineState, "corners"> | null): boolean {
  return outline !== null && outline.corners.length >= MIN_RING_CORNERS;
}

/** Close the open ring, which starts weaving. */
export function closeZoneRing(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null || !canCloseZoneRing(zoneOutline)) {
    return;
  }
  getZoneDrawing(ctx);
  ctx.ui.getState().clearWarning();
  patchOutline(ctx, { rings: [...zoneOutline.rings, zoneOutline.corners], corners: [], cursor: null, isClosing: false, moves: [] });
}

/** Take back the last corner or the last move of one; with neither left, open the last ring again. */
export function undoZoneCorner(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null || zoneOutline.drag !== null) {
    return;
  }
  const { corners, rings, moves, edited } = zoneOutline;
  if (corners.length > 0) {
    patchOutline(ctx, { corners: corners.slice(0, -1), isClosing: false });
  } else if (moves.length > 0) {
    patchOutline(ctx, { rings: moves.at(-1)!, moves: moves.slice(0, -1) });
  } else if (rings.length > 1) {
    patchOutline(ctx, { corners: rings.at(-1)!, rings: rings.slice(0, -1) });
  } else if (rings.length === 1) {
    ctx.transient.getState().setZoneOutline({ ...EMPTY_ZONE_OUTLINE, corners: rings[0]!, edited });
  }
}

/** Escape: take back a drag, else drop the open ring, else the whole zone. */
export function escapeZoneDrawing(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline?.drag) {
    cancelZoneCornerDrag(ctx);
  } else if (zoneOutline !== null && zoneOutline.corners.length > 0 && zoneOutline.rings.length > 0) {
    patchOutline(ctx, { corners: [], cursor: null, isClosing: false });
  } else {
    cancelZoneDrawing(ctx);
  }
}

/** Drop what was not finished, keeping closed rings. */
export function settleZoneOutline(ctx: EditorContext): void {
  cancelZoneCornerDrag(ctx);
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null) {
    return;
  }
  if (zoneOutline.rings.length > 0) {
    patchOutline(ctx, { corners: [], cursor: null, isClosing: false });
  } else {
    ctx.transient.getState().setZoneOutline(null);
  }
}

/** Enter: close the open ring, else add the zone to the knot. */
export function confirmZoneDrawing(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null) {
    return;
  }
  if (zoneOutline.corners.length > 0) {
    closeZoneRing(ctx);
  } else if (isZoneUntouched(ctx)) {
    cancelZoneDrawing(ctx);
  } else if (zoneOutline.preview !== null && !zoneOutline.isWeaving) {
    applyZoneDrawing(ctx);
  }
}

function isZoneUntouched(ctx: EditorContext): boolean {
  const inputs = readInputs(ctx);
  return inputs !== null && isUnchanged(inputs);
}

/** Change how the zone being edited is woven, or else how new ones will be. */
export function setZoneOptions(ctx: EditorContext, change: Partial<DrawnZoneOptions>): void {
  const edited = ctx.transient.getState().zoneOutline?.edited;
  if (edited) {
    patchOutline(ctx, { edited: { ...edited, options: { ...edited.options, ...change } } });
  } else {
    ctx.ui.getState().setDrawnZoneOptions(change);
  }
}

/** The zone that a press of the Zone tool at `p` opens. A press on its rim starts a ring there instead. */
export function findZoneToOpen(ctx: EditorContext, p: Vec2): AppliedZone | null {
  const transient = ctx.transient.getState();
  const { project, getDerived } = ctx.doc.getState();
  if (isDrawingZone(transient) || !project.zones) {
    return null;
  }
  const { mesh } = getDerived();
  const { snappedVertexId } = resolveSnap(p, mesh, transient.camera, ctx.ui.getState());
  const isOnRim = snappedVertexId !== null && mesh.getVertexEdges(snappedVertexId).some(({ id }) => mesh.isBoundaryEdge(id));
  return isOnRim ? null : findProjectZoneAt(project, p);
}

export function openZone(ctx: EditorContext, zone: AppliedZone, appliesItself = false): void {
  getZoneDrawing(ctx);
  ctx.ui.getState().clearWarning();
  const { options, symmetry, rings } = zone;
  ctx.transient.getState().setZoneOutline({ ...EMPTY_ZONE_OUTLINE, rings, edited: { zone, options, symmetry, appliesItself } });
}

export interface ZoneCorner {
  /** Null for the zone being drawn or edited. */
  readonly zone: AppliedZone | null;
  readonly ring: number;
  readonly corner: number;
  readonly position: Vec2;
}

/** Corners that Select can drag: those of the zone being drawn or edited, else of every zone while the mesh is shown. */
export function getZoneCorners(ctx: EditorContext): ZoneCorner[] {
  const { zoneOutline } = ctx.transient.getState();
  const cornersOf = (zone: AppliedZone | null, rings: ZoneOutlineState["rings"]): ZoneCorner[] =>
    rings.flatMap((points, ring) => points.map((position, corner) => ({ zone, ring, corner, position })));
  if (zoneOutline !== null && isDrawingZone({ zoneOutline })) {
    return cornersOf(null, zoneOutline.rings);
  }
  const { document, project } = ctx.doc.getState();
  const layer = getEditedKnotLayer(document);
  return layer.visible && isLayerMeshShown(ctx.ui.getState(), layer.id)
    ? readProjectZones(project).flatMap((zone) => cornersOf(zone, zone.rings))
    : [];
}

export function findZoneCornerAt(ctx: EditorContext, worldPt: Vec2, reachPx: number): ZoneCorner | null {
  return findNearest(getZoneCorners(ctx), ({ position }) => distancePx(ctx, position, worldPt), reachPx);
}

/** Grab the zone corner within `reachPx` of `worldPt`. Returns whether there is one. */
export function startZoneCornerDrag(ctx: EditorContext, worldPt: Vec2, reachPx: number): boolean {
  const hit = findZoneCornerAt(ctx, worldPt, reachPx);
  if (hit === null) {
    return false;
  }
  if (hit.zone !== null) {
    openZone(ctx, hit.zone, true);
  }
  const { rings } = ctx.transient.getState().zoneOutline!;
  patchOutline(ctx, { drag: { ring: hit.ring, corner: hit.corner, startPointer: worldPt, startRings: rings } });
  return true;
}

export function moveZoneCorner(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): void {
  const { zoneOutline } = ctx.transient.getState();
  if (!zoneOutline?.drag) {
    return;
  }
  const { drag, rings } = zoneOutline;
  const isMoving = rings !== drag.startRings;
  if (!isMoving && distancePx(ctx, drag.startPointer, worldPt) <= DRAG_THRESHOLD_PX) {
    return;
  }
  const replace = <T>(list: readonly T[], at: number, item: T): T[] => list.map((old, i) => (i === at ? item : old));
  const others = rings.flatMap((ring, r) => ring.filter((_, c) => r !== drag.ring || c !== drag.corner));
  const position = snapToSurroundings(ctx, worldPt, snap, others);
  const old = rings[drag.ring]![drag.corner]!;
  if (old.x !== position.x || old.y !== position.y) {
    patchOutline(ctx, { rings: replace(rings, drag.ring, replace(rings[drag.ring]!, drag.corner, position)) });
  }
}

export function endZoneCornerDrag(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (!zoneOutline?.drag) {
    return;
  }
  const { drag, rings, moves, edited } = zoneOutline;
  if (rings !== drag.startRings) {
    patchOutline(ctx, { drag: null, moves: [...moves, drag.startRings] });
  } else if (edited?.appliesItself && moves.length === 0) {
    cancelZoneDrawing(ctx);
  } else {
    patchOutline(ctx, { drag: null });
  }
}

/** Put a dragged corner back. */
export function cancelZoneCornerDrag(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline?.drag) {
    patchOutline(ctx, { rings: zoneOutline.drag.startRings });
    endZoneCornerDrag(ctx);
  }
}
