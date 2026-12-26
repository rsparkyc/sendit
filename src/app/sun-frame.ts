/**
 * The mean Sun over a body (virtual-presets.ts meanSun), from the bodies' states: what a sun-synchronous orbit keeps its
 * angle to, and what the frame turning with the Sun (frames.ts, `sunward`) turns with. One place, so that the orbit holds
 * still in the frame. Display only.
 */
import { deriveMeta } from './body-meta';
import type { Sunward } from './frames';
import { planeBasis, type V3 } from './orbit-elements';
import { bodyOrientation } from './orientation';
import { BODIES, bodyIndex } from './physics';
import { meanSun, steepSun, type PresetPlace } from './virtual-presets';

const meta = deriveMeta(BODIES);
const SUN = bodyIndex('sun');

/** The planet body i belongs to (itself, if it is one) with all its moons: together they go round the Sun evenly, neither does so alone. */
const FAMILY = BODIES.map((_, i) => {
  const planet = i === SUN || meta[i].parent === SUN ? i : meta[i].parent;
  return i === SUN ? [] : [planet, ...BODIES.flatMap((_, k) => (meta[k].parent === planet ? [k] : []))];
});
/** The bodies the mean Sun over body i is read from. */
export const sunBodies = (i: number): number[] => (i === SUN ? [] : [SUN, ...FAMILY[i]]);

/** The mean Sun over body i's equator; `state(b, k)`: body b's x y z vx vy vz. Null for the Sun. */
export function sunOver(i: number, pole: readonly number[], t: number, state: (b: number, k: number) => number): PresetPlace['sun'] {
  const family = FAMILY[i];
  if (!family.length) return null;
  const mass = family.reduce((s, b) => s + BODIES[b].gm, 0);
  const rel = [0, 1, 2, 3, 4, 5].map((k) => state(SUN, k) - family.reduce((s, b) => s + BODIES[b].gm * state(b, k), 0) / mass);
  return meanSun(BODIES[SUN].gm + mass, rel, pole, t);
}

const M = new Float64Array(9);
const poleAt = (i: number, t: number): V3 | null => (Number.isFinite(bodyOrientation(i, t, M)) ? planeBasis([M[2], M[5], M[8]]).z : null);

/** The axes of the frame turning with the Sun over body i (rows, ICRF): x toward the mean Sun over the equator, z along the north pole. */
export const sunwardAxes: Sunward = (i, t, pos, vel, out) => {
  const pole = hasSunFrame(i) ? poleAt(i, t) : null;
  const sun = pole && sunOver(i, pole, t, (b, k) => (k < 3 ? pos[3 * b + k] : vel[3 * b + k - 3]));
  if (!pole || !sun) return NaN;
  const B = planeBasis(pole), c = Math.cos((sun.angleDeg * Math.PI) / 180), s = Math.sin((sun.angleDeg * Math.PI) / 180);
  for (let k = 0; k < 3; k++) {
    out[k] = c * B.x[k] + s * B.y[k];
    out[3 + k] = -s * B.x[k] + c * B.y[k];
    out[6 + k] = B.z[k];
  }
  return sun.rate;
};

const rates = new Map<number, number | null>();
/** How fast the mean Sun goes round body i's sky about its pole, rad/s; null: it has no frame turning with it (see hasSunFrame). */
export function sunRate(i: number): number | null {
  let x = rates.get(i);
  if (x === undefined) {
    const pole = BODIES[i] && i !== SUN ? poleAt(i, 0) : null;
    const sun = pole && sunOver(i, pole, 0, (b, k) => BODIES[b].state0[k]);
    rates.set(i, (x = sun && !steepSun(sun.tiltDeg) ? sun.rate : null));
  }
  return x;
}
/** Whether body i has such a frame: it turns, and the Sun goes round its sky near enough to its equator to have a side (not Uranus, nor Pluto). */
export const hasSunFrame = (i: number): boolean => sunRate(i) !== null;
