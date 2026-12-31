/**
 * Tours of a planet's moons (#310): from a moon the ship is about to pass, the passes (and small burns at high points between
 * them) that lead to a goal for the least delta-v and time.
 *
 * Patched conics about the planet: a pass is a turn of the velocity relative to the moon, at the moon's center and at once, no
 * further than its lowest safe radius allows. Between passes the ship is on an ellipse, whose apsides the planet's flattening
 * turns a little at each closest approach (at Jupiter, low down, enough to miss a moon by 14,000 km). The moons are where the
 * ephemeris has them.
 *
 * The search: from a pass, the ways to leave it that lead to a moon being there when the ship comes by are found by going over
 * the turn in steps, in the plane, and comparing longitudes (`meetings`); each is then made exact in space (`closeLeg`). What
 * an orbit is worth is moon-value.ts's; of all the ways on, the best few dozen at each distance from the goal are followed (a beam).
 * The same input gives the same answer. It is not proven to be the best there is.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4). Units: SI, rad.
 */
import type { Ephemeris } from '../physics/types';
import { ballisticPeriapsis, maxTurn } from './flyby';
import { cross, dot, keplerPropagate, norm, scale, unit, type Vec3 } from './kepler';
import { insertionDv, longitude, MoonPath, relativeState, type Moon, type MoonSystem } from './moon-system';
import { apsisBurn, planetEnd, wear, GoalValue, NEVER, type MoonGoal } from './moon-value';

const DAY = 86400;
const TWO_PI = 2 * Math.PI;
const wrap = (x: number) => x - TWO_PI * Math.floor(x / TWO_PI);
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));

/** Share of the most a moon can turn that a planned pass uses: what is left takes up what the real flight changes. */
const TURN_SHARE = 0.92;

/** A pass of a moon about to happen: when, and the velocity about the planet as the ship gets there. */
/** `low`: the pass there may go no lower than this radius, m (default: the moon's lowest safe one). */
export interface Arrival { moon: number; t: number; v: Vec3; low?: number }

export interface TourLeg {
  /** Index in MoonSystem.moons of the moon left and of the next one. */
  from: number;
  to: number;
  t0: number;
  t1: number;
  /** Velocity about the planet after the pass, and on arriving at the next, m/s. */
  v0: Vec3;
  v1: Vec3;
  /** Radius of the closest approach of the pass it leaves from, m. */
  rp: number;
  /** Burn at the first highest point after the pass: how much, m/s (negative: against the motion; 0: none), which way when not along it, and when. */
  burn: number;
  kick: Vec3 | null;
  tBurn: number;
  /** The orbit it ends on. */
  orbit: { rp: number; ra: number };
}

export interface Tour {
  legs: TourLeg[];
  /** The burn, or burns, at the end for the goal, m/s; and what all takes from the first pass on. */
  goalDv: number;
  dv: number;
  /** How long from the first pass, s. */
  time: number;
  /** For a goal about the planet: how the last pass is left. */
  last: { v: Vec3; rp: number; orbit: { rp: number; ra: number } } | null;
}

export interface TourSettings {
  goal: MoonGoal;
  /** What a day counts for, and what the corrections of each pass do at most (moon-value.ts wear), m/s. */
  price: number;
  each: number;
  /** Latest end, s TDB. */
  latest: number;
  /** Highest apoapsis, m. */
  highest: number;
  /** Passes followed on at each distance from the goal (BIN). */
  beam?: number;
}

// -- The orbit ---------------------------------------------------------------------

export interface Conic { h: Vec3; a: number; e: number; rp: number; ra: number; n: number; nu: number; way: 1 | -1 }

/**
 * What a speed at r is multiplied by to have the energy of the ellipse the ship is on farther out: the planet's flattening
 * makes its pull deeper low down, for a loose orbit's energy by a good part of it (at Jupiter a sixth, and days of its period);
 * the moons, spread out along their orbits, do a little of the same.
 */
function plain(s: MoonSystem, r: Vec3, v2: number, back = false): number {
  const rn = norm(r);
  const up = dot(r, s.z) / rn;
  let more = ((s.mu * s.j2) / rn ** 3) * (1 - 3 * up * up);
  for (const m of s.moons) more += (2 * m.mu) / Math.max(rn, m.a);
  return Math.sqrt(Math.max(0, 1 + (back ? more : -more) / v2));
}

/** The orbit through a state, with the true anomaly there; null when it is not closed. */
export function conicOf(s: MoonSystem, r: Vec3, real: Vec3): Conic | null {
  const rn = norm(r);
  const v = scale(real, plain(s, r, dot(real, real)));
  const inv = 2 / rn - dot(v, v) / s.mu;
  if (!(inv > 0)) return null;
  const h = cross(r, v);
  const p = dot(h, h) / s.mu;
  const e = Math.sqrt(Math.max(0, 1 - p * inv));
  const nu = Math.atan2(Math.sqrt(p / s.mu) * dot(r, v), p - rn);
  return { h, a: 1 / inv, e, rp: (1 - e) / inv, ra: (1 + e) / inv, n: Math.sqrt(s.mu * inv ** 3), nu, way: dot(h, s.z) >= 0 ? 1 : -1 };
}

/** Mean anomaly at true anomaly nu. */
export const meanAt = (e: number, nu: number): number => {
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  return E - e * Math.sin(E);
};

/** How far the planet's flattening turns the apsides in one revolution, the way the ship goes, rad. */
export const apsisTurn = (s: MoonSystem, c: Pick<Conic, 'a' | 'e'>): number => (3 * Math.PI * s.j2) / (c.a * (1 - c.e * c.e)) ** 2;

function turned(v: Vec3, axis: Vec3, by: number): Vec3 {
  const c = Math.cos(by);
  const q = Math.sin(by);
  const k = cross(axis, v);
  const d = dot(axis, v) * (1 - c);
  return [v[0] * c + k[0] * q + axis[0] * d, v[1] * c + k[1] * q + axis[1] * d, v[2] * c + k[2] * q + axis[2] * d];
}

/** Coast for dt on a closed orbit, the apsides turned at each closest approach on the way. */
function ellipse(s: MoonSystem, r: Vec3, v: Vec3, dt: number): { r: Vec3; v: Vec3; passes: number } | null {
  const c = conicOf(s, r, v);
  if (!c) return null;
  const far = keplerPropagate(r, scale(v, plain(s, r, dot(v, v))), dt, s.mu);
  const q = { r: far.r, v: scale(far.v, plain(s, far.r, dot(far.v, far.v), true)) };
  const M = meanAt(c.e, c.nu);
  const passes = Math.floor((M + c.n * dt) / TWO_PI) - Math.floor(M / TWO_PI);
  if (!passes || !s.j2) return { ...q, passes };
  // The apsides turn forward in the orbit's plane, and the plane itself backward about the planet's axis.
  const axis = unit(c.h);
  const by = passes * apsisTurn(s, c);
  const i = dot(axis, s.z);
  const [on, node] = [by * (2 - 2.5 * (1 - i * i)), -by * i];
  return { r: turned(turned(q.r, axis, on), s.z, node), v: turned(turned(q.v, axis, on), s.z, node), passes };
}

