/**
 * The orbit a flyby chain captures into at its last stop, as a player thinks of it: the altitudes of its lowest and its
 * highest point. What it may be, what it is to begin with, and what the planning code (kepler.ts captureDv) takes of it.
 */
import { BODY_DATA } from './physics';
import { captureDv, minFlybyAltitude, type ArrivalOrbit } from './planning-layer';
import { bandFromCenter, bodyRadius, fromSurface } from './units';

/** Altitudes above the body's reference radius, m. */
export interface CaptureOrbit {
  periapsis: number;
  apoapsis: number;
}

export type CaptureShape = 'circular' | 'ellipse';

const bodyOf = (id: string) => BODY_DATA.find((b) => b.id === id)!;
export const shapeOf = (c: CaptureOrbit): CaptureShape => (c.apoapsis === c.periapsis ? 'circular' : 'ellipse');

/** What is wrong with an orbit around a body: an altitude too low or too high, with the limit it passes, m. Null: nothing. `soi`: the radius of its sphere of influence, m. */
export function captureFault(id: string, c: CaptureOrbit, soi: number): { what: 'low' | 'crossed' | 'far'; limit: number } | null {
  const b = bodyOf(id);
  const least = minFlybyAltitude(b);
  if (!(c.periapsis >= least)) return { what: 'low', limit: least };
  if (!(c.apoapsis >= c.periapsis)) return { what: 'crossed', limit: c.periapsis };
  if (!(b.referenceRadius + c.apoapsis < soi)) return { what: 'far', limit: soi - b.referenceRadius };
  return null;
}

/** An apoapsis stays within this part of the sphere of influence where nobody asked for more: farther out the pull of what the body goes around soon changes the orbit, and a burn into it is hard to find (flown at Jupiter: 5 million km, but not 10). */
const FAR = 0.15;
/** What a loose orbit may take at most above the loosest there is, m/s: about what one of ten times the body's radius takes at the Earth. */
const ABOVE_LOOSEST = 600;

/** Altitudes in round figures: 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 times a power of ten. */
const ROUND = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

/**
 * A periapsis with room under it, m: a loose orbit does not come back to quite the height it was captured at. Flown at Jupiter,
 * which is flattened: 550 to 650 km lower, 0.9 % of its radius, so that one at the lowest safe altitude ends below it.
 */
function roomUnder(id: string, periapsis: number): number {
  const least = minFlybyAltitude(bodyOf(id));
  const p = least + Math.min(least, 0.01 * bodyOf(id).referenceRadius);
  const step = 10 ** (Math.floor(Math.log10(p)) - 1);
  return Math.max(periapsis, Math.ceil(p / step) * step);
}

/** The same orbit with its apoapsis higher, m, at round altitudes, nearest first, as far out as it is sure to stay an orbit; and its periapsis, if there is no room under it, a little higher. */
export function looserOrbits(id: string, c: CaptureOrbit, soi: number): CaptureOrbit[] {
  const most = Math.min(FAR * soi - bodyOf(id).referenceRadius, 1e13);
  const out: CaptureOrbit[] = [];
  const periapsis = roomUnder(id, c.periapsis);
  for (let p = 10 ** Math.floor(Math.log10(Math.max(c.apoapsis, 1e3))); p <= most; p *= 10) {
    for (const k of ROUND) if (k * p > 1.001 * Math.max(c.apoapsis, periapsis) && k * p <= most) out.push({ periapsis, apoapsis: Math.round(k * p) });
  }
  return out;
}

/** The burn into the orbit at its periapsis, were it all done at once, from a speed far away of `vInf`, m/s. */
export function captureBurn(id: string, c: CaptureOrbit, vInf: number): number {
  const b = bodyOf(id);
  const o = arrivalOrbit(id, c);
  return o.kind === 'flyby' ? 0 : captureDv(vInf, b.gm, b.referenceRadius + c.periapsis, o.eccentricity);
}

/** The apoapsis from which on a burn at the periapsis takes no more than `ABOVE_LOOSEST` beyond the loosest orbit, m altitude, to two figures. */
function looseFrom(id: string, periapsis: number): number {
  const b = bodyOf(id);
  const rp = b.referenceRadius + periapsis;
  const q = (1 - ABOVE_LOOSEST / Math.sqrt((2 * b.gm) / rp)) ** 2;
  const alt = (rp * q) / (1 - q) - b.referenceRadius;
  if (!(alt > 0)) return 0;
  const p = 10 ** (Math.floor(Math.log10(alt)) - 1);
  return Math.floor(alt / p) * p;
}

/**
 * An orbit to begin with. Circular: 500 km up, as a chain without a capture passes its last stop (chain-apply.ts), or twice the lowest safe
 * altitude, which leaves room for the approach to be a little off. Ellipse: from there up to about ten times the body's
 * radius, where most of what a loose orbit saves has been saved, and at most half way to the edge of the sphere of
 * influence, so that it stays an orbit. Where the body's gravity is so strong that such an orbit still takes thousands of
 * m/s (at a giant planet, 3,100 at Jupiter), it goes up to where it takes within 600 m/s of the loosest. (A small moon's ends a few hundred km up: there, as high as leaves room in it.)
 */
export function defaultCapture(id: string, shape: CaptureShape, soi: number): CaptureOrbit {
  const b = bodyOf(id);
  const least = minFlybyAltitude(b);
  const room = soi - b.referenceRadius;
  const periapsis = Math.max(least, Math.min(Math.max(500e3, 2 * least), Math.floor((0.4 * room) / 1e3) * 1e3));
  if (shape === 'circular') return { periapsis, apoapsis: periapsis };
  const apoapsis = Math.max(Math.floor(Math.min(9 * b.referenceRadius, 0.5 * soi - b.referenceRadius) / 1e6) * 1e6, Math.min(looseFrom(id, periapsis), Math.floor((FAR * soi - b.referenceRadius) / 1e6) * 1e6));
  return { periapsis, apoapsis: Math.max(apoapsis, Math.min(2 * periapsis, Math.max(periapsis, 0.8 * room))) };
}

/** The orbit at another last stop: the same altitudes if they are possible there, else that body's own of the same shape. */
export const captureAt = (id: string, c: CaptureOrbit, soi: number): CaptureOrbit => (captureFault(id, c, soi) ? defaultCapture(id, shapeOf(c), soi) : c);

/** "500 km alt", "500 × 21,000 km alt", in the chosen distance convention. */
export function orbitText(id: string, c: CaptureOrbit): string {
  if (Math.round(c.periapsis / 1e3) === Math.round(c.apoapsis / 1e3)) return fromSurface(c.periapsis, id);
  const R = bodyRadius(id);
  return bandFromCenter(R + c.periapsis, R + c.apoapsis, id).replace('–', ' × ');
}

/** For the planning code: null is a flyby. */
export function arrivalOrbit(id: string, c: CaptureOrbit | null): ArrivalOrbit {
  if (!c) return { kind: 'flyby' };
  const R = bodyOf(id).referenceRadius;
  return { kind: 'capture', altitude: c.periapsis, eccentricity: (c.apoapsis - c.periapsis) / (2 * R + c.apoapsis + c.periapsis) };
}
