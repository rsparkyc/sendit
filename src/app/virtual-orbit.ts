/**
 * A virtual orbit (#265): an ellipse the player shapes, with a virtual craft on it, to use as the target. Pure, display
 * only: it is no part of the plan, the replay or a score.
 *
 * Over time the craft goes round the ellipse by Kepler's law, from where it is at `epoch`, and the ellipse turns as the
 * bulge of its body (J2) turns a real one on average: its node about the pole and its periapsis in its plane, at a steady
 * rate (first order; Vallado, Fundamentals of Astrodynamics, 9.6). So a sun-synchronous orbit keeps its angle to the Sun and
 * a Molniya orbit its apoapsis over the north. The elements are the ones at `epoch`; the rates are not stored, they follow
 * from them. Left out: what the bulge does within a revolution, other bodies, the finer gravity field. The flight feels
 * all of that, so a craft matched to it still drifts away, mostly along the orbit.
 *
 * Its angles are the Orbit window's (orbit-elements.ts planeBasis): from the body's equator, the node from where that
 * equator crosses the ICRF one. The pole is kept with the orbit, as it was when it was made, so that the same numbers
 * always are the same orbit. Unlike an orbit read off a state, it always has all its angles: on a circular one
 * `argPeDeg` is where its periapsis will be once it has one, on an equatorial one `raanDeg` is the line it will tilt
 * about. So the handles for them are somewhere, and stay there.
 */
import { osculating, planeBasis, type V3 } from './orbit-elements';

export interface VirtualOrbit {
  /** The body it is around. */
  readonly body: string;
  /** The pole its angles are measured from (unit, ICRF). */
  readonly pole: V3;
  /** Periapsis and apoapsis from the body's center, m; rp <= ra. */
  readonly rp: number;
  readonly ra: number;
  /** 0..180. */
  readonly incDeg: number;
  /** 0..360, each. */
  readonly raanDeg: number;
  readonly argPeDeg: number;
  /** True anomaly of the craft at `epoch` (TDB, s). */
  readonly nuDeg: number;
  readonly epoch: number;
  /** More than one ship on it, and the slot the craft is in, from 1 (virtual-slots.ts); left out: one. */
  readonly ships?: number;
  readonly slot?: number;
  /** The phasing orbit shown with them: which, the time its first ship is dropped at or after, and whether it is the target, not the slot. */
  readonly phase?: { readonly way: 'in' | 'out'; readonly from: number; readonly aimed: boolean };
}
/** The most ships there can be. */
export const MAX_SHIPS = 24;

/** What a body's gravity does to an orbit: its GM, and its bulge if the data has one (J2 and the radius it refers to, m). */
export interface Pull { readonly gm: number; readonly j2?: number; readonly j2Radius?: number }

const DEG = Math.PI / 180;
const TAU = 2 * Math.PI;
export const wrap360 = (d: number): number => { if (d >= 0 && d < 360) return d; const x = ((d % 360) + 360) % 360; return x === 360 ? 0 : x; };
const comb = (a: number, x: V3, b: number, y: V3): V3 => [a * x[0] + b * y[0], a * x[1] + b * y[1], a * x[2] + b * y[2]];

/** How fast the bulge turns an orbit, rad/s: its node about the pole and its periapsis in its plane, on average; and how much faster (or slower) its craft goes round it, seen from the periapsis. */
export interface Drift { readonly node: number; readonly peri: number; readonly mean: number }
export const STILL: Drift = { node: 0, peri: 0, mean: 0 };

/**
 * Of an orbit about `of`. None below the reference radius: nothing real goes round there, and the series runs away.
 * `mean` is for the orbit as it is drawn, not for mean elements: on a circle with a radius of `a` the craft goes round as
 * a real one at that distance does (at the equator: sqrt(gm/r³ (1 + 1.5 J2 (R/r)²))).
 */
