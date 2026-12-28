/**
 * How an orbit moves over its body's ground, and the frame of the map it holds still in (#265): from the orbit's own
 * numbers, so an orbit shaped by hand is told as a preset is. Pure.
 */
import type { FrameSpec } from './frames';
import type { V3 } from './orbit-elements';
import type { Motion } from './virtual-orbit';

const DEG = Math.PI / 180, TAU = 2 * Math.PI, DAY = 86400;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A body's turning at an instant: rad/s about its north pole (negative: the other way) and its prime meridian (unit, ICRF; null: none known). */
export interface Turning { pole: V3; spin: number; meridian: V3 | null }

/** East longitude, -180..180, of a place about a body. */
export function longitude(rel: ArrayLike<number>, { pole: z, meridian: x }: Turning): number {
  if (!x) return NaN;
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return Math.atan2(dot(rel, y), dot(rel, x)) / DEG;
}

/** How fast an orbit goes round its body's ground on average, rad/s east. */
export function driftRate(m: Motion, spin: number): number {
  const onward = TAU / m.period + m.drift.peri;
  return m.drift.node + (m.orbit.incDeg <= 90 ? onward : -onward) - spin;
}

export interface OverGround {
  /** Under the craft, degrees east. */
  lonDeg: number;
  /** On average, degrees east a day, and for each turn of the body. */
  dayDeg: number;
  turnDeg: number;
  /** From the equator, 0..90°, and the eccentricity: how far it swings about its place. */
  tiltDeg: number;
  e: number;
}

/** An orbit against the ground at t; null: its body does not turn as far as is known. */
export function overGround(m: Motion, t: number, g: Turning): OverGround | null {
  if (!g.spin || !g.meridian) return null;
  const w = driftRate(m, g.spin);
  return { lonDeg: longitude(m.at(t), g), dayDeg: (w * DAY) / DEG, turnDeg: (360 * w) / Math.abs(g.spin), tiltDeg: Math.min(m.orbit.incDeg, 180 - m.orbit.incDeg), e: m.e };
}

/** Over one place for good: it stays within about a tenth of a degree of it, and moves off by less than that each turn. */
export const isSlot = (x: OverGround): boolean => x.tiltDeg < 0.15 && x.e < 0.0013 && Math.abs(x.turnDeg) < 0.1;
/** Nearly so: what a craft on its way to such a place, or drifting past it, is like. */
export const nearSlot = (x: OverGround): boolean => x.tiltDeg <= 10 && x.e <= 0.05 && Math.abs(x.turnDeg) <= 10;
/** Near enough that its drift over the ground means something: the readout has it then. */
export const slowOverGround = (x: OverGround): boolean => x.e <= 0.3 && Math.abs(x.turnDeg) <= 90;

/**
 * The longitude an orbit that goes round once for each turn of its body loops over: a figure eight about it, or a stretch
 * of it under the apoapsis. Null: it is not one, or it stays over a place as it is.
 */
export function loopLon(m: Motion, t: number, g: Turning): number | null {
  const x = overGround(m, t, g), r = x && !isSlot(x) && Math.abs(x.turnDeg) < 1 && m.orbit.incDeg < 90 ? repeats(m, g.spin) : null;
  if (!r || r.revs !== 1 || r.turns !== 1) return null;
  // As far along in time, from the node, as a craft that goes round evenly in the equator: that one stays over the place.
  const E = m.E(t), dt = (t - m.orbit.epoch) / DEG, on = m.orbit.raanDeg + m.orbit.argPeDeg + (m.drift.node + m.drift.peri) * dt + (E - m.e * Math.sin(E)) / DEG;
  const o = (m.orbit.raanDeg * DEG), at = [0, 1, 2].map((k) => Math.cos(on * DEG - o) * m.node[k] + Math.sin(on * DEG - o) * m.flat[k]);
  return longitude(at, g);
}

/** "81.0° W". */
export function lonText(d: number, digits = 1): string {
  const x = Math.abs(((d + 540) % 360) - 180).toFixed(digits);
  return `${x}° ${Number(x) === 0 || Number(x) === 180 ? '' : ((d + 540) % 360) - 180 < 0 ? 'W' : 'E'}`.trimEnd();
}
/** "1.2° a day east", or that there is none to speak of. */
export function driftText(dayDeg: number): string {
  const x = Math.abs(dayDeg).toFixed(1);
  return Number(x) === 0 ? 'less than 0.1° a day' : `${x}° a day ${dayDeg > 0 ? 'east' : 'west'}`;
}

/** Turns of an orbit, in turns of the axes it is drawn in. */
export interface Repeat { revs: number; turns: number }

/**
 * Whether an orbit comes back over the same places in axes turning at `spin` about its body's pole after a few
 * revolutions, within a degree: after how many. (Longer repeats are there too, but their paths wind into a ball.)
 */
export function repeats(m: Motion, spin: number): Repeat | null {
  const rev = TAU / (TAU / m.period + m.drift.peri), w = Math.abs(spin - m.drift.node);
  for (let turns = 1; turns <= 3; turns++) {
    const revs = Math.round((turns * TAU) / w / rev);
    if (revs >= 1 && revs <= 4 && Math.abs(revs * rev * w - turns * TAU) < DEG) return { revs, turns };
  }
  return null;
}

/** Of the Sun's own pace round the body's sky, how far off a plane that keeps up with it may be: about 7° a year. */
const SUN_PACE = 0.02;

/**
 * The kind of frame an orbit holds still in: over the ground if it comes back over the same places, with the Sun if its
 * plane follows that (`sunRate`, rad/s; null: the body has no such frame), else against the stars.
 */
export function stillIn(m: Motion, spin: number, sunRate: number | null): Extract<FrameSpec['kind'], 'surface' | 'sunward' | 'inertial'> {
  if (spin && repeats(m, spin)) return 'surface';
  return sunRate && Math.abs(m.drift.node / sunRate - 1) < SUN_PACE ? 'sunward' : 'inertial';
}
