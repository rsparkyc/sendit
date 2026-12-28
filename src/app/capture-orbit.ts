/**
 * The orbit a flyby chain captures into at its last stop, as a player thinks of it: the altitudes of its lowest and its
 * highest point. What it may be, what it is to begin with, and what the planning code (kepler.ts captureDv) takes of it.
 */
import { BODY_DATA } from './physics';
import { minFlybyAltitude, type ArrivalOrbit } from './planning-layer';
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

/**
 * An orbit to begin with. Circular: 500 km up, as a chain without a capture passes its last stop (chain-apply.ts), or twice the lowest safe
 * altitude, which leaves room for the approach to be a little off. Ellipse: from there up to about ten times the body's
 * radius, where most of what a loose orbit saves has been saved, and at most half way to the edge of the sphere of
 * influence, so that it stays an orbit. (A small moon's ends a few hundred km up: there, as high as leaves room in it.)
 */
export function defaultCapture(id: string, shape: CaptureShape, soi: number): CaptureOrbit {
  const b = bodyOf(id);
  const least = minFlybyAltitude(b);
  const room = soi - b.referenceRadius;
  const periapsis = Math.max(least, Math.min(Math.max(500e3, 2 * least), Math.floor((0.4 * room) / 1e3) * 1e3));
  if (shape === 'circular') return { periapsis, apoapsis: periapsis };
  const apoapsis = Math.floor(Math.min(9 * b.referenceRadius, 0.5 * soi - b.referenceRadius) / 1e6) * 1e6;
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