export function driftOf(o: { rp: number; ra: number; incDeg: number }, of: Pull): Drift {
  const { gm, j2 = 0, j2Radius: R = 0 } = of;
  if (!j2 || o.rp < R) return STILL;
  const a = (o.rp + o.ra) / 2, p = (2 * o.rp * o.ra) / (o.rp + o.ra), i = o.incDeg * DEG;
  const k = 1.5 * Math.sqrt(gm / a ** 3) * j2 * (R / p) ** 2, s2 = Math.sin(i) ** 2;
  return { node: -k * Math.cos(i), peri: k * (2 - 2.5 * s2), mean: -0.5 * k * Math.sqrt(p / a) * (1 - 1.5 * s2) };
}

/** An orbit worked out: its axes at its epoch (ICRF) and its craft's motion. */
export interface Motion {
  readonly orbit: VirtualOrbit;
  readonly of: Pull;
  readonly drift: Drift;
  readonly a: number;
  readonly e: number;
  /** From one periapsis to the next, s. */
  readonly period: number;
  /** Unit vectors: the plane's normal, toward the ascending node, 90° on from it along the orbit, toward the periapsis, 90° on from that. */
  readonly normal: V3;
  readonly node: V3;
  readonly top: V3;
  readonly peri: V3;
  readonly side: V3;
  /** The body's pole, and 90° on from the node in its equator. */
  readonly pole: V3;
  readonly flat: V3;
  /** The craft's eccentric anomaly at t, rad, counted on from revolution to revolution. */
  E(t: number): number;
  /** When it is at such an anomaly, and where: its ellipse turned as it is by then. */
  when(E: number): number;
  onward(E: number): V3;
  /** The craft's true anomaly at t, rad. */
  nu(t: number): number;
  /** Its state [x y z vx vy vz] about the body at t. */
  at(t: number): number[];
  /** The point of the ellipse at a true anomaly, rad, and at an eccentric one. */
  point(nu: number): V3;
  pointE(E: number): V3;
}

/** Eccentric anomaly of a mean one, rad. */
export function eccentric(M: number, e: number): number {
  const m = M - TAU * Math.round(M / TAU);
  let E = m + 0.85 * e * Math.sign(Math.sin(m));
  for (let k = 0; k < 50; k++) {
    const d = (E - e * Math.sin(E) - m) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return E;
}

export function motionOf(o: VirtualOrbit, pull: Pull | number): Motion {
  const of = typeof pull === 'number' ? { gm: pull } : pull, { gm } = of, drift = driftOf(o, of);
  const B = planeBasis(o.pole);
  const a = (o.rp + o.ra) / 2, e = (o.ra - o.rp) / (o.ra + o.rp), b = Math.sqrt(o.rp * o.ra);
  const n0 = Math.sqrt(gm / a ** 3), n = n0 + drift.mean;
  const O = o.raanDeg * DEG, i = o.incDeg * DEG, w = o.argPeDeg * DEG;
  /** Its axes, dt after the epoch. */
  const axes = (dt: number) => {
    const O1 = O + drift.node * dt, w1 = w + drift.peri * dt;
    const node = comb(Math.cos(O1), B.x, Math.sin(O1), B.y);
    const flat = comb(-Math.sin(O1), B.x, Math.cos(O1), B.y);
    const top = comb(Math.cos(i), flat, Math.sin(i), B.z);
    return { node, flat, top, peri: comb(Math.cos(w1), node, Math.sin(w1), top), side: comb(-Math.sin(w1), node, Math.cos(w1), top) };
  };
  const { node, flat, top, peri, side } = axes(0);
  const normal = comb(-Math.sin(i), flat, Math.cos(i), B.z);
  const E0 = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin((o.nuDeg * DEG) / 2), Math.sqrt(1 + e) * Math.cos((o.nuDeg * DEG) / 2));
  const M0 = E0 - e * Math.sin(E0);
  const M = (t: number) => M0 + n * (t - o.epoch);
  // (Places are worked out from the one within a revolution, which has more digits.)
  const E = (t: number) => eccentric(M(t), e), count = (t: number) => E(t) + TAU * Math.round(M(t) / TAU);
  const when = (x: number) => o.epoch + (x - e * Math.sin(x) - M0) / n;
  return {
    orbit: o, of, drift, a, e, period: TAU / n, normal, node, top, peri, side, pole: B.z, flat,
    E: count, when,
    onward(x) {
      const q = axes(when(x) - o.epoch);
      return comb(a * (Math.cos(x) - e), q.peri, b * Math.sin(x), q.side);
    },
    nu(t) {
      const x = E(t);
      return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(x / 2), Math.sqrt(1 - e) * Math.cos(x / 2));
    },
    at(t) {
      const x = E(t), c = Math.cos(x), s = Math.sin(x), k = (a * n0) / (1 - e * c), q = axes(t - o.epoch);
      // (The speed of the ellipse as it is then: its turning, about a meter per second at most, would tilt the plane read off it.)
      return [...comb(a * (c - e), q.peri, b * s, q.side), ...comb(-k * s, q.peri, ((k * b) / a) * c, q.side)];
    },
    point(nu) {
      const r = (a * (1 - e * e)) / (1 + e * Math.cos(nu));
      return comb(r * Math.cos(nu), peri, r * Math.sin(nu), side);
    },
    pointE: (x) => comb(a * (Math.cos(x) - e), peri, b * Math.sin(x), side),
  };
}