/** The Sun's tide is put on so many times a revolution. */
const KICKS = 8;

/** v after the tide at r, t has pulled for dt. */
function tide(s: MoonSystem, r: Vec3, v: Vec3, t: number, dt: number): Vec3 {
  const d = s.sun!.at(t);
  const q: Vec3 = [d[0] - r[0], d[1] - r[1], d[2] - r[2]];
  const [a, b] = [(s.sun!.mu * dt) / norm(q) ** 3, (s.sun!.mu * dt) / norm(d) ** 3];
  return [v[0] + a * q[0] - b * d[0], v[1] + a * q[1] - b * d[1], v[2] + a * q[2] - b * d[2]];
}

/**
 * Coast from t for dt on a closed orbit. On a large one the tide of the Sun is put on in kicks between ellipses, which gives
 * where the ship is within minutes after a revolution of months. `low`: the lowest closest approach on the way, m.
 */
export function coast(s: MoonSystem, r: Vec3, v: Vec3, t: number, dt: number): { r: Vec3; v: Vec3; passes: number; low: number } | null {
  const c = conicOf(s, r, v);
  if (!c) return null;
  if (c.ra <= s.calm || !(dt > 0)) { const q = ellipse(s, r, v, dt); return q && { ...q, low: q.passes ? c.rp : Infinity }; }
  const n = Math.max(1, Math.ceil((KICKS * dt * c.n) / TWO_PI));
  const h = dt / n;
  let q = { r, v };
  let passes = 0;
  let low = Infinity;
  for (let k = 0; k <= n; k++) {
    const g = ellipse(s, q.r, q.v, k === 0 || k === n ? h / 2 : h);
    if (!g) return null;
    if (g.passes) { passes += g.passes; low = Math.min(low, conicOf(s, g.r, g.v)?.rp ?? 0); }
    q = k === n ? g : { r: g.r, v: tide(s, g.r, g.v, t + (k + 0.5) * h, h) };
  }
  return { r: q.r, v: q.v, passes, low };
}

/** A velocity after a burn: along it, or a vector. */
export const pushed = (v: Vec3, burn: number | Vec3): Vec3 => (typeof burn === 'number' ? scale(v, 1 + burn / norm(v)) : [v[0] + burn[0], v[1] + burn[1], v[2] + burn[2]]);

/** The leg flown: to its highest point, a burn there, and on. */
function fly(s: MoonSystem, r: Vec3, v: Vec3, t: number, dt: number, burn: number | Vec3): { r: Vec3; v: Vec3; passes: number; tBurn: number } | null {
  if (!burn) { const q = coast(s, r, v, t, dt); return q && q.low >= s.rMin ? { ...q, tBurn: NaN } : null; }
  const c = conicOf(s, r, v);
  if (!c) return null;
  const up = wrap(Math.PI - meanAt(c.e, c.nu)) / c.n;
  if (!(up < dt)) return null;
  const top = coast(s, r, v, t, up);
  if (!top || top.low < s.rMin) return null;
  const q = coast(s, top.r, pushed(top.v, burn), t + up, dt - up);
  return q && q.low >= s.rMin ? { r: q.r, v: q.v, passes: top.passes + q.passes, tBurn: up } : null;
}

// -- A pass ------------------------------------------------------------------------

/** Velocities relative to a moon: along its motion, away from the planet, and north of its orbit. */
export interface PassFrame { r: Vec3; vM: Vec3; X: Vec3; Y: Vec3; N: Vec3 }
export function passFrame(ephem: Ephemeris, s: MoonSystem, m: Moon, t: number): PassFrame {
  const { r, v } = relativeState(ephem, s.central, m.index, t);
  const X = unit(v);
  const N = unit(cross(r, v));
  return { r, vM: v, X, Y: unit(cross(X, N)), N };
}
export const leaving = (f: PassFrame, w: number, pump: number, crank: number): Vec3 => {
  const [c, q] = [w * Math.cos(pump), w * Math.sin(pump)];
  const [y, n] = [q * Math.cos(crank), q * Math.sin(crank)];
  return [0, 1, 2].map((k) => f.vM[k] + c * f.X[k] + y * f.Y[k] + n * f.N[k]) as Vec3;
};
export const relative = (v: Vec3, f: Pick<PassFrame, 'vM'>): Vec3 => [v[0] - f.vM[0], v[1] - f.vM[1], v[2] - f.vM[2]];

/** 3 x 3 by Cramer, damped so that a direction nothing depends on (the crank of a return to the same place) stays where it was. */
function damped(J: number[][], f: number[]): number[] {
  const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => J[0][i] * J[0][j] + J[1][i] * J[1][j] + J[2][i] * J[2][j]));
  const mu = 1e-7 * (A[0][0] + A[1][1] + A[2][2]);
  for (let i = 0; i < 3; i++) A[i][i] += mu;
  const b = [0, 1, 2].map((i) => -(J[0][i] * f[0] + J[1][i] * f[1] + J[2][i] * f[2]));
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  return [0, 1, 2].map((c) => det(A.map((row, i) => row.map((v, j) => (j === c ? b[i] : v)))) / d);
}

/** Coasting about the planet from r, v at t for dt, with a burn at the first highest point: so much along the motion, or a vector (0: none); null when it cannot be flown. */
export type Coaster = (r: Vec3, v: Vec3, t: number, dt: number, burn: number | Vec3) => { r: Vec3; v: Vec3; tBurn: number } | null;

/**
 * The way of leaving a pass (pump, crank) that meets the center of moon `to` about dt later, with the speed relative to the moon kept.
 * Null when none is found near the guess. `turn` is not looked at here.
 */
