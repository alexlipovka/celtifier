import { addDrawnZone, dist, findDrawnAreas, planDrawnZone, projectDataToMesh, HalfEdgeMesh } from "../../core/index.ts";
import type { DrawnZoneOptions, ProjectData, Vec2, ZoneCells } from "../../core/index.ts";
import { fail } from "../actionResult.ts";
import type { ActionResult } from "../actionResult.ts";
import type { EditorContext } from "../index.ts";
import { withMesh } from "../projectEdits.ts";
import { EMPTY_ZONE_OUTLINE, isZoneStaged } from "../transientStore.ts";
import type { ZoneOutlineState } from "../transientStore.ts";
import type { ZoneWeaver } from "../zones/zoneWeaver.ts";
import { worldToScreen } from "./coords.ts";
import { resolveSnap } from "./snap.ts";
import type { SnapUiSettings } from "./snap.ts";
import { getSymmetryTransforms, snapToSymmetryElements } from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";
import { getZoneWeaver } from "./zoneGenerator.ts";

const MIN_RING_CORNERS = 3;
const FILL_PROBLEM = "The fill does not fit into this zone; try a smaller Cell Size or a bigger zone";

/** Everything that decides how the drawn zone is woven. */
interface Inputs {
  readonly rings: ZoneOutlineState["rings"];
  readonly options: DrawnZoneOptions;
  readonly symmetry: SymmetryConfig;
  readonly ribbonWidth: number;
  readonly vertices: ProjectData["vertices"];
  readonly faces: ProjectData["faces"];
}

function readInputs(ctx: EditorContext): Inputs | null {
  const rings = ctx.transient.getState().zoneOutline?.rings ?? [];
  if (rings.length === 0) {
    return null;
  }
  const { drawnZoneOptions: options, symmetry } = ctx.ui.getState();
  const { vertices, faces, ribbon } = ctx.doc.getState().project;
  return { rings, options, symmetry, ribbonWidth: ribbon.ribbonWidth, vertices, faces };
}

function isSameInputs(a: Inputs, b: Inputs): boolean {
  return (Object.keys(a) as (keyof Inputs)[]).every((key) => a[key] === b[key]);
}

function findAreas({ rings, options, symmetry, ribbonWidth, vertices, faces }: Inputs): ZoneOutlineState["areas"] {
  const transforms = getSymmetryTransforms(symmetry);
  const copies = rings.map((ring) => transforms.map((transform) => ring.map(transform.apply)));
  const at = new Map(vertices.map((v) => [v.id, v]));
  const taken = faces.map(({ vertexIds }) => vertexIds.map((id) => at.get(id)!));
  // Weaving leaves the other half of the gap.
  return findDrawnAreas(copies, taken, (options.gap * ribbonWidth) / 2);
}

export interface ZoneDrawing {
  /** Add the woven zone to the knot being edited as one undo step. */
  apply(): ActionResult;
}

