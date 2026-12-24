/**
 * How much one step of a stepper row (tuner.ts) is: the choice every row shares, the modifier keys over it, and what a sideways drag or a
 * mouse wheel makes of its pixels. Pure: no DOM.
 */

/** Which of a value's three step sizes: 0 fine, 1 medium, 2 coarse. */
export type StepLevel = 0 | 1 | 2;

/** The level of one click, key or drag: Shift is coarse and Alt is fine, whatever is chosen (as with the W S D A E Q [ ] keys). */
export function levelOf(e: { shiftKey: boolean; altKey: boolean }, chosen: StepLevel): StepLevel {
  return e.shiftKey ? 2 : e.altKey ? 0 : chosen;
}

/** Sideways drag for one step, px: a long drag is a large change and a short one a small one. */
export const PX_PER_STEP = 12;

/** A drag's pixels so far, given out as whole steps; the rest is kept for the next move. */
export class DragSteps {
  private acc = 0;

  /** Moved by `px` (right is positive): whole steps to take now. */
  move(px: number): number {
    this.acc += px;
    const steps = Math.trunc(this.acc / PX_PER_STEP);
    this.acc -= steps * PX_PER_STEP;
    return steps + 0;
  }
}

/** A wheel event of at least this many px is a notch of a mouse wheel; smaller ones (a trackpad) add up to one. */
const NOTCH_PX = 50;

/** Wheel events as whole steps, up is positive: one for each notch of a mouse wheel, one per 50 px of a trackpad. */
export class WheelSteps {
  private acc = 0;

  /** With Shift held some browsers report the wheel sideways, so either axis counts. */
  turn(e: { deltaX: number; deltaY: number; deltaMode: number }): number {
    const px = -(e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1);
    if (Math.abs(px) >= NOTCH_PX) {
      this.acc = 0;
      return Math.sign(px) * Math.max(1, Math.round(Math.abs(px) / 120));
    }
    if (px * this.acc < 0) this.acc = 0;
    this.acc += px;
    const steps = Math.trunc(this.acc / NOTCH_PX);
    this.acc -= steps * NOTCH_PX;
    return steps + 0;
  }
}