/** The virtual orbit through a state about its body at time t; null: it is not a closed one. */
export function orbitThrough(body: string, gm: number, pole: readonly number[], rel: readonly number[], t: number): VirtualOrbit | null {
  const B = planeBasis(pole);
  const x = osculating(gm, rel, B);
  if (!x.bound || !(x.rp > 0) || !Number.isFinite(x.ra) || !Number.isFinite(x.incDeg)) return null;
  // (Without a node or a periapsis the anomaly is measured from the equator's x axis or the node: angles of 0.)
  return { body, pole: B.z, rp: Math.min(x.rp, x.ra), ra: Math.max(x.rp, x.ra), incDeg: x.incDeg, raanDeg: x.raanDeg ?? 0, argPeDeg: x.argPeDeg ?? 0, nuDeg: x.trueAnomalyDeg, epoch: t };
}

/**
 * The virtual orbit a real craft with this state about its body keeps to. The bulge makes a real orbit's size and speed
 * swing within every revolution (by some km in low orbit), so the ellipse through one state goes round at the wrong rate,
 * by up to 13° a day. This is the one through its average instead (first order), or the plain one where there is no bulge.
 */
export function steadyOrbit(body: string, of: Pull, pole: readonly number[], rel: readonly number[], t: number): VirtualOrbit | null {
  const o = orbitThrough(body, of.gm, pole, rel, t), { j2 = 0, j2Radius: R = 0 } = of;
  if (!o || !j2 || o.rp < R) return o;
  const r = Math.hypot(rel[0], rel[1], rel[2]), a = (o.rp + o.ra) / 2, e = (o.ra - o.rp) / (o.ra + o.rp), h3 = (1 - e * e) ** 1.5;
  const s2 = Math.sin(o.incDeg * DEG) ** 2, u = (o.argPeDeg + o.nuDeg) * DEG, mean = 1 - 1.5 * s2;
  // The energy in the bulge's field here against its average, as a size; and from the mean size to the distance it is flown at.
  const k = 1 - j2 * R * R * a * ((1 - 3 * s2 * Math.sin(u) ** 2) / r ** 3 - mean / (a ** 3 * h3)) - (1.5 * j2 * (R / a) ** 2 * mean) / h3;
  return { ...o, rp: k * o.rp, ra: k * o.ra };
}

