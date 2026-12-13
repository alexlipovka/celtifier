import { add, dist, getAllowedTurnPosition, pointToTurnPosition, sub, turnPositionToPoint } from "../../core/index.ts";
import type { Turn, TurnPosition, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";
import { getTurnHandles } from "../pipeline.ts";
import type { DerivedKnotState } from "../pipeline.ts";
import { withProjectTurnPosition } from "../projectEdits.ts";
import { normalizeZero } from "../transientStore.ts";
import { findSymmetricTurns } from "./symmetry.ts";
import type { SymmetryConfig } from "./symmetry.ts";

export const TURN_HANDLE_PICK_RADIUS_PX = 12;
const TURN_SNAP_RADIUS_PX = 8;
/** Two presses on one handle this close in time, with no drag between them, reset its turn. */
const TURN_DOUBLE_PRESS_MS = 400;
/** Handles of one wall this close to equally far from the pointer are told apart by the pointer's side of the wall. */
const EQUALLY_NEAR_PX = 1;

export interface TurnPointerOptions {
  readonly pickRadiusPx: number;
  readonly dragThresholdPx: number;
  readonly isSnapping: boolean;
  readonly symmetry: SymmetryConfig;
  readonly symmetryTolerance: number;
}

interface TurnPress {
  readonly halfEdgeId: string;
  readonly startScreen: Vec2;
  /** From the pointer to the handle when it was pressed, so the handle does not jump under the pointer. */
  readonly grabOffset: Vec2;
  /** Stored positions of the turn and its symmetric partners when the drag began; null until it has. */
  startPositions: ReadonlyMap<string, TurnPosition | undefined> | null;
}

/** The turn whose handle is nearest `worldPt` within `maxDistance`, or null. */
export function findTurnHandleAt(derived: DerivedKnotState, worldPt: Vec2, maxDistance: number, tie: number): Turn | null {
  const near = getTurnHandles(derived)
    .map((turn) => ({ turn, distance: dist(turn.point, worldPt) }))
    .filter(({ distance }) => distance <= maxDistance)
    .sort((a, b) => a.distance - b.distance);
  const best = near[0];
  if (best === undefined) {
    return null;
  }
  const isOnOwnSide = ({ halfEdgeId }: Turn): boolean => pointToTurnPosition(derived.mesh, halfEdgeId, worldPt).inward > 0;
  const rival = near.find(
    ({ turn, distance }) => turn !== best.turn && turn.edgeId === best.turn.edgeId && distance - best.distance <= tie,
  );
  return rival !== undefined && !isOnOwnSide(best.turn) && isOnOwnSide(rival.turn) ? rival.turn : best.turn;
}

function isSamePosition(a: TurnPosition | undefined, b: TurnPosition | undefined): boolean {
  return a?.along === b?.along && a?.inward === b?.inward;
}

/** The Shape tool's Adjust mode: drag the handle of a turn to move it, press it twice to put it back. */
export class TurnAdjustTool {
  private readonly ctx: EditorContext;
  private readonly now: () => number;
  private press: TurnPress | null = null;
  private lastPress: { readonly halfEdgeId: string; readonly time: number } | null = null;

  constructor(ctx: EditorContext, now: () => number) {
    this.ctx = ctx;
    this.now = now;
  }

  private handleAt(worldPt: Vec2, pickRadiusPx: number): Turn | null {
    const { zoom } = this.ctx.transient.getState().camera;
    const derived = this.ctx.doc.getState().getDerived();
    return findTurnHandleAt(derived, worldPt, pickRadiusPx / zoom, EQUALLY_NEAR_PX / zoom);
  }

  private hover(turn: Turn | null): void {
    this.ctx.transient.getState().setHover({
      hoveredVertexId: null,
      hoveredEdgeId: null,
      hoveredFaceId: null,
      hoveredStrandId: null,
      hoveredTurnId: turn?.halfEdgeId ?? null,
    });
  }

  down(screenPt: Vec2, worldPt: Vec2, options: TurnPointerOptions): void {
    const turn = this.handleAt(worldPt, options.pickRadiusPx);
    this.hover(turn);
    this.press = null;
    const previous = this.lastPress;
    this.lastPress = null;
    if (turn === null) {
      return;
    }
    const time = this.now();
    if (previous?.halfEdgeId === turn.halfEdgeId && time - previous.time <= TURN_DOUBLE_PRESS_MS) {
      this.reset(turn, options);
      return;
    }
    this.lastPress = { halfEdgeId: turn.halfEdgeId, time };
    this.press = {
      halfEdgeId: turn.halfEdgeId,
      startScreen: screenPt,
      grabOffset: sub(turn.point, worldPt),
      startPositions: null,
    };
    this.ctx.ui.getState().clearWarning();
  }

  private reset(turn: Turn, { symmetry, symmetryTolerance }: TurnPointerOptions): void {
    if (!turn.isMoved) {
      return;
    }
    const doc = this.ctx.doc.getState();
    const { mesh } = doc.getDerived();
    const { turns } = findSymmetricTurns(mesh, turn.halfEdgeId, symmetry, symmetryTolerance);
    doc.setProject(
      turns.reduce((project, { halfEdgeId }) => withProjectTurnPosition(project, mesh, halfEdgeId, null), doc.project),
    );
  }

  move(screenPt: Vec2, worldPt: Vec2, options: TurnPointerOptions): void {
    const press = this.press;
    if (press === null) {
      this.hover(this.handleAt(worldPt, options.pickRadiusPx));
      return;
    }
    const doc = this.ctx.doc.getState();
    const transient = this.ctx.transient.getState();
    const derived = doc.getDerived();
    const { mesh, topology } = derived;
    const { halfEdgeId } = press;
    const handles = getTurnHandles(derived);
    const turn = handles.find((handle) => handle.halfEdgeId === halfEdgeId);
    if (turn === undefined) {
      return;
    }
    const symmetric = findSymmetricTurns(mesh, halfEdgeId, options.symmetry, options.symmetryTolerance);
    const partners = symmetric.turns.filter((partner) => handles.some((handle) => handle.halfEdgeId === partner.halfEdgeId));

    if (press.startPositions === null) {
      if (dist(screenPt, press.startScreen) <= options.dragThresholdPx) {
        return;
      }
      this.lastPress = null;
      press.startPositions = new Map(partners.map((partner) => [partner.halfEdgeId, mesh.getTurnPosition(partner.halfEdgeId)]));
      doc.beginTransaction();
    }

    let requested = pointToTurnPosition(mesh, halfEdgeId, add(worldPt, press.grabOffset));
    if (symmetric.isOnAxis) {
      requested = { along: 0, inward: requested.inward };
    }
    let snap: "rest" | "center" | null = null;
    if (options.isSnapping) {
      const reach = TURN_SNAP_RADIUS_PX / transient.camera.zoom;
      const point = turnPositionToPoint(mesh, halfEdgeId, requested);
      const centered = { along: 0, inward: requested.inward };
      if (dist(point, turn.restPoint) <= reach) {
        snap = "rest";
      } else if (!symmetric.isOnAxis && dist(point, turnPositionToPoint(mesh, halfEdgeId, centered)) <= reach) {
        snap = "center";
        requested = centered;
      }
    }
    // Snapped to rest the turn is stored as unmoved, so it follows the ribbon width again.
    const position =
      snap === "rest" ? null : getAllowedTurnPosition(mesh, topology, halfEdgeId, requested, derived.project.ribbon);
    const next = partners.reduce(
      (project, partner) =>
        withProjectTurnPosition(
          project,
          mesh,
          partner.halfEdgeId,
          position !== null && partner.isMirrored
            ? { along: normalizeZero(-position.along), inward: position.inward }
            : position,
        ),
      doc.project,
    );
    transient.setTurnDrag({ halfEdgeId, snap });
    doc.updateProjectLive(next);
  }

  up(): void {
    const press = this.press;
    this.press = null;
    if (press === null || press.startPositions === null) {
      return;
    }
    const doc = this.ctx.doc.getState();
    const { mesh } = doc.getDerived();
    const isUnchanged = [...press.startPositions].every(([halfEdgeId, start]) =>
      isSamePosition(mesh.getTurnPosition(halfEdgeId), start),
    );
    if (isUnchanged) {
      doc.cancelTransaction();
    } else {
      doc.commitTransaction();
    }
    this.ctx.transient.getState().setTurnDrag(null);
  }

  /** Forget the press in progress; the caller cancels the transaction of a drag. */
  cancel(): void {
    this.press = null;
    this.lastPress = null;
  }
}
