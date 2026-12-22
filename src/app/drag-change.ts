/**
 * What a gizmo drag has changed since the grab, as the map's labels say it: "Apoapsis 6,197 km alt  +485 km". Pure.
 * main.ts keeps the values at the grab and says which apsides are compared.
 */
import { changeFrom, fromSurface } from './units';

/** The height of an apsis, m above the body's surface. */
export interface ApsisHeight {
  body: string;
  altitude: number;
}

const minus = (s: string) => s.replace('-', '−');

/** A label's text with the change since the grab; as it is when there was no such point then, or it was another body's. */
export function withChange(text: string, now: ApsisHeight, then: ApsisHeight | undefined): string {
  return then && then.body === now.body ? `${text}\u2002${changeFrom(then.altitude, now.altitude, now.body)}` : text;
}

/**
 * Radius (m) of the periapsis of the two-body orbit through a state relative to a body (x y z vx vy vz): where a flight that ends at the
 * surface or the atmosphere was heading.
 */
export function periapsisRadius(rel: ArrayLike<number>, gm: number): number {
  const [x, y, z, vx, vy, vz] = Array.from(rel);
  const h2 = (y * vz - z * vy) ** 2 + (z * vx - x * vz) ** 2 + (x * vy - y * vx) ** 2;
  const energy = (vx * vx + vy * vy + vz * vz) / 2 - gm / Math.hypot(x, y, z);
  return h2 / gm / (1 + Math.sqrt(Math.max(0, 1 + (2 * energy * h2) / (gm * gm))));
}

/** "Periapsis −320 km alt", of a periapsis the flight never gets to. */
export const lostPeriapsis = (p: ApsisHeight): string => minus(`Periapsis ${fromSurface(p.altitude, p.body)}`);
