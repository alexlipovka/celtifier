import { dist, getActiveLayer, withImageTransform } from "../../core/index.ts";
import type { ImageLayer, ImageTransform, Vec2 } from "../../core/index.ts";
import type { EditorContext } from "../index.ts";

export const IMAGE_GRIP_PICK_RADIUS_PX = 12;
/** Distance of the rotation grip from the top edge of the image. */
export const IMAGE_ROTATE_GRIP_OFFSET_PX = 28;
/** An image is never scaled below this many world units a side. */
const MIN_IMAGE_SIDE = 1;
/** Shift snaps a rotation to this step. */
const ROTATION_SNAP = Math.PI / 12;

/** What a press on an image layer grabbed. Corners are numbered clockwise from the top left. */
export type ImageGrip =
  | { readonly kind: "move" }
  | { readonly kind: "rotate" }
  | { readonly kind: "corner"; readonly index: number };

type Frame = Pick<ImageLayer, "x" | "y" | "width" | "height" | "rotation">;

/** The world point at `(u, v)` of the image, where its centre is (0, 0) and its sides are at ±0.5. */
function imagePoint({ x, y, width, height, rotation }: Frame, u: number, v: number): Vec2 {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return { x: x + u * width * cos - v * height * sin, y: y + u * width * sin + v * height * cos };
}

/** `worldPt` in the coordinates of `imagePoint`. */
function toImageSpace({ x, y, width, height, rotation }: Frame, worldPt: Vec2): Vec2 {
  const dx = worldPt.x - x;
  const dy = worldPt.y - y;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return { x: (dx * cos + dy * sin) / width, y: (-dx * sin + dy * cos) / height };
}

/** `worldPt` as fractions of the image, from its top left corner. */
export function getImageFraction(frame: Frame, worldPt: Vec2): Vec2 {
  const { x, y } = toImageSpace(frame, worldPt);
  return { x: x + 0.5, y: y + 0.5 };
}

const CORNERS = [
  [-0.5, -0.5],
  [0.5, -0.5],
  [0.5, 0.5],
  [-0.5, 0.5],
] as const;

export function getImageCorners(frame: Frame): Vec2[] {
  return CORNERS.map(([u, v]) => imagePoint(frame, u, v));
}

/** Where the rotation grip is drawn: `IMAGE_ROTATE_GRIP_OFFSET_PX` beyond the middle of the top edge. */
export function getImageRotateGrip(frame: Frame, zoom: number): Vec2 {
  return imagePoint(frame, 0, -0.5 - IMAGE_ROTATE_GRIP_OFFSET_PX / zoom / frame.height);
}

/** The grip of `frame` at `worldPt`: a corner or the rotation grip within `radius`, else the image itself. */
export function pickImageGrip(frame: Frame, worldPt: Vec2, radius: number, zoom: number): ImageGrip | null {
  if (dist(getImageRotateGrip(frame, zoom), worldPt) <= radius) {
    return { kind: "rotate" };
  }
  const corners = getImageCorners(frame);
  const index = corners.findIndex((corner) => dist(corner, worldPt) <= radius);
  if (index >= 0) {
    return { kind: "corner", index };
  }
  const local = toImageSpace(frame, worldPt);
  return Math.abs(local.x) <= 0.5 && Math.abs(local.y) <= 0.5 ? { kind: "move" } : null;
}

/** The frame after dragging `grip` of `start` from `from` to `to`. A corner scales about the opposite corner. */
export function dragImageGrip(start: Frame, grip: ImageGrip, from: Vec2, to: Vec2, snapRotation = false): ImageTransform {
  if (grip.kind === "move") {
    return { x: start.x + to.x - from.x, y: start.y + to.y - from.y };
  }
  if (grip.kind === "rotate") {
    const angle = (pt: Vec2): number => Math.atan2(pt.y - start.y, pt.x - start.x);
    const rotation = start.rotation + angle(to) - angle(from);
    return { rotation: snapRotation ? Math.round(rotation / ROTATION_SNAP) * ROTATION_SNAP : rotation };
  }
  const [u, v] = CORNERS[grip.index]!;
  const corner = imagePoint(start, u, v);
  const anchor = imagePoint(start, -u, -v);
  const diagonal = { x: corner.x - anchor.x, y: corner.y - anchor.y };
  const along = ((to.x - anchor.x) * diagonal.x + (to.y - anchor.y) * diagonal.y) / (diagonal.x ** 2 + diagonal.y ** 2);
  const scale = Math.max(along, MIN_IMAGE_SIDE / Math.min(start.width, start.height));
  return {
    x: anchor.x + (start.x - anchor.x) * scale,
    y: anchor.y + (start.y - anchor.y) * scale,
    width: start.width * scale,
    height: start.height * scale,
  };
}

/** Moves, scales and rotates the active image layer; each drag is one undo step. */
export class ImageTransformTool {
  private readonly ctx: EditorContext;
  private drag: { readonly start: ImageLayer; readonly grip: ImageGrip; readonly from: Vec2 } | null = null;

  constructor(ctx: EditorContext) {
    this.ctx = ctx;
  }

  /** The active layer when it is an image that can be seen, else null. */
  activeImage(): ImageLayer | null {
    const layer = getActiveLayer(this.ctx.doc.getState().document);
    return layer.kind === "image" && layer.visible ? layer : null;
  }

  down(worldPt: Vec2, pickRadiusPx: number): void {
    const image = this.activeImage();
    const { zoom } = this.ctx.transient.getState().camera;
    const grip = image && pickImageGrip(image, worldPt, pickRadiusPx / zoom, zoom);
    if (!image || !grip) {
      return;
    }
    this.drag = { start: image, grip, from: worldPt };
    this.ctx.doc.getState().beginTransaction();
  }

  move(worldPt: Vec2, snapRotation: boolean): void {
    if (this.drag === null) {
      return;
    }
    const { start, grip, from } = this.drag;
    const doc = this.ctx.doc.getState();
    doc.updateDocumentLive(withImageTransform(doc.document, start.id, dragImageGrip(start, grip, from, worldPt, snapRotation)));
  }

  up(): void {
    if (this.drag !== null) {
      this.drag = null;
      this.ctx.doc.getState().commitTransaction();
    }
  }

  /** Forget the drag; the caller cancels the transaction. */
  cancel(): void {
    this.drag = null;
  }
}
