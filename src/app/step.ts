/**
 * How much one step of a stepper row (tuner.ts) is: the choice every row shares, the modifier keys over it, and what a sideways drag or a
 * mouse wheel makes of its pixels; and where a step stops. Pure: no DOM.
 */

/**
 * Which of `count` step sizes, smallest first, one click, key or drag takes: the chosen one, with Shift the next larger
 * and with Alt the next smaller, as far as there is one. (The map's keys have three fixed sizes: shortcuts.ts stepLevel.)
 */
export function levelOf(e: { shiftKey: boolean; altKey: boolean }, chosen: number, count: number): number {
  return e.shiftKey ? Math.min(chosen + 1, count - 1) : e.altKey ? Math.max(chosen - 1, 0) : chosen;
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

/** The least and the most a value can be. */
export type Limits = readonly [number, number];

/**
 * Where a value set to t from `was` ends up, and which limit it stopped at, if it did. `dir`: the way of a step, 0:
 * set outright. A step of a value that is past a limit already (an old plan's) never takes it the other way.
 */
export function limitTo(t: number, was: number, dir: number, [least, most]: Limits): { t: number; stopped: 'least' | 'most' | null } {
  const to = Math.max(least, Math.min(most, t));
  return { t: (to - was) * dir < 0 ? was : to, stopped: to === t ? null : t < least ? 'least' : 'most' };
}