export function closeLeg(ephem: Ephemeris, s: MoonSystem, f: PassFrame, w: number, t: number, to: Moon, guess: { pump: number; crank: number; dt: number }, burn: number, by: Coaster, tol: number, rounds = 8, off: Vec3 = [0, 0, 0]): { pump: number; crank: number; dt: number; v0: Vec3; v1: Vec3; tBurn: number; miss: number } | null {
  // Unknowns in units that move the end about as far each: angles by the length of the way, time by the speed there.
  const far = w * guess.dt;
  const per = [1, 1, far / to.speed];
  let x = [guess.pump, guess.crank, guess.dt / per[2]];
  const at = (u: number[]) => {
    const v0 = leaving(f, w, u[0], u[1]);
    const q = by(f.r, v0, t, u[2] * per[2], burn);
    if (!q) return null;
    const m = relativeState(ephem, s.central, to.index, t + u[2] * per[2]);
    return { v0, q, e: [q.r[0] - m.r[0] - off[0], q.r[1] - m.r[1] - off[1], q.r[2] - m.r[2] - off[2]] };
  };
  let now = at(x);
  if (!now) return null;
  let miss = norm(now.e);
  for (let k = 0; k < rounds && miss > tol; k++) {
    const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++) {
      const h = [1e-6, 1e-5, 20 / per[2]][i];
      const y = x.slice();
      y[i] += h;
      const g = at(y);
      if (!g) return null;
      for (let j = 0; j < 3; j++) J[j][i] = (g.e[j] - now.e[j]) / h;
    }
    const d = damped(J, now.e);
    const cap = Math.min(1, 0.1 / Math.max(Math.abs(d[0]), Math.abs(d[1]) * Math.sin(x[0])));
    const next: number[] = x.map((v, i) => v + cap * d[i]);
    const g = next[0] > 0 && next[0] < Math.PI && next[2] > 0 ? at(next) : null;
    if (!g) return null;
    const m = norm(g.e);
    if (!(m < 2 * miss)) return null;
    x = next;
    now = g;
    miss = m;
  }
  return miss <= tol ? { pump: x[0], crank: x[1], dt: x[2] * per[2], v0: now.v0, v1: now.q.v, tBurn: now.q.tBurn, miss } : null;
}

/**
 * closeLeg for a guess from another model, which can be hours off: where the guess ends in this model is taken for the moon's
 * place at first, and moved to where the moon really is a part at a time. It stays the leg it was, also where the orbit
 * hardly reaches the moon's distance.
 */
export function followLeg(ephem: Ephemeris, s: MoonSystem, f: PassFrame, w: number, t: number, to: Moon, guess: { pump: number; crank: number; dt: number }, burn: number, by: Coaster, tol: number): ReturnType<typeof closeLeg> {
  const q = by(f.r, leaving(f, w, guess.pump, guess.crank), t, guess.dt, burn);
  if (!q) return null;
  const m = relativeState(ephem, s.central, to.index, t + guess.dt);
  const e0: Vec3 = [q.r[0] - m.r[0], q.r[1] - m.r[1], q.r[2] - m.r[2]];
  const whole = norm(e0);
  let x = guess;
  let z: ReturnType<typeof closeLeg> = null;
  let got = 0;
  let step = Math.min(1, 6e7 / whole);
  for (let k = 0; got < 1 && k < 24 && step > 0.004; k++) {
    const next = Math.min(1, got + step);
    z = closeLeg(ephem, s, f, w, t, to, x, burn, by, next === 1 ? tol : Math.max(tol, 0.02 * whole * step), 7, scale(e0, 1 - next));
    if (z) { x = z; got = next; step *= 2; } else step /= 3;
  }
  return got >= 1 ? z : null;
}

/** The way the ship goes at the highest point of the orbit through a state. */
export function wayAtTop(s: MoonSystem, r: Vec3, v: Vec3): Vec3 {
  const h = cross(r, v);
  const e = cross(v, h).map((x, i) => x / s.mu - r[i] / norm(r)) as Vec3;
  return unit(cross(e, h));
}

/** Largest burn at the high point that a leg is closed with, m/s. */
export const KICK = 120;

/**
 * A leg closed with the pass and a burn at its highest point together, for a loose orbit. How the pass changes the speed (the
 * pump) sets when the ship is back: a hundredth of a degree is a day, and free, while days cost hundreds of m/s far out.
 * The plane is the other way round: one fast pass hardly tilts it, and a few m/s at the high point do. So the pump is let go
 * where it must, the time too, and the burn, the closest to `base` (the smallest) in any direction, does the rest. The guess can be off by days (`far`).
 */
export function kickLeg(ephem: Ephemeris, s: MoonSystem, f: PassFrame, w: number, t: number, to: Moon, guess: { pump: number; crank: number; dt: number }, by: Coaster, tol: number, far = false, start: Vec3 = [0, 0, 0], base: Vec3 = [0, 0, 0]): (KickLeg & { pump: number; v0: Vec3 }) | null {
  const q = closeWithKick(ephem, s, (p) => (p > 0 && p < Math.PI ? { r: f.r, v: leaving(f, w, p, guess.crank) } : null), 1e-6, t, to, guess.pump, guess.dt, by, tol, far, start, base);
  return q && { ...q, pump: q.free, v0: q.from.v };
}

export interface KickLeg { free: number; from: { r: Vec3; v: Vec3 }; kick: Vec3; dt: number; v1: Vec3; tBurn: number; miss: number }

