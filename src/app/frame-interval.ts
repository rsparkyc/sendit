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