/** What an orbit is made for: its body, and the craft's state about it at t where there is one. */
export interface Place extends Pull {
  body: string;
  /** Surface radius, m, and the farthest an orbit about the body goes. */
  radius: number;
  reach: number;
  pole: readonly number[];
  t: number;
  craft: readonly number[] | null;
  /** The plane to take when there is no craft (the launch's); null: the equator. */
  normal: readonly number[] | null;
}

/** A new virtual craft starts this far ahead of the player's, so that the two can be told apart. */
export const AHEAD_DEG = 30;

/** The orbit to start from: the craft's own if that is closed and clear of the surface, else a circular one through the craft, else a low circular one. */
export function firstOrbit(p: Place): VirtualOrbit {
  const own = p.craft && steadyOrbit(p.body, p, p.pole, p.craft, p.t);
  if (own && own.rp > p.radius && own.ra <= p.reach) return ahead(own);
  const B = planeBasis(p.pole);
  let r: V3 = B.x, n: readonly number[] = p.normal ?? B.z;
  let R = Math.min(p.reach, 1.1 * p.radius);
  if (p.craft) {
    const c = p.craft, d = Math.hypot(c[0], c[1], c[2]);
    const h = [c[1] * c[5] - c[2] * c[4], c[2] * c[3] - c[0] * c[5], c[0] * c[4] - c[1] * c[3]], l = Math.hypot(h[0], h[1], h[2]);
    R = Math.min(p.reach, Math.max(R, d));
    if (l > 0) { r = [c[0] / d, c[1] / d, c[2] / d]; n = h.map((x) => x / l); }
  } else if (p.normal) r = planeBasis(p.normal).x;
  const v = Math.sqrt(p.gm / R);
  const u = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
  const o = orbitThrough(p.body, p.gm, p.pole, [...r.map((x) => R * x), ...u.map((x) => v * x)], p.t)!;
  return ahead({ ...o, rp: R, ra: R });
}
const ahead = (o: VirtualOrbit): VirtualOrbit => ({ ...o, nuDeg: wrap360(o.nuDeg + AHEAD_DEG) });

// ---------------------------------------------------------------------------
// Changing it. What a change is not about stays where it is on the map: above all the craft, at the time cursor.

/** The same orbit as it is at time t: whatever is changed next, that is where it and its craft stay. */
export function atTime(m: Motion, t: number): VirtualOrbit {
  const o = m.orbit, dt = (t - o.epoch) / DEG;
  return { ...o, raanDeg: wrap360(o.raanDeg + m.drift.node * dt), argPeDeg: wrap360(o.argPeDeg + m.drift.peri * dt), nuDeg: wrap360(m.nu(t) / DEG), epoch: t };
}

/**
 * Move one end of the line of apsides to `r` from the center; the other end stays. `end` 1: the periapsis, -1: the
 * apoapsis. Pulled past the other one it becomes the other one (`flipped`): the ellipse passes through a circle and goes on.
 */
export function setEnd(o: VirtualOrbit, end: 1 | -1, r: number): { orbit: VirtualOrbit; flipped: boolean } {
  const other = end > 0 ? o.ra : o.rp;
  const [rp, ra] = r <= other ? [r, other] : [other, r];
  const flipped = end > 0 ? r > other : r < other;
  return { orbit: { ...o, rp, ra, ...(flipped ? { argPeDeg: wrap360(o.argPeDeg + 180), nuDeg: wrap360(o.nuDeg - 180) } : {}) }, flipped };
}

/** Turn the ellipse in its plane by d degrees, along the orbit; the craft stays in its direction. */
export const turnPeriapsis = (o: VirtualOrbit, d: number): VirtualOrbit => ({ ...o, argPeDeg: wrap360(o.argPeDeg + d), nuDeg: wrap360(o.nuDeg - d) });