/** kickLeg for whatever sets the ship's speed at t: `from` of a number, of which `step` is a small one (a pump, or how much a capture burns). */
export function closeWithKick(ephem: Ephemeris, s: MoonSystem, from: (free: number) => { r: Vec3; v: Vec3 } | null, step: number, t: number, to: Moon, free0: number, dt0: number, by: Coaster, tol: number, far = false, start: Vec3 = [0, 0, 0], base: Vec3 = [0, 0, 0]): KickLeg | null {
  let pump = free0;
  let dt = dt0;
  const most = 1e4 * step;
  const states = new Map<number, { r: Vec3; v: Vec3 } | null>();
  const out = (p: number) => {
    let q = states.get(p);
    if (q === undefined) states.set(p, (q = from(p)));
    return q;
  };
  let k: Vec3 = start;
  const at = (p: number, b: Vec3, d: number) => {
    const o = d > 0 ? out(p) : null;
    const q = o && by(o.r, o.v, t, d, b);
    if (!q) return null;
    const m = relativeState(ephem, s.central, to.index, t + d);
    return { q, m, u: [q.v[0] - m.v[0], q.v[1] - m.v[1], q.v[2] - m.v[2]] as Vec3, e: [q.r[0] - m.r[0], q.r[1] - m.r[1], q.r[2] - m.r[2]] as Vec3 };
  };
  if (far) {
    // How far ahead of the moon the ship is when it comes by the moon's distance, whenever that is.
    const o = out(pump);
    const c0 = o && conicOf(s, o.r, o.v);
    if (!c0) return null;
    const M1 = wrap(meanAt(c0.e, c0.nu) + c0.n * dt + Math.PI) - Math.PI;
    const side = Math.sign(M1) || 1;
    const ahead = (p: number, d0: number): { gap: number; dt: number } | null => {
      let d = d0;
      for (let i = 0; i < 6; i++) {
        const g = at(p, k, d);
        const c = g && conicOf(s, g.q.r, g.q.v);
        const a = g ? norm(g.m.r) : 0;
        if (!g || !c || !(c.rp < a && c.ra > a)) return null;
        const nu = side * Math.acos(clamp1(((c.a * (1 - c.e * c.e)) / a - 1) / c.e));
        // (The nearest one on that side, not a revolution on.)
        const more = (wrap(meanAt(c.e, nu) - meanAt(c.e, c.nu) + Math.PI) - Math.PI) / c.n;
        if (Math.abs(more) < 30) {
          // (The moon as it was meant to be met, not a revolution of its own before or after.)
          const x = longitude(s, g.q.r) - longitude(s, g.m.r);
          return { gap: x - TWO_PI * Math.round((x + (to.sense * TWO_PI * (d - dt0)) / to.period) / TWO_PI), dt: d };
        }
        d += more;
        if (!(d > 0)) return null;
      }
      return null;
    };
    let one = ahead(pump, dt);
    for (let i = 0; one && i < 10 && Math.abs(one.gap) > 2e-3; i++) {
      const two = ahead(pump + 2 * step, one.dt);
      if (!two) return null;
      const slope = (two.gap - one.gap) / (2 * step);
      pump += Math.max(-most, Math.min(most, -one.gap / slope));
      one = ahead(pump, one.dt);
    }
    if (!one || Math.abs(one.gap) > 0.02) return null;
    dt = one.dt;
  }
  let now = at(pump, k, dt);
  for (let n = 0; now && n < 9; n++) {
    const miss = norm(now.e);
    if (miss <= tol && n) return norm(k) <= KICK ? { free: pump, from: out(pump)!, kick: k, dt, v1: now.q.v, tBurn: now.q.tBurn, miss } : null;
    const col = (g: ReturnType<typeof at>, h: number) => g && scale([g.e[0] - now!.e[0], g.e[1] - now!.e[1], g.e[2] - now!.e[2]], 1 / h);
    const P = col(at(pump + step, k, dt), step);
    const J = [0, 1, 2].map((i) => col(at(pump, k.map((x, j) => (j === i ? x + 0.05 : x)) as Vec3, dt), 0.05));
    if (!P || !J[0] || !J[1] || !J[2]) return null;
    const W = now.u;
    // What neither the pump nor the time can bring to nothing.
    const d = unit(cross(P, W));
    const g: Vec3 = [dot(J[0], d), dot(J[1], d), dot(J[2], d)];
    const more = (dot(g, k) - dot(g, base) - dot(now.e, d)) / dot(g, g);
    const want: Vec3 = [base[0] + more * g[0], base[1] + more * g[1], base[2] + more * g[2]];
    const dk: Vec3 = [want[0] - k[0], want[1] - k[1], want[2] - k[2]];
    const cap = Math.min(1, 40 / Math.max(1e-9, norm(dk)));
    const left = [0, 1, 2].map((i) => -now!.e[i] - cap * (dk[0] * J[0]![i] + dk[1] * J[1]![i] + dk[2] * J[2]![i])) as Vec3;
    // left = x P + y W, in the plane of the two.
    const [pp, pw, ww, lp, lw] = [dot(P, P), dot(P, W), dot(W, W), dot(left, P), dot(left, W)];
    const det = pp * ww - pw * pw;
    if (!(det > 1e-12 * pp * ww)) return null;
    const x = (lp * ww - lw * pw) / det;
    const y = (lw * pp - lp * pw) / det;
    k = [k[0] + cap * dk[0], k[1] + cap * dk[1], k[2] + cap * dk[2]];
    if (norm(k) > 3 * KICK) return null;
    pump += Math.max(-most, Math.min(most, x));
    dt += Math.max(-to.period / 10, Math.min(to.period / 10, y));
    now = at(pump, k, dt);
  }
  return null;
}

// -- The search --------------------------------------------------------------------

interface Node {
  at: Arrival;
  frame: PassFrame;
  /** Velocity relative to the moon on arriving. */
  w: Vec3;
  spent: number;
  /** Corrections so far, as `wear` reckons them, m/s. */
  worn: number;
  leg: TourLeg | null;
  prev: Node | null;
  f: number;
  key: string;
}

/** Turns looked at, as shares of the most one pass can do. */
const STEPS = Array.from({ length: 13 }, (_, i) => -1 + i / 6);
/** Changes of speed at a high point looked at, m/s; only where they bring the orbit nearer to the goal by about what they take. */
const BURNS = [20, 50, 100];
const SLACK = 5;
/** Longest wait for a moon, in revolutions and in days, and how many comings-by to each moon's distance are looked at. */
const WAIT = 6;
const LONGEST = 45 * DAY;
const LOOSE_WAIT = 2.2;
const REVS = 6;
/** Ways on from one pass that are made exact. */
const CLOSED = 14;
/** Orbits this close in what they are worth, m/s, compete with each other. */
const BIN = 1;
/** The same on loose orbits, whose legs take the longest to work out. */
const LOOSE_BIN = 5;

export class TourSearch {
  readonly value: GoalValue;
  private readonly paths: MoonPath[];
  private readonly goalMoon: number;
  private readonly conics: Coaster;
  /** Legs made exact so far. */
  legs = 0;
  private closing = false;

  constructor(readonly ephem: Ephemeris, readonly s: MoonSystem, readonly o: TourSettings, from: number) {
    this.value = new GoalValue(s, o.goal, o.price, o.highest, o.each);
    this.paths = s.moons.map((m) => new MoonPath(ephem, s, m, from, o.latest + 2 * DAY));
    const { goal } = o;
    this.goalMoon = goal.kind === 'moon' ? s.moons.findIndex((m) => m.id === goal.moon) : -1;
    this.conics = (r, v, t, dt, burn) => fly(s, r, v, t, dt, burn);
  }

