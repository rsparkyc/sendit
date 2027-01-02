/**
 * Where a flyby can send a spacecraft: the Tisserand graph's math. An orbit about the central body is a point
 * (periapsis, apoapsis), whatever that body is; "planet" here is whatever goes around it. A ballistic pass of a planet keeps v-infinity and only turns it, so all it can reach is one curve; how far
 * along depends on how much the planet can bend the path (flyby.ts maxTurn, at the lowest safe radius).
 *
 * The direction of v-infinity is given as in flyby.ts: the pump angle from the planet's velocity (it alone sets the
 * orbit's energy, so its period), and the crank angle about that velocity (it tilts the orbit, and moves periapsis and
 * apoapsis only a little).
 *
 * What is exact and what is not:
 *  - A curve through a pass that is flown (`meetingAt`: the planet's real position and velocity then, the real incoming
 *    v-infinity) is exact for two-body orbits, at that place. A resonant return comes back to it, so it still holds there.
 *  - A curve for a planet in general (`circular`) takes its orbit as a circle in one plane with the others.
 *  - What v-infinity would be at another planet (`arrivalLeast`) depends on where on its ellipse that is met, and on
 *    the angle between the planes, and says nothing about whether the planet is there at the time. So it is a lower
 *    limit, a strict one. The porkchop plots, which use the real positions, have the last word.
 *
 * Planning aid only (docs/rust-and-typescript.md): nothing here is scored. Units: SI, rad.
 */
import { maxTurn } from './flyby';
import { cross, dot, norm, orbitThrough, pathThrough, unit, type Orbit, type ReadVec3, type Vec3 } from './kepler';

export { orbitThrough, type Orbit };

/** Where and how fast a planet is when it is met, relative to the central body. */
export interface Meeting { r: ReadVec3; v: ReadVec3 }

/** m periods of the planet during n revolutions of the spacecraft. */
export interface Ratio { m: number; n: number }

export const orbitPeriod = (o: Orbit, mu: number): number => 2 * Math.PI * Math.sqrt(((o.rp + o.ra) / 2) ** 3 / mu);

/** A planet on a circular orbit of radius a. */
export const circular = (a: number, mu: number): Meeting => ({ r: [a, 0, 0], v: [0, Math.sqrt(mu / a), 0] });

/** The planet's velocity, away from the central body in the planet's plane, and north of it (flyby.ts resonantLeg's axes). */
function axes({ r, v }: Meeting): [Vec3, Vec3, Vec3] {
  const x = unit(v);
  const n = unit(cross(r, v));
  return [x, unit(cross(x, n)), n];
}

/** A v-infinity vector at a planet: its size, pump and crank. */
export function meetingAt(at: Meeting, vInf: ReadVec3): { w: number; pump: number; crank: number } {
  const [x, y, n] = axes(at);
  const w = norm(vInf);
  return { w, pump: Math.acos(Math.max(-1, Math.min(1, dot(vInf, x) / w))), crank: Math.atan2(dot(vInf, n), dot(vInf, y)) };
}

/** The orbit after leaving a planet with v-infinity w in a direction; null when it escapes. */
export function orbitAt(at: Meeting, w: number, pump: number, crank: number, mu: number): Orbit | null {
  const [x, y, n] = axes(at);
  const [c, s] = [w * Math.cos(pump), w * Math.sin(pump)];
  const [cy, cn] = [s * Math.cos(crank), s * Math.sin(crank)];
  return orbitThrough(at.r, [0, 1, 2].map((k) => at.v[k] + c * x[k] + cy * y[k] + cn * n[k]), mu);
}

/** How many orbits `turning` gives. */
export const TURN_POINTS = 65;
/**
 * The orbits between the one a planet is met on and the one it is left on, as a pass turns v-infinity from `vIn` to `vOut` the short way: both
 * ends are exactly those, and all between are on the curve of constant v-infinity (a burn in the pass changes its size evenly along the way). Of one
 * that escapes `ra` is Infinity. Empty when it says no way: not known, or straight back.
 */