/** In the equator, as far as the app tells (orbit-elements.ts): it has no node, only the line it will tilt about. */
export const equatorial = (o: VirtualOrbit): boolean => o.incDeg < 1e-3 || o.incDeg > 180 - 1e-3;

/** Swing the plane round the pole by d degrees, with all that is in it. In the equator, move only the line it will tilt about. */
export function turnNode(o: VirtualOrbit, d: number): VirtualOrbit {
  const to = { ...o, raanDeg: wrap360(o.raanDeg + d) };
  return equatorial(o) ? { ...to, argPeDeg: wrap360(o.argPeDeg + (o.incDeg < 90 ? -d : d)) } : to;
}

export const tilt = (o: VirtualOrbit, incDeg: number): VirtualOrbit => ({ ...o, incDeg: Math.max(0, Math.min(180, incDeg)) });

/** The nearest and farthest an end can be: well inside the body (such an orbit can be made; it is said to be one), and its reach. */
export const limits = (radius: number, reach: number): { min: number; max: number } => ({ min: 0.05 * radius, max: Math.max(reach, 2 * radius) });

// ---------------------------------------------------------------------------
// Kept across reloads, by itself and not in the plan.

const KEY = 'sendit.virtual-orbit.v1';

/** What was stored, if it is a whole orbit about a body there is; null otherwise. */
export function parseOrbit(v: unknown, known: (body: string) => boolean): VirtualOrbit | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const num = (k: string) => (typeof x[k] === 'number' && Number.isFinite(x[k]) ? (x[k] as number) : NaN);
  const p = x.pole;
  if (typeof x.body !== 'string' || !known(x.body)) return null;
  if (!Array.isArray(p) || p.length !== 3 || !p.every((c) => typeof c === 'number' && Number.isFinite(c))) return null;
  const l = Math.hypot(p[0], p[1], p[2]);
  const rp = num('rp'), ra = num('ra'), incDeg = num('incDeg'), epoch = num('epoch');
  const angles = [num('raanDeg'), num('argPeDeg'), num('nuDeg')];
  if (!(Math.abs(l - 1) < 1e-6) || !(rp > 0) || !(ra >= rp) || !(ra < 1e14) || !(incDeg >= 0 && incDeg <= 180) || !(Math.abs(epoch) < 1e11) || angles.some(Number.isNaN)) return null;
  return { body: x.body, pole: [p[0] / l, p[1] / l, p[2] / l], rp, ra, incDeg, raanDeg: wrap360(angles[0]), argPeDeg: wrap360(angles[1]), nuDeg: wrap360(angles[2]), epoch, ...parseSet(x) };
}
/** The ships on it; one, if that is not whole. */
function parseSet({ ships, slot, phase }: Record<string, unknown>): Pick<VirtualOrbit, 'ships' | 'slot' | 'phase'> {
  const whole = (n: unknown, from: number, to: number): n is number => Number.isInteger(n) && (n as number) >= from && (n as number) <= to;
  if (!whole(ships, 2, MAX_SHIPS) || !whole(slot, 1, ships)) return {};
  const p = phase && typeof phase === 'object' ? phase as Record<string, unknown> : {};
  const good = (p.way === 'in' || p.way === 'out') && typeof p.from === 'number' && Math.abs(p.from) < 1e11 && typeof p.aimed === 'boolean';
  return { ships, slot, ...(good ? { phase: { way: p.way as 'in' | 'out', from: p.from as number, aimed: p.aimed as boolean } } : {}) };
}

export function loadOrbit(known: (body: string) => boolean): VirtualOrbit | null {
  try {
    return parseOrbit(JSON.parse(localStorage.getItem(KEY) ?? 'null'), known);
  } catch {
    return null;
  }
}

export function saveOrbit(o: VirtualOrbit | null): void {
  try {
    if (o) localStorage.setItem(KEY, JSON.stringify(o));
    else localStorage.removeItem(KEY);
  } catch { /* not kept */ }
}