  /** What leads from pass to pass: pump, crank, time and burn, not exact yet. */
  private meetings(n: Node): { pump: number; crank: number; dt: number; burn: number; to: number; f: number }[] {
    const { s, o, value } = this;
    const m = s.moons[n.at.moon];
    const fr = n.frame;
    const w = norm(n.w);
    const most = TURN_SHARE * maxTurn(w, m.mu, m.rMin);
    const pump0 = Math.acos(clamp1(dot(n.w, fr.X) / w));
    const crank0 = Math.atan2(dot(n.w, fr.N), dot(n.w, fr.Y));
    const lon0 = longitude(s, fr.r);
    const out: { pump: number; crank: number; dt: number; burn: number; to: number; f: number }[] = [];
    const left = o.latest - n.at.t;
    interface Row { q: number; crank: number; orbit: { rp: number; ra: number }; worth: number; d: Float64Array; dt: Float64Array }
    const K = REVS;
    const slots = s.moons.length * 2 * K;
    for (const side of [0, Math.PI]) {
      const away = Math.abs(wrap(crank0 - side + Math.PI) - Math.PI);
      const sign = wrap(crank0 - side + Math.PI) - Math.PI >= 0 ? 1 : -1;
      for (const wants of [0, ...BURNS.flatMap((b) => [b, -b])]) {
        let was: Row | null = null;
        for (const u of STEPS) {
          const q = pump0 + u * most;
          let row: Row | null = null;
          if (q > 0 && q < Math.PI) {
            // As much of the turn as the pump leaves goes into bringing the orbit into the moons' plane.
            const c = (Math.cos(most) - Math.cos(pump0) * Math.cos(q)) / (Math.sin(pump0) * Math.sin(q));
            const room = c >= 1 ? 0 : c <= -1 ? Math.PI : Math.acos(c);
            // (To the other side of the planet's direction only when that is within reach.)
            if (away <= Math.PI / 2 || room >= away) {
              const crank = side + sign * Math.max(0, away - room);
              const v0 = leaving(fr, w, q, crank);
              const c0 = conicOf(s, fr.r, v0);
              if (c0 && c0.rp >= s.rMin && c0.ra <= o.highest) row = !wants && c0.ra > s.calm ? this.loose(n, v0, c0, q, crank, slots, K, left) : this.along(n, c0, lon0, q, crank, wants, slots, K, left);
            }
          }
          if (row && was) {
            for (let k = 0; k < slots; k++) {
              const a = was.d[k];
              const b = row.d[k];
              if (!(Number.isFinite(a) && Number.isFinite(b))) continue;
              const lo = Math.ceil(Math.min(a, b) / TWO_PI);
              const hi = Math.floor(Math.max(a, b) / TWO_PI);
              for (let z = lo; z <= hi && z < lo + 6; z++) {
                const x = b === a ? 0 : (z * TWO_PI - a) / (b - a);
                const worth = was.worth + x * (row.worth - was.worth);
                if (worth >= NEVER / 2) continue;
                const dt = was.dt[k] + x * (row.dt[k] - was.dt[k]);
                out.push({ pump: was.q + x * (row.q - was.q), crank: was.crank + x * (row.crank - was.crank), dt, burn: wants, to: Math.floor(k / (2 * K)), f: n.spent + n.worn + wear(o.each, dt) + Math.abs(wants) + worth + (o.price * dt) / DAY });
              }
            }
          }
          was = row;
        }
      }
    }
    return out.sort((a, b) => a.f - b.f);
  }

  /** Where the ship crosses each moon's circle, by revolution, and how far ahead of the moon it is then. */
  private along(n: Node, c0: Conic, lon0: number, q: number, crank: number, burn: number, slots: number, K: number, left: number): { q: number; crank: number; orbit: { rp: number; ra: number }; worth: number; d: Float64Array; dt: Float64Array } | null {
    const { s, value } = this;
    const d = new Float64Array(slots).fill(NaN);
    const dts = new Float64Array(slots);
    let c: { a: number; e: number; n: number; rp: number; ra: number } = c0;
    let nu0 = c0.nu;
    let t0 = 0;
    let l0 = lon0;
    if (burn) {
      // (Worth it only where it brings the orbit closer to the goal than it takes.)
      const next = apsisBurn(s.mu, c0, burn, 'high');
      if (!next || next.rp < s.rMin || Math.abs(burn) + value.at(next) > value.at(c0) + SLACK) return null;
      t0 = wrap(Math.PI - meanAt(c0.e, c0.nu)) / c0.n;
      l0 = lon0 + c0.way * (wrap(Math.PI - c0.nu) + (c0.nu < 0 ? apsisTurn(s, c0) : 0));
      const a = (next.rp + next.ra) / 2;
      c = { a, e: (next.ra - next.rp) / (next.ra + next.rp), n: Math.sqrt(s.mu / a ** 3), ...next };
      // (When the highest point is now the lowest, the orbit has turned round.)
      nu0 = next.ra >= c0.ra * (1 - 1e-9) && next.rp >= c0.ra * (1 - 1e-9) ? 0 : Math.PI;
    }
    const turn = apsisTurn(s, c);
    const M0 = meanAt(c.e, nu0);
    const P = TWO_PI / c.n;
    const longest = Math.min(left, Math.max(2.2 * P, Math.min(WAIT * P, LONGEST)));
    const p = c.a * (1 - c.e * c.e);
    s.moons.forEach((m, j) => {
      if (!(c.rp < m.a && c.ra > m.a)) return;
      const x = Math.acos(clamp1((p / m.a - 1) / c.e));
      for (const [g, nu] of [x, -x].entries()) {
        const first = wrap(meanAt(c.e, nu) - M0) / c.n;
        const on = wrap(nu - nu0);
        let k = first < 0.02 * P && !burn && j === n.at.moon ? 1 : 0;
        // (Just behind where it is: the same place a revolution on.)
        const shift = first > 0.98 * P && !burn && j === n.at.moon ? -1 : 0;
        if (shift) k = 1;
        for (let i = 0; i < K; i++, k++) {
          const dt = t0 + first + (k + shift) * P;
          if (dt > longest) break;
          if (dt < 3600) continue;
          const slot = (j * 2 + g) * K + i;
          const passes = Math.floor((M0 + c.n * (dt - t0)) / TWO_PI + 1e-9) - Math.floor(M0 / TWO_PI);
          dts[slot] = dt;
          d[slot] = l0 + c0.way * (on + TWO_PI * (k + shift) + passes * turn) - this.paths[j].at(n.at.t + dt);
        }
      }
    });
    return { q, crank, orbit: { rp: c.rp, ra: c.ra }, worth: value.at(c), d, dt: dts };
  }