export function turning(at: Meeting, vIn: ReadVec3, vOut: ReadVec3, mu: number): Orbit[] {
  const [a, b] = [norm(vIn), norm(vOut)];
  if (!(a > 0 && b > 0 && Number.isFinite(a + b))) return [];
  const angle = Math.acos(Math.max(-1, Math.min(1, dot(vIn, vOut) / (a * b)))), s = Math.sin(angle);
  if (angle > 1 && s < 1e-6) return [];
  return Array.from({ length: TURN_POINTS }, (_, i) => {
    const t = i / (TURN_POINTS - 1), w = a + (b - a) * t;
    const [p, q] = s < 1e-6 ? [1 - t, t] : [Math.sin((1 - t) * angle) / s, Math.sin(t * angle) / s];
    return pathThrough(at.r, [0, 1, 2].map((k) => at.v[k] + w * ((p * vIn[k]) / a + (q * vOut[k]) / b)) as unknown as Vec3, mu);
  });
}

export interface CurvePoint extends Orbit { pump: number }

/** The closed orbits of constant v-infinity w at a planet, by pump angle over [lo, hi], in n even steps. */
export function curve(at: Meeting, w: number, crank: number, mu: number, lo = 0, hi = Math.PI, n = 90): CurvePoint[] {
  const out: CurvePoint[] = [];
  for (let i = 0; i <= n; i++) {
    const pump = lo + ((hi - lo) * i) / n;
    const o = orbitAt(at, w, pump, crank, mu);
    if (o) out.push({ pump, ...o });
  }
  return out;
}

/**
 * Pump angles at which v-infinity w at a planet on a circle (speed vP) gives a closed orbit that goes around as the planet does.
 * Below them it escapes; above them (only where w is more than vP) it goes around backward, which periapsis and apoapsis do not
 * tell: those orbits have the places of others, met at another v-infinity. Null when there are none (from w = √3 vP on).
 */
export function progradePumps(vP: number, w: number): [number, number] | null {
  const lo = Math.acos(Math.max(-1, Math.min(1, (vP * vP - w * w) / (2 * w * vP))));
  const hi = w > vP ? Math.acos(-vP / w) : Math.PI;
  return lo < hi ? [lo, hi] : null;
}

/**
 * Pump angles one ballistic pass can leave at, arriving at `pump`: the most it can turn (muP: the planet's GM, rMin: the
 * lowest safe radius) either way. It is that much only when the whole turn goes into the pump angle, with the crank kept.
 */
export function onePass(w: number, pump: number, muP: number, rMin: number): [number, number] {
  const most = maxTurn(w, muP, rMin);
  return [Math.max(0, pump - most), Math.min(Math.PI, pump + most)];
}

/** How many ballistic passes it takes from one pump angle to another (at least one). */
export const passesNeeded = (w: number, from: number, to: number, muP: number, rMin: number): number =>
  Math.max(1, Math.ceil(Math.abs(to - from) / maxTurn(w, muP, rMin) - 1e-9));

/** The pump angles at which the spacecraft comes back to the planet: those of `ratios` that v-infinity w allows. */
export function resonancePumps<R extends Ratio>(at: Meeting, w: number, mu: number, ratios: readonly R[]): (R & { pump: number })[] {
  const r = norm(at.r);
  const vP = norm(at.v);
  const aP = 1 / (2 / r - (vP * vP) / mu);
  return ratios.flatMap((q) => {
    const v2 = mu * (2 / r - 1 / (aP * Math.cbrt((q.m / q.n) ** 2)));
    const c = (v2 - vP * vP - w * w) / (2 * w * vP);
    return Math.abs(c) <= 1 ? [{ ...q, pump: Math.acos(c) }] : [];
  });
}

// -- Another planet -----------------------------------------------------------------

