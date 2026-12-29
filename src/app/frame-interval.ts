/** The most one gap counts for, ms: a tab that was hidden or a computer that slept is not a slow frame. */
const LONGEST = 1000;

/**
 * The running average of the time between two frames in a row, ms, with one more `gap` in it. The first gap is the
 * average; 0 means none was measured yet. However slow the frames are, they count: give it only the gap from a drawn
 * frame to the animation frame right after it, not the wait between two frames of a still page.
 */
export function averageInterval(average: number, gap: number): number {
  const g = Math.min(gap, LONGEST);
  return average > 0 ? average * 0.95 + g * 0.05 : g;
}

/** Most of a slow frame that goes to work done in slices, and the longest slice this gives, ms. */
const SLICE_SHARE = 0.2, LONGEST_SLICE = 100;

/**
 * How long a frame spends on work done in slices, ms: `ms` at a good frame rate, more where frames are slow anyway (a map drawn
 * without a graphics card, two frames a second), as the work would otherwise take many times as long there, or never get done.
 */
export const sliceMs = (ms: number, interval: number): number => Math.max(ms, Math.min(LONGEST_SLICE, SLICE_SHARE * interval));