  /** `along` for an orbit large enough for the Sun to change: from closest approach to closest approach, with its tide. */
  private loose(n: Node, v0: Vec3, c0: Conic, q: number, crank: number, slots: number, K: number, left: number): ReturnType<TourSearch['along']> {
    const { s } = this;
    const d = new Float64Array(slots).fill(NaN);
    const dts = new Float64Array(slots);
    let at = { r: n.frame.r, v: v0 };
    let c: Conic = c0;
    let t = 0;
    let sum = longitude(s, at.r);
    const longest = Math.min(left, LOOSE_WAIT * (TWO_PI / c0.n));
    const count = new Int32Array(2 * s.moons.length);
    // Crossings on the ellipse as it is near a closest approach, at anomaly nu there; the longitude is `sum` at anomaly c.nu.
    const cross1 = (from: number, only: (nu: number, dt: number) => boolean) => s.moons.forEach((m, j) => {
      if (!(c.rp < m.a && c.ra > m.a)) return;
      const x = Math.acos(clamp1(((c.a * (1 - c.e * c.e)) / m.a - 1) / c.e));
      for (const [g, nu] of [x, -x].entries()) {
        const dt = from + (meanAt(c.e, nu) - meanAt(c.e, c.nu)) / c.n;
        const i = count[2 * j + g];
        if (dt < 3600 || dt > longest || i >= K || !only(nu, dt)) continue;
        if (j === n.at.moon && dt < (0.02 * TWO_PI) / c0.n) continue;
        const slot = (j * 2 + g) * K + i;
        count[2 * j + g]++;
        dts[slot] = dt;
        d[slot] = sum + c.way * (nu - c.nu) - this.paths[j].at(n.at.t + dt);
      }
    });
    cross1(0, (nu) => nu > c.nu);
    for (let k = 0; k < K && t < longest; k++) {
      // To the next closest approach: about there, then right there.
      const from = t;
      for (let i = 0; i < 2; i++) {
        const M = meanAt(c.e, c.nu);
        const up = (i ? -M : M < -1e-3 ? -M : TWO_PI - M) / c.n;
        if (Math.abs(up) < 1) break;
        const g = up > 0 ? coast(s, at.r, at.v, n.at.t + t, up) : ellipse(s, at.r, at.v, up);
        const e = g && conicOf(s, g.r, g.v);
        if (!g || !e) return null;
        at = g;
        c = e;
        t += up;
      }
      if (c.rp < s.rMin) break;
      const l = longitude(s, at.r);
      // (One way round, less what the plane tilts away: the whole turns are what counts.)
      sum = l + TWO_PI * Math.round((sum + c.way * (k === 0 ? wrap(-c0.nu) : TWO_PI) - l) / TWO_PI);
      cross1(t, (_nu, dt) => dt > from);
    }
    return { q, crank, orbit: { rp: c0.rp, ra: c0.ra }, worth: this.value.at(c0), d, dt: dts };
  }

  node(at: Arrival, spent: number, leg: TourLeg | null, prev: Node | null, f = 0, key = ''): Node {
    const frame = passFrame(this.ephem, this.s, this.s.moons[at.moon], at.t);
    return { at, frame, w: relative(at.v, frame), spent, worn: prev && leg ? prev.worn + wear(this.o.each, leg.t1 - leg.t0) : 0, leg, prev, f, key };
  }

  /**
   * The crank that leaves in the plane through where the next moon will be, nearest to the guess's; null when the pass cannot
   * turn that far. (On the way back to the same place, or opposite to it, any plane will do.)
   */
  private across(n: Node, g: { pump: number; crank: number; dt: number; to: number }, w: number): number | null {
    const { s } = this;
    const { r, vM, X, Y, N } = n.frame;
    const there = relativeState(this.ephem, s.central, s.moons[g.to].index, n.at.t + g.dt).r;
    // (The plane turns on the way there: where the moon would be in the plane as it is when the ship leaves.)
    const c0 = conicOf(s, r, leaving(n.frame, w, g.pump, g.crank));
    if (!c0) return null;
    const passes = Math.floor((meanAt(c0.e, c0.nu) + c0.n * g.dt) / TWO_PI) - Math.floor(meanAt(c0.e, c0.nu) / TWO_PI);
    const d = turned(there, s.z, passes * apsisTurn(s, c0) * dot(unit(c0.h), s.z));
    const P = cross(r, d);
    if (norm(P) < 0.02 * norm(r) * norm(d)) return g.crank;
    const c = dot(vM, P) + w * Math.cos(g.pump) * dot(X, P);
    const [a, b] = [w * Math.sin(g.pump) * dot(Y, P), w * Math.sin(g.pump) * dot(N, P)];
    const k = -c / Math.hypot(a, b);
    if (!(Math.abs(k) <= 1)) return null;
    const mid = Math.atan2(b, a);
    const m = s.moons[n.at.moon];
    const most = Math.cos(1.02 * TURN_SHARE * maxTurn(w, m.mu, m.rMin));
    let best: { crank: number; off: number } | null = null;
    for (const q of [mid + Math.acos(k), mid - Math.acos(k)]) {
      const off = Math.abs(wrap(q - g.crank + Math.PI) - Math.PI);
      if (dot(n.w, relative(leaving(n.frame, w, g.pump, q), n.frame)) / (w * w) >= most && (!best || off < best.off)) best = { crank: q, off };
    }
    return best && best.crank;
  }

  /** The leg a guess stands for, exact; null when it does not exist or turns too far. */
  private exact(n: Node, g: { pump: number; crank: number; dt: number; burn: number; to: number }): TourLeg | null {
    const l = this.leg(n, g);
    return l && n.at.low !== undefined && l.rp < n.at.low ? null : l;
  }

  private leg(n: Node, g: { pump: number; crank: number; dt: number; burn: number; to: number }): TourLeg | null {
    const { s, o } = this;
    const m = s.moons[n.at.moon];
    const to = s.moons[g.to];
    const w = norm(n.w);
    const crank = this.across(n, g, w);
    this.closing = crank !== null;
    if (crank === null) return this.kicked(n, g, w);
    this.legs++;
    const q = closeLeg(this.ephem, s, n.frame, w, n.at.t, to, { ...g, crank }, g.burn, this.conics, 0.02 * to.soi + 50e3);
    if (!q) return this.kicked(n, g, w);
    if (n.at.t + q.dt > o.latest) return null;
    const turn = Math.acos(clamp1(dot(n.w, relative(q.v0, n.frame)) / (w * w)));
    if (turn > TURN_SHARE * maxTurn(w, m.mu, m.rMin) * 1.0001) return this.kicked(n, g, w);
    const f1 = relativeState(this.ephem, s.central, to.index, n.at.t + q.dt);
    const c = conicOf(s, f1.r, q.v1);
    if (!c || c.rp < s.rMin || c.ra > o.highest) return null;
    return { from: n.at.moon, to: g.to, t0: n.at.t, t1: n.at.t + q.dt, v0: q.v0, v1: q.v1, rp: ballisticPeriapsis(w, m.mu, turn), burn: g.burn, kick: null, tBurn: n.at.t + q.tBurn, orbit: { rp: c.rp, ra: c.ra } };
  }