/** Keep a preview of the drawn zone woven, in the background, for as long as `ctx` has rings. */
export function createZoneDrawing(ctx: EditorContext, weaver: ZoneWeaver = getZoneWeaver(ctx)): ZoneDrawing {
  let latest: Inputs | null = null;
  let running: AbortController | null = null;
  let woven: { readonly inputs: Inputs; readonly cells: readonly ZoneCells[] } | null = null;

  const patch = (change: Partial<ZoneOutlineState>): void => {
    const transient = ctx.transient.getState();
    if (transient.zoneOutline !== null) {
      transient.setZoneOutline({ ...transient.zoneOutline, ...change });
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
      const cells = await weaver.weaveJobs(planDrawnZone(areas, ribbonWidth, options), signal);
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
    const inputs = readInputs(ctx);
    if (inputs === null) {
      latest = null;
      woven = null;
      running?.abort();
      running = null;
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
  ctx.transient.subscribe(({ zoneOutline }, before) => {
    if (zoneOutline?.rings !== before.zoneOutline?.rings) {
      update();
    }
  });
  ctx.doc.subscribe(update);
  ctx.ui.subscribe(update);
  update();

  return {
    apply() {
      const doc = ctx.doc.getState();
      if (woven === null || woven.inputs !== latest) {
        return { ok: false, error: ctx.transient.getState().zoneOutline?.problem ?? "The zone is not woven yet" };
      }
      const { cells, inputs } = woven;
      try {
        if (doc.inTransaction) {
          doc.cancelTransaction();
        }
        const { project } = ctx.doc.getState();
        const mesh = projectDataToMesh(project);
        addDrawnZone(mesh, cells, inputs.ribbonWidth, inputs.options.fill);
        const next = withMesh(project, mesh);
        // Letting go of the rings first keeps the new knot from being taken for something to weave around.
        ctx.transient.getState().resetTransientInteractions();
        doc.setProject(next);
        ctx.ui.getState().setPinnedStrandId(null);
        ctx.ui.getState().clearWarning();
        return { ok: true };
      } catch (err) {
        return fail(ctx, err);
      }
    },
  };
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

interface SnappedCorner {
  readonly position: Vec2;
  /** On the first corner of the open ring, which closes it. */
  readonly isClosing: boolean;
}

function snapCorner(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings, closeRadiusPx: number): SnappedCorner {
  const { camera, zoneOutline } = ctx.transient.getState();
  const { corners, rings } = zoneOutline ?? EMPTY_ZONE_OUTLINE;
  const distancePx = (p: Vec2): number => dist(worldToScreen(p, camera), worldToScreen(worldPt, camera));
  if (corners.length >= MIN_RING_CORNERS && distancePx(corners[0]!) <= closeRadiusPx) {
    return { position: corners[0]!, isClosing: true };
  }
  if (snap.vertexSnapEnabled) {
    const nearest = rings
      .flat()
      .filter((p) => distancePx(p) <= snap.vertexSnapRadiusPx)
      .sort((a, b) => distancePx(a) - distancePx(b))[0];
    if (nearest) {
      return { position: nearest, isClosing: false };
    }
  }
  const onMesh = resolveSnap(worldPt, ctx.doc.getState().getDerived().mesh, camera, snap);
  if (onMesh.snappedVertexId === null && snap.vertexSnapEnabled) {
    const { symmetry } = ctx.ui.getState();
    const onAxis = snapToSymmetryElements(symmetry, worldPt, snap.vertexSnapRadiusPx / camera.zoom);
    if (onAxis !== worldPt) {
      return { position: onAxis, isClosing: false };
    }
  }
  return { position: onMesh.position, isClosing: false };
}

function patchOutline(ctx: EditorContext, change: Partial<ZoneOutlineState>): void {
  const transient = ctx.transient.getState();
  transient.setZoneOutline({ ...(transient.zoneOutline ?? EMPTY_ZONE_OUTLINE), ...change });
}

export function zoneDrawMove(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): void {
  const { position: cursor, isClosing } = snapCorner(ctx, worldPt, snap, snap.vertexSnapRadiusPx);
  patchOutline(ctx, { cursor, isClosing });
}

/** Drop the rubber band, keeping rings and corners. */
export function clearZoneCursor(ctx: EditorContext): void {
  if (ctx.transient.getState().zoneOutline !== null) {
    patchOutline(ctx, { cursor: null, isClosing: false });
  }
}

export function zoneDrawClick(ctx: EditorContext, worldPt: Vec2, snap: SnapUiSettings): void {
  const { position, isClosing } = snapCorner(ctx, worldPt, snap, snap.vertexSnapRadiusPx);
  if (isClosing) {
    closeZoneRing(ctx);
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
  patchOutline(ctx, { rings: [...zoneOutline.rings, zoneOutline.corners], corners: [], cursor: null, isClosing: false });
}

/** Take back the last corner; with none left, open the last ring again. */
export function undoZoneCorner(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline === null) {
    return;
  }
  const { corners, rings } = zoneOutline;
  if (corners.length > 0) {
    patchOutline(ctx, { corners: corners.slice(0, -1), isClosing: false });
  } else if (rings.length > 1) {
    patchOutline(ctx, { corners: rings.at(-1)!, rings: rings.slice(0, -1) });
  } else if (rings.length === 1) {
    ctx.transient.getState().setZoneOutline({ ...EMPTY_ZONE_OUTLINE, corners: rings[0]! });
  }
}

/** Escape: drop the open ring, else the whole zone. */
export function escapeZoneDrawing(ctx: EditorContext): void {
  const { zoneOutline } = ctx.transient.getState();
  if (zoneOutline !== null && zoneOutline.corners.length > 0 && isZoneStaged(ctx.transient.getState())) {
    patchOutline(ctx, { corners: [], cursor: null, isClosing: false });
  } else {
    cancelZoneDrawing(ctx);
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
  } else if (zoneOutline.preview !== null && !zoneOutline.isWeaving) {
    applyZoneDrawing(ctx);
  }
}
