/**
 * Body lookup and per-body planning constants. Bodies are always found by id or
 * name, never by a fixed index (the body list grows as moons are added).
 */
import type { BodyData } from '../physics/solar-system';

/** Index of the body whose id or name matches `key` (case-insensitive). Throws if none. */
export function findBody(bodies: readonly BodyData[], key: string): number {
  const k = key.toLowerCase();
  let i = bodies.findIndex((b) => b.id.toLowerCase() === k);
  if (i < 0) i = bodies.findIndex((b) => b.name.toLowerCase() === k);
  if (i < 0) throw new Error(`unknown body "${key}"`);
  return i;
}

/** A body as the planner takes it. `atmosphere`: the height of its atmosphere's top above the reference radius, m (0: it has none). */
export type PlanningBody = BodyData & { atmosphere?: number };

/**
 * Lowest altitude a flyby should use, m above the reference radius, for bodies it is known for: the top of the
 * sensible atmosphere (drag / heating) where there is one. Planning numbers, rounded generously. Jupiter's value
 * ignores radiation, which is a separate, much larger constraint in practice. Any other body's follows from its
 * data (`minFlybyAltitude`).
 */
export const MIN_FLYBY_ALTITUDE: Readonly<Record<string, number>> = {
  venus: 250e3,
  earth: 200e3,
  mars: 150e3,
  jupiter: 1000e3,
  saturn: 1000e3,
  uranus: 1000e3,
  neptune: 1000e3,
  // (Its atmosphere is entered at 1,270 km: what the rule below gives for that.)
  titan: 1525e3,
  pluto: 100e3,
  triton: 50e3,
};

/** Up to a whole 5 km. */
const round5 = (h: number): number => Math.ceil(h / 5e3 - 1e-9) * 5e3;
/** Over an airless surface: this part of the radius (mountains, and what the path of a real flight is off by), and at least so much, m. */
const AIRLESS = 0.02;
const AIRLESS_LEAST = 25e3;
/** A body that holds on to its gas (escape speed at the surface, m/s) is taken to have an atmosphere up to this part of its radius, unless its data says. */
const HOLDS_GAS = 5e3;
const GAS = 0.04;

/** Lowest altitude a flyby should use, m: as listed, or from the body's data, and then never the bare surface. */
export function minFlybyAltitude(b: PlanningBody): number {
  const listed = MIN_FLYBY_ALTITUDE[b.id];
  if (listed !== undefined) return listed;
  const R = b.referenceRadius;
  const air = b.atmosphere ?? (Math.sqrt((2 * b.gm) / R) >= HOLDS_GAS ? GAS * R : 0);
  return round5(Math.max(AIRLESS_LEAST, AIRLESS * R, air > 0 ? Math.max(air + 50e3, 1.2 * air) : 0));
}

/** Altitude of the circular orbit a departure is taken to start from, m: 200 km, or where that is too low the lowest safe altitude. */
export const parkingAltitude = (b: PlanningBody): number => Math.max(200e3, minFlybyAltitude(b));

const J2000_UNIX_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
/** TT - UTC from 2017 on (32.184 s + 37 leap seconds). TDB - TT (< 2 ms) is ignored. */
const TT_MINUS_UTC = 69.184;

/**
 * Seconds of TDB from J2000 for a UTC calendar date (month 1-12, day may be
 * fractional). Uses the current TT-UTC for all dates; good to ~a minute back
 * to 1972, which is plenty for planning.
 */
export function utcToTdb(year: number, month: number, day: number): number {
  return (Date.UTC(year, month - 1, 1) - J2000_UNIX_MS) / 1000 + (day - 1) * 86400 + TT_MINUS_UTC;
}

/** ISO-like UTC date string (to the minute) for a TDB time. */
export function tdbToIso(t: number): string {
  return new Date(J2000_UNIX_MS + (t - TT_MINUS_UTC) * 1000).toISOString().slice(0, 16) + 'Z';
}
