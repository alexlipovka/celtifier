import { dist } from "../../core/index.ts";
import type { Vec2 } from "../../core/index.ts";
import type { PointerKind } from "../../editor/transientStore.ts";

const TAP_MAX_MS = 300;
const TAP_SLOP_PX = 10;
const MIN_TAP_FINGERS = 2;
const MAX_TAP_FINGERS = 3;

export type TapFingers = 2 | 3;

/**
 * Recognises a quick tap with two or three fingers. A gesture lasts from the first pointer down until
 * every pointer is up; once it breaks a rule it stays ruled out until then.
 */
export class TapGestureRecognizer {
  private readonly downPts = new Map<number, Vec2>();
  private fingers = 0;
  private lifted = false;
  private ruledOut = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Whether enough fingers have landed for a tap and lifting them now would still make one. */
  get pending(): boolean {
    return !this.ruledOut && this.fingers >= MIN_TAP_FINGERS;
  }

  pointerDown(pointerId: number, pointerType: PointerKind, pt: Vec2): void {
    if (this.downPts.size === 0) {
      this.reset();
      this.timer = setTimeout(() => this.ruleOut(), TAP_MAX_MS);
    }
    this.downPts.set(pointerId, pt);
    this.fingers++;
    if (pointerType !== "touch" || this.lifted || this.fingers > MAX_TAP_FINGERS) {
      this.ruleOut();
    }
  }

  pointerMove(pointerId: number, pt: Vec2): void {
    const downPt = this.downPts.get(pointerId);
    if (downPt !== undefined && dist(downPt, pt) > TAP_SLOP_PX) {
      this.ruleOut();
    }
  }

  /** Returns how many fingers tapped when this lift completes a tap, else null. */
  pointerUp(pointerId: number): TapFingers | null {
    if (!this.downPts.delete(pointerId)) {
      return null;
    }
    this.lifted = true;
    if (this.downPts.size > 0) {
      return null;
    }
    const tapped = this.pending ? (this.fingers as TapFingers) : null;
    this.reset();
    return tapped;
  }

  pointerCancel(pointerId: number): void {
    this.ruleOut();
    this.pointerUp(pointerId);
  }

  dispose(): void {
    this.downPts.clear();
    this.reset();
  }

  private ruleOut(): void {
    this.ruledOut = true;
    this.clearTimer();
  }

  private reset(): void {
    this.clearTimer();
    this.fingers = 0;
    this.lifted = false;
    this.ruledOut = false;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