/** Speeds on an orbit at distance r: along the radius (squared) and across it. */
function speeds(o: Orbit, r: number, mu: number): [number, number] {
  const h2 = (2 * mu * o.rp * o.ra) / (o.rp + o.ra);
  return [Math.max(0, mu * (2 / r - 2 / (o.rp + o.ra)) - h2 / (r * r)), Math.sqrt(h2) / r];
}

/** The slowest a planet can be met from an orbit, m/s: anywhere, and where the planet is nearest to and farthest from the central body (null: the orbit does not come there). */
export interface Arrival { least: number; near: number | null; far: number | null }

/**
 * The least v-infinity on meeting planet `p` (its own ellipse) from orbit `o`, or null when the orbit does not come to
 * the planet's distance. It is for both in one plane and both going out or both going in. A tilt between the planes, or
 * one going out and the other in, only adds, so no real meeting from that orbit is slower; many are a good deal faster.
 */
export function arrivalLeast(o: Orbit, p: Orbit, mu: number, n = 24): Arrival | null {
  const a = Math.max(o.rp, p.rp);
  const b = Math.min(o.ra, p.ra);
  if (!(a <= b)) return null;
  const at = (r: number): number => {
    const [u1, t1] = speeds(o, r, mu);
    const [u2, t2] = speeds(p, r, mu);
    return Math.hypot(Math.sqrt(u1) - Math.sqrt(u2), t1 - t2);
  };
  let least = Math.min(at(a), at(b));
  // (Closer together toward the ends, where a radial speed changes like a square root.)
  for (let i = 1; i < n; i++) least = Math.min(least, at(a + ((b - a) * (1 - Math.cos((Math.PI * i) / n))) / 2));
  return { least, near: a === p.rp ? at(a) : null, far: b === p.ra ? at(b) : null };
}

/**
 * v-infinity at a planet on a circular orbit of radius a, in one plane with orbit `o` (Tisserand's relation), or null when the
 * orbit does not come to it.
 */
export function vInfAt(o: Orbit, a: number, mu: number): number | null {
  if (!(o.rp <= a && o.ra >= a)) return null;
  const p = (2 * o.rp * o.ra) / (o.rp + o.ra);
  return Math.sqrt(Math.max(0, (mu / a) * (3 - (2 * a) / (o.rp + o.ra) - 2 * Math.sqrt(p / a))));
}

/** The direction of that v-infinity: its pump angle. */
export function pumpAt(o: Orbit, a: number, mu: number): number {
  const vP = Math.sqrt(mu / a);
  const w = vInfAt(o, a, mu) ?? NaN;
  const v2 = mu * (2 / a - 2 / (o.rp + o.ra));
  return Math.acos(Math.max(-1, Math.min(1, (v2 - vP * vP - w * w) / (2 * w * vP))));
}

/**
 * The orbit that meets one planet (circular, radius a1) at v-infinity w1 and another (a2) at w2, or null when there is none:
 * where two lines of the graph cross. Tisserand's relation is linear in 1/a and the root of the semi-latus rectum.
 */
export function orbitMeeting(a1: number, w1: number, a2: number, w2: number, mu: number): Orbit | null {
  // a_i X + 2 Y / sqrt(a_i) = 3 - w_i^2 a_i / mu
  const [k1, k2] = [3 - (w1 * w1 * a1) / mu, 3 - (w2 * w2 * a2) / mu];
  const [q1, q2] = [2 / Math.sqrt(a1), 2 / Math.sqrt(a2)];
  const det = a1 * q2 - a2 * q1;
  const X = (k1 * q2 - k2 * q1) / det;
  const Y = (a1 * k2 - a2 * k1) / det;
  const e2 = 1 - Y * Y * X;
  if (!(X > 0 && Y > 0 && e2 >= 0)) return null;
  const e = Math.sqrt(e2);
  const o = { rp: (1 - e) / X, ra: (1 + e) / X };
  // (Both must be on the orbit's way, to rounding: two circles' lines can cross at a point only one of them can be met from.)
  return o.rp <= Math.min(a1, a2) * (1 + 1e-9) && o.ra >= Math.max(a1, a2) * (1 - 1e-9) ? o : null;
}