  /** The leg a guess stands for on a loose orbit, closed at its highest point. */
  private kicked(n: Node, g: { pump: number; crank: number; dt: number; burn: number; to: number }, w: number): TourLeg | null {
    const { s, o } = this;
    if (g.burn) return null;
    const m = s.moons[n.at.moon];
    const to = s.moons[g.to];
    const c0 = conicOf(s, n.frame.r, leaving(n.frame, w, g.pump, g.crank));
    if (!c0 || c0.ra <= s.calm) return null;
    this.closing = true;
    this.legs++;
    const q = kickLeg(this.ephem, s, n.frame, w, n.at.t, to, g, this.conics, 0.02 * to.soi + 50e3);
    if (!q || n.at.t + q.dt > o.latest) return null;
    const c = conicOf(s, relativeState(this.ephem, s.central, to.index, n.at.t + q.dt).r, q.v1);
    if (!c || c.rp < s.rMin || c.ra > o.highest) return null;
    const turn = Math.acos(clamp1(dot(n.w, relative(q.v0, n.frame)) / (w * w)));
    if (turn > TURN_SHARE * maxTurn(w, m.mu, m.rMin) * 1.0001) return null;
    return { from: n.at.moon, to: g.to, t0: n.at.t, t1: n.at.t + q.dt, v0: q.v0, v1: q.v1, rp: ballisticPeriapsis(w, m.mu, turn), burn: norm(q.kick), kick: q.kick, tBurn: n.at.t + q.tBurn, orbit: { rp: c.rp, ra: c.ra } };
  }

  /** Whether any pass can follow one: after some the next closest approach is in the planet, or no moon is there in time. (Quick: no leg is made exact.) */
  goesOn(at: Arrival): boolean {
    return this.meetings(this.node(at, 0, null, null)).length > 0;
  }

  /** Every leg a pass can lead into, one for each time it meets a moon, the soonest and cheapest first. */
  onward(at: Arrival): TourLeg[] {
    return [...this.legsOn(at)];
  }

  /** The same one by one, each worked out when it is asked for: to look for one that will do. */
  *legsOn(at: Arrival): Generator<TourLeg, void> {
    const n = this.node(at, 0, null, null);
    const seen = new Set<string>();
    for (const g of this.meetings(n)) {
      const l = this.exact(n, g);
      const key = l ? `${l.to},${Math.round(l.t1 / 3600)}` : '';
      if (!l || seen.has(key)) continue;
      seen.add(key);
      yield l;
    }
  }

  /** What the goal takes from a pass, without another moon, m/s, and how the ship leaves for it (a planet's orbit); null: it cannot be. */
  end(at: Arrival): { goalDv: number; last: Tour['last'] } | null {
    return this.finish(this.node(at, 0, null, null));
  }

  /** The goal reached from a node, without another moon. */
  private finish(n: Node): { goalDv: number; f: number; last: Tour['last'] } | null {
    const { s, o } = this;
    const m = s.moons[n.at.moon];
    const w = norm(n.w);
    if (o.goal.kind === 'moon') return n.at.moon === this.goalMoon ? { goalDv: insertionDv(w, m.mu, o.goal.rp, o.goal.ra), f: n.spent + insertionDv(w, m.mu, o.goal.rp, o.goal.ra), last: null } : null;
    if (o.goal.kind === 'capture') return { goalDv: 0, f: n.spent, last: null };
    const most = TURN_SHARE * maxTurn(w, m.mu, m.rMin);
    const pump0 = Math.acos(clamp1(dot(n.w, n.frame.X) / w));
    const crank = Math.atan2(dot(n.w, n.frame.N), dot(n.w, n.frame.Y));
    let best: { goalDv: number; f: number; last: Tour['last'] } | null = null;
    for (const u of STEPS) {
      const q = pump0 + u * most;
      if (!(q > 0 && q < Math.PI)) continue;
      const v = leaving(n.frame, w, q, crank);
      const c = conicOf(s, n.frame.r, v);
      if (!c || c.rp < s.rMin) continue;
      const e = planetEnd(s, c, o.goal);
      if (!e) continue;
      const goalDv = e.dv;
      const f = n.spent + goalDv + (o.price * TWO_PI) / c.n / DAY;
      if (!best || f < best.f) best = { goalDv, f, last: { v, rp: u ? ballisticPeriapsis(w, m.mu, Math.abs(u) * most) : Infinity, orbit: { rp: c.rp, ra: c.ra } } };
    }
    return best;
  }

