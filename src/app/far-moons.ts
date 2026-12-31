/**
 * Which moons the map leaves out when zoomed far out (pure): a moon whose orbit is only a few pixels across is one
 * point with its planet, and the planet's name is enough. It then has no name, no dot, and is not what a click picks.
 *
 * It goes by the size of the orbit at the planet's distance from the camera, not by the gap between the two on the
 * screen: that gap closes each time the moon passes in front of its planet or behind it, and the name would blink.
 * So the outer moons come back first as the view zooms in. Planets (what orbits the root) are always kept.
 */

/**
 * Radius of a moon's orbit on the screen, px, from which it is shown on its own. By then its name nearly always fits
 * beside it; at 20 px every second name of Saturn's inner moons, seen at a slant, still needs a leader line out of the pile.
 */
export const MOON_ORBIT_PX = 28;

export interface FarMoonInputs {
  /** Parent index of every body (-1 for the root). */
  readonly parents: readonly number[];
  /** Radius of body i's orbit about its parent on the screen, px. */
  readonly orbitPx: (i: number) => number;
  /** Bodies always shown: the focus, the target, the frame's center. Indices that are no body are ignored. */
  readonly keep: readonly (number | null)[];
}

/** For every body, whether it is a moon to leave out. */
export function farMoons({ parents, orbitPx, keep }: FarMoonInputs): boolean[] {
  return parents.map((p, i) => p >= 0 && parents[p] >= 0 && !keep.includes(i) && orbitPx(i) < MOON_ORBIT_PX);
}
