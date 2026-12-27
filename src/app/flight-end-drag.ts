/**
 * Dragging the end of the flight along the timeline (flight-end.ts): what a move of the pointer makes of the length.
 * Pure: no DOM. Lengths are s; `a` is the flight's start and a scale [w0, w1] is absolute time.
 *
 * The scale stands still while the end is dragged back over it. The end is the scale's right edge, so there is no room
 * to drag it on: held past the edge, the flight grows for as long as it is held, faster the farther out, and the scale
 * grows along. Back over the scale, it stands still again as it is then.
 */
import { limitDuration, type DurationLimits } from './duration-parts';

const SNAPS = [60, 300, 600, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 5 * 86400, 10 * 86400, 50 * 86400];
/** Least width of a step, px. */
const SNAP_PX = 2;
/** Growth of the scale's span per second held past the edge: next to it, and at FAR_PX out or more. */
const SLOW = 0.12, FAST = 1.4, FAR_PX = 110;
/** So far past the edge nothing grows yet, px. */
export const EDGE_PX = 5;

/** The step a dragged length goes by: a round one that is a few pixels wide. */
export function lengthStep(secondsPerPx: number): number {
  return SNAPS.find((s) => s >= SNAP_PX * secondsPerPx) ?? SNAPS[SNAPS.length - 1];
}

/** The length with the pointer `dx` px from the scale's right edge (at most 0), as it is on this scale. */
export function draggedLength(dx: number, a: number, [w0, w1]: readonly [number, number], width: number): number {
  const perPx = (w1 - w0) / Math.max(1, width);
  if (dx >= 0) return w1 - a;
  const step = lengthStep(perPx);
  return Math.round((w1 - a + dx * perPx) / step) * step;
}

/** The scale's right edge after `dt` s held `dx` px past it. */
export function grownEdge(dx: number, dt: number, [w0, w1]: readonly [number, number]): number {
  const out = Math.min(1, (dx - EDGE_PX) / (FAR_PX - EDGE_PX));
  if (!(out > 0)) return w1;
  return w0 + (w1 - w0) * Math.exp((SLOW + (FAST - SLOW) * out * out) * dt);
}

/** A length that has grown to `t`, on a round step of its scale and within what it can be. */
export function grownLength(t: number, was: number, limits: DurationLimits, secondsPerPx: number): { t: number; stopped: 'least' | 'most' | null } {
  const step = lengthStep(secondsPerPx);
  return limitDuration(Math.max(was, Math.round(t / step) * step), was, 1, limits);
}