  /**
   * The best tours from any of `starts` (what each has taken so far, m/s), the best first: at most `count`, each from another start or
   * by other moons. f, what they are ordered by, is delta-v, and time from `since` on and passes at their prices.
   * `ways`: those that begin with another leg each, instead. `most`: only those with f below this are wanted.
   */
  run(starts: readonly { at: Arrival; spent: number }[], since: number, count = 1, ways = false, most = Infinity): { start: number; tour: Tour; f: number }[] {
    const { s, o } = this;
    const beam = o.beam ?? 40;
    const time = (t: number) => (o.price * (t - since)) / DAY;
    const ends: { n: Node; f: number; goalDv: number; last: Tour['last'] }[] = [];
    const heads = new Map<string, number>();
    let worst = most;
    let counted = -1;
    const end = (n: Node) => {
      const e = this.finish(n);
      if (!e) return;
      const q = { n, ...e, f: e.f + n.worn + time(n.at.t) };
      if (ways) {
        // One for each way to begin.
        let h = n;
        while (h.prev?.prev) h = h.prev;
        const id = h.leg ? `${h.leg.to},${Math.round(h.leg.t1 / 1000)}` : '';
        const i = heads.get(id);
        if (i === undefined) { heads.set(id, ends.length); ends.push(q); } else if (q.f < ends[i].f) { ends[i] = q; counted = -1; }
        return;
      }
      ends.push(q);
      if (ends.length > 400) { ends.sort((a, b) => a.f - b.f); ends.length = 200; }
    };
    const limit = () => {
      if (ends.length !== counted) { counted = ends.length; worst = Math.min(most, counted >= count ? ends.map((e) => e.f).sort((a, b) => a - b)[count - 1] : Infinity); }
      return worst;
    };
    // Nodes by what their orbit is still worth, the dearest first: those at a like distance from the goal compete, however many
    // passes brought them there, and a set number of each are followed on.
    const bins = new Map<number, { open: Node[]; left: number }>();
    const seenAt = new Map<string, number>();
    const put = (n: Node, worth: number, ra: number) => {
      const wide = ra > s.calm ? LOOSE_BIN : BIN;
      const k = wide * Math.floor(worth / wide);
      let b = bins.get(k);
      if (!b) bins.set(k, (b = { open: [], left: beam }));
      let i = b.open.length;
      while (i > 0 && b.open[i - 1].f > n.f) i--;
      b.open.splice(i, 0, n);
      if (b.open.length > 4 * beam) b.open.pop();
    };
    const first = new Map<Node, number>();
    starts.forEach((q, i) => {
      const n = this.node(q.at, q.spent, null, null);
      const c = conicOf(s, n.frame.r, q.at.v);
      if (!c) return;
      const worth = this.value.at(c);
      n.f = q.spent + time(q.at.t) + worth;
      first.set(n, i);
      put(n, worth, c.ra);
      end(n);
    });
    for (;;) {
      let top = -Infinity;
      for (const [k, b] of bins) if (b.left > 0 && b.open.length && k > top) top = k;
      if (top === -Infinity) break;
      const bin = bins.get(top)!;
      const n = bin.open.shift()!;
      const cut = limit();
      if (n.f > cut) { bin.open.length = 0; continue; }
      if ((seenAt.get(n.key) ?? Infinity) < n.f) continue;
      bin.left--;
      let done = 0;
      let tried = 0;
      for (const g of this.meetings(n)) {
        if (done >= CLOSED || tried >= 4 * CLOSED || g.f + time(n.at.t) > cut) break;
        const leg = this.exact(n, g);
        if (this.closing) tried++;
        if (!leg) continue;
        done++;
        const spent = n.spent + Math.abs(leg.burn);
        const worth = this.value.at(leg.orbit);
        const f = spent + n.worn + wear(o.each, leg.t1 - leg.t0) + time(leg.t1) + worth;
        const key = `${leg.to},${Math.round(12 * Math.log(leg.orbit.rp))},${Math.round(16 * Math.log(leg.orbit.ra))},${Math.round(leg.t1 / (3 * DAY))}`;
        if ((seenAt.get(key) ?? Infinity) <= f) continue;
        seenAt.set(key, f);
        const c = this.node({ moon: leg.to, t: leg.t1, v: leg.v1 }, spent, leg, n, f, key);
        put(c, worth, leg.orbit.ra);
        end(c);
      }
    }
    ends.sort((a, b) => a.f - b.f);
    const out: { start: number; tour: Tour; f: number }[] = [];
    const seen = new Set<string>();
    for (const e of ends) {
      const legs: TourLeg[] = [];
      let n: Node = e.n;
      for (; n.prev; n = n.prev) legs.unshift(n.leg!);
      const start = first.get(n)!;
      const id = ways ? `${start}:${legs.length ? `${legs[0].to},${Math.round(legs[0].t1 / 1000)}` : ''}` : `${start}:${legs.map((l) => l.to).join()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ start, f: e.f, tour: { legs, goalDv: e.goalDv, dv: legs.reduce((q, l) => q + Math.abs(l.burn), e.goalDv), time: e.n.at.t - n.at.t, last: e.last } });
      if (out.length >= count) break;
    }
    return out;
  }
}

// -- In real gravity ----------------------------------------------------------------

/** A hyperbola about a body from one state on it: velocities far before and far after, its lowest point, and the time to it. */
export function hyperbola(r: Vec3, v: Vec3, mu: number): { before: Vec3; after: Vec3; w: number; rp: number; dt: number } | null {
  const rn = norm(r);
  const energy = dot(v, v) / 2 - mu / rn;
  if (!(energy > 0)) return null;
  const w = Math.sqrt(2 * energy);
  const h = cross(r, v);
  const ev = [0, 1, 2].map((k) => (r[k] * (dot(v, v) - mu / rn) - v[k] * dot(r, v)) / mu) as Vec3;
  const e = norm(ev);
  const p = scale(ev, 1 / e);
  const q = cross(unit(h), p);
  const [c, d] = [1 / e, Math.sqrt(1 - 1 / (e * e))];
  const F = Math.sign(dot(r, v)) * Math.acosh(Math.max(1, (1 + (rn * w * w) / mu) / e));
  const along = (k: number) => [0, 1, 2].map((i) => w * (k * c * p[i] + d * q[i])) as Vec3;
  return { before: along(1), after: along(-1), w, rp: ((e - 1) * mu) / (w * w), dt: (-(e * Math.sinh(F) - F) * mu) / w ** 3 };
}

/** How many spheres of influence from a moon its pull is left to its own hyperbola. */
const CLEAR = 5;

/**
 * Coasting from the center of one moon to that of another as patched conics mean it, but in real gravity in between (`by`): the
 * first and last stretch, near the moons, is an ellipse about the planet, and what a moon's pull still does farther out is
 * taken off or put on the speed there.
 */
export function patched(ephem: Ephemeris, s: MoonSystem, from: Moon | null, to: Moon, by: Coaster): Coaster {
  return (r, v, t, dt, burn) => {
    const near = (m: Moon, u: Vec3) => (CLEAR * m.soi) / Math.max(500, norm(u));
    let q = { r, v };
    let t0 = t;
    let left = dt;
    if (from) {
      const b = relativeState(ephem, s.central, from.index, t);
      const gone = Math.min(0.2 * dt, near(from, [v[0] - b.v[0], v[1] - b.v[1], v[2] - b.v[2]]));
      const c = coast(s, r, v, t, gone);
      if (!c) return null;
      q = withPull(relativeState(ephem, s.central, from.index, t + gone), c, from.mu, 1);
      t0 += gone;
      left -= gone;
    }
    const b1 = relativeState(ephem, s.central, to.index, t + dt);
    const c0 = conicOf(s, q.r, q.v);
    const speed = c0 ? Math.sqrt(Math.max(0, s.mu * (2 / norm(b1.r) - 1 / c0.a))) : 0;
    const last = Math.min(0.2 * dt, (CLEAR * to.soi) / Math.max(500, Math.abs(speed - to.speed), 0.5 * speed));
    const mid = by(q.r, q.v, t0, left - last, burn);
    if (!mid) return null;
    const g = withPull(relativeState(ephem, s.central, to.index, t + dt - last), mid, to.mu, -1);
    const end = coast(s, g.r, g.v, t + dt - last, last);
    return end && { r: end.r, v: end.v, tBurn: mid.tBurn };
  };
}

/** The state with the speed relative to a moon that its pull adds (1) or has added (-1) at that distance. */
function withPull(m: { r: Vec3; v: Vec3 }, q: { r: Vec3; v: Vec3 }, mu: number, sign: 1 | -1): { r: Vec3; v: Vec3 } {
  const u: Vec3 = [q.v[0] - m.v[0], q.v[1] - m.v[1], q.v[2] - m.v[2]];
  const d = Math.hypot(q.r[0] - m.r[0], q.r[1] - m.r[1], q.r[2] - m.r[2]);
  const w2 = dot(u, u);
  const k = Math.sqrt(Math.max(0.01, 1 + (sign * 2 * mu) / d / w2));
  return { r: q.r, v: [m.v[0] + k * u[0], m.v[1] + k * u[1], m.v[2] + k * u[2]] };
}
