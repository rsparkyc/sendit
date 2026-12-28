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
import { apsisBurn, changeDv, GoalValue, NEVER, type MoonGoal } from './moon-value';

const DAY = 86400;
const TWO_PI = 2 * Math.PI;
const wrap = (x: number) => x - TWO_PI * Math.floor(x / TWO_PI);
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));

/** Share of the most a moon can turn that a planned pass uses: what is left takes up what the real flight changes. */
const TURN_SHARE = 0.96;

/** A pass of a moon about to happen: when, and the velocity about the planet as the ship gets there. */
export interface Arrival { moon: number; t: number; v: Vec3 }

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
  /** Change of speed at the first highest point after the pass, m/s (0: none), and when. */
  burn: number;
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
  /** What a day counts for, and what each pass does (its corrections), m/s. */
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

/** The orbit through a state, with the true anomaly there; null when it is not closed. */
export function conicOf(s: MoonSystem, r: Vec3, v: Vec3): Conic | null {
  const rn = norm(r);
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
export function coast(s: MoonSystem, r: Vec3, v: Vec3, dt: number): { r: Vec3; v: Vec3; passes: number } | null {
  const c = conicOf(s, r, v);
  if (!c) return null;
  const q = keplerPropagate(r, v, dt, s.mu);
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

/** The leg flown: to its highest point, a change of speed there, and on. */
function fly(s: MoonSystem, r: Vec3, v: Vec3, dt: number, burn: number): { r: Vec3; v: Vec3; passes: number; tBurn: number } | null {
  if (!burn) { const q = coast(s, r, v, dt); return q && { ...q, tBurn: NaN }; }
  const c = conicOf(s, r, v);
  if (!c) return null;
  const up = wrap(Math.PI - meanAt(c.e, c.nu)) / c.n;
  if (!(up < dt)) return null;
  const top = coast(s, r, v, up)!;
  const on = norm(top.v);
  const q = coast(s, top.r, scale(top.v, 1 + burn / on), dt - up);
  return q && { r: q.r, v: q.v, passes: top.passes + q.passes, tBurn: up };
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

/** Coasting about the planet from r, v at t for dt; null when it cannot be flown. */
export type Coaster = (r: Vec3, v: Vec3, t: number, dt: number, burn: number) => { r: Vec3; v: Vec3; tBurn: number } | null;

/**
 * The way of leaving a pass (pump, crank) that meets the center of moon `to` about dt later, with the speed relative to the moon kept.
 * Null when none is found near the guess. `turn` is not looked at here.
 */
export function closeLeg(ephem: Ephemeris, s: MoonSystem, f: PassFrame, w: number, t: number, to: Moon, guess: { pump: number; crank: number; dt: number }, burn: number, by: Coaster, tol: number, rounds = 8): { pump: number; crank: number; dt: number; v0: Vec3; v1: Vec3; tBurn: number; miss: number } | null {
  // Unknowns in units that move the end about as far each: angles by the length of the way, time by the speed there.
  const far = w * guess.dt;
  const per = [1, 1, far / to.speed];
  let x = [guess.pump, guess.crank, guess.dt / per[2]];
  const at = (u: number[]) => {
    const v0 = leaving(f, w, u[0], u[1]);
    const q = by(f.r, v0, t, u[2] * per[2], burn);
    if (!q) return null;
    const m = relativeState(ephem, s.central, to.index, t + u[2] * per[2]);
    return { v0, q, e: [q.r[0] - m.r[0], q.r[1] - m.r[1], q.r[2] - m.r[2]] };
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
 * closeLeg for a guess from another model, which can be hours off, half an orbit of the moon. First the pump and crank at which
 * the ship crosses the moon's distance where the moon is, whenever that is: how far apart they are then is close to linear in
 * both, which the place at a given time is not.
 */
export function followLeg(ephem: Ephemeris, s: MoonSystem, f: PassFrame, w: number, t: number, to: Moon, guess: { pump: number; crank: number; dt: number }, burn: number, by: Coaster, tol: number): ReturnType<typeof closeLeg> {
  const there = relativeState(ephem, s.central, to.index, t + guess.dt);
  const q0 = by(f.r, leaving(f, w, guess.pump, guess.crank), t, guess.dt, burn);
  if (!q0) return null;
  // Inward or outward, there: as the guess's own model has it, or this one's.
  const out = dot(q0.r, q0.v) >= 0 ? 1 : -1;
  const crossing = (pump: number, crank: number, dt0: number) => {
    let dt = dt0;
    let q = by(f.r, leaving(f, w, pump, crank), t, dt, burn);
    for (let k = 0; q && k < 5; k++) {
      const m = relativeState(ephem, s.central, to.index, t + dt);
      const c = conicOf(s, q.r, q.v);
      const d = norm(m.r);
      if (!c || !(c.rp < d && c.ra > d)) return null;
      const nu = out * Math.acos(clamp1((c.a * (1 - c.e * c.e) / d - 1) / c.e));
      const more = (meanAt(c.e, nu) - meanAt(c.e, c.nu)) / c.n;
      dt += more;
      if (Math.abs(more) < 5) {
        const across = unit(m.v);
        const up = unit(cross(m.r, m.v));
        const e = [q.r[0] - m.r[0], q.r[1] - m.r[1], q.r[2] - m.r[2]];
        // (Along the moon's orbit by the angle: half way round is no nearer than it looks.)
        const x = dot(q.r, across);
        const y = dot(q.r, unit(m.r));
        return { dt, e: [d * Math.atan2(x, y), dot(e, up)] };
      }
      if (!(dt > 0)) return null;
      q = by(f.r, leaving(f, w, pump, crank), t, dt, burn);
    }
    return null;
  };
  let x = { pump: guess.pump, crank: guess.crank, dt: guess.dt };
  if (Math.abs(dot(there.r, q0.v)) > 0.1 * norm(there.r) * norm(q0.v)) {
    let now = crossing(x.pump, x.crank, x.dt);
    for (let k = 0; now && k < 12; k++) {
      const miss = Math.hypot(now.e[0], now.e[1]);
      if (miss < Math.max(tol, 0.2 * to.soi)) break;
      const h = 1e-6;
      const a = crossing(x.pump + h, x.crank, now.dt);
      const b = crossing(x.pump, x.crank + 10 * h, now.dt);
      if (!a || !b) { now = null; break; }
      const J = [[(a.e[0] - now.e[0]) / h, (b.e[0] - now.e[0]) / (10 * h)], [(a.e[1] - now.e[1]) / h, (b.e[1] - now.e[1]) / (10 * h)]];
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      const d = [-(now.e[0] * J[1][1] - J[0][1] * now.e[1]) / det, -(J[0][0] * now.e[1] - now.e[0] * J[1][0]) / det];
      const cap = Math.min(1, 0.02 / Math.abs(d[0]), 0.05 / Math.abs(d[1]));
      x = { pump: x.pump + cap * d[0], crank: x.crank + cap * d[1], dt: now.dt };
      now = crossing(x.pump, x.crank, x.dt);
      if (now) x.dt = now.dt;
    }
    if (!now) x = guess;
  }
  return closeLeg(ephem, s, f, w, t, to, x, burn, by, tol, 12);
}

// -- The search --------------------------------------------------------------------

interface Node {
  at: Arrival;
  frame: PassFrame;
  /** Velocity relative to the moon on arriving. */
  w: Vec3;
  spent: number;
  passes: number;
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
const REVS = 6;
/** Ways on from one pass that are made exact. */
const CLOSED = 14;
/** Orbits this close in what they are worth, m/s, compete with each other. */
const BIN = 1;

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
    this.conics = (r, v, _t, dt, burn) => fly(s, r, v, dt, burn);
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
              if (c0 && c0.rp >= s.rMin && c0.ra <= o.highest) row = this.along(n, c0, lon0, q, crank, wants, slots, K, left);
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
                out.push({ pump: was.q + x * (row.q - was.q), crank: was.crank + x * (row.crank - was.crank), dt, burn: wants, to: Math.floor(k / (2 * K)), f: n.spent + (n.passes + 1) * o.each + Math.abs(wants) + worth + (o.price * dt) / DAY });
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

  node(at: Arrival, spent: number, leg: TourLeg | null, prev: Node | null, f = 0, key = ''): Node {
    const frame = passFrame(this.ephem, this.s, this.s.moons[at.moon], at.t);
    return { at, frame, w: relative(at.v, frame), spent, passes: prev ? prev.passes + 1 : 0, leg, prev, f, key };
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
    const { s, o } = this;
    const m = s.moons[n.at.moon];
    const to = s.moons[g.to];
    const w = norm(n.w);
    const crank = this.across(n, g, w);
    this.closing = crank !== null;
    if (crank === null) return null;
    this.legs++;
    const q = closeLeg(this.ephem, s, n.frame, w, n.at.t, to, { ...g, crank }, g.burn, this.conics, 0.02 * to.soi + 50e3);
    if (!q || n.at.t + q.dt > o.latest) return null;
    const turn = Math.acos(clamp1(dot(n.w, relative(q.v0, n.frame)) / (w * w)));
    if (turn > TURN_SHARE * maxTurn(w, m.mu, m.rMin) * 1.0001) return null;
    const f1 = relativeState(this.ephem, s.central, to.index, n.at.t + q.dt);
    const c = conicOf(s, f1.r, q.v1);
    if (!c || c.rp < s.rMin || c.ra > o.highest) return null;
    return { from: n.at.moon, to: g.to, t0: n.at.t, t1: n.at.t + q.dt, v0: q.v0, v1: q.v1, rp: ballisticPeriapsis(w, m.mu, turn), burn: g.burn, tBurn: n.at.t + q.tBurn, orbit: { rp: c.rp, ra: c.ra } };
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
      const goalDv = changeDv(s.mu, c, o.goal);
      const f = n.spent + goalDv + (o.price * TWO_PI) / c.n / DAY;
      if (!best || f < best.f) best = { goalDv, f, last: { v, rp: u ? ballisticPeriapsis(w, m.mu, Math.abs(u) * most) : Infinity, orbit: { rp: c.rp, ra: c.ra } } };
    }
    return best;
  }

  /**
   * The best tours from any of `starts` (what each has taken so far, m/s), the best first: at most `count`, each from another start or
   * by other moons. f, what they are ordered by, is delta-v, and time from `since` on and passes at their prices.
   */
  run(starts: readonly { at: Arrival; spent: number }[], since: number, count = 1): { start: number; tour: Tour; f: number }[] {
    const { s, o } = this;
    const beam = o.beam ?? 40;
    const time = (t: number) => (o.price * (t - since)) / DAY;
    const ends: { n: Node; f: number; goalDv: number; last: Tour['last'] }[] = [];
    const end = (n: Node) => {
      const e = this.finish(n);
      if (e) ends.push({ n, ...e, f: e.f + n.passes * o.each + time(n.at.t) });
      if (ends.length > 400) { ends.sort((a, b) => a.f - b.f); ends.length = 200; }
    };
    const limit = () => (ends.length >= count ? [...ends].sort((a, b) => a.f - b.f)[count - 1].f : Infinity);
    // Nodes by what their orbit is still worth, the dearest first: those at a like distance from the goal compete, however many
    // passes brought them there, and a set number of each are followed on.
    const bins = new Map<number, { open: Node[]; left: number }>();
    const seenAt = new Map<string, number>();
    const put = (n: Node, worth: number) => {
      const k = Math.floor(worth / BIN);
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
      put(n, worth);
      end(n);
    });
    for (;;) {
      let top = -Infinity;
      for (const [k, b] of bins) if (b.left > 0 && b.open.length && k > top) top = k;
      if (top === -Infinity) break;
      const bin = bins.get(top)!;
      const n = bin.open.shift()!;
      const most = limit();
      if (n.f > most) { bin.open.length = 0; continue; }
      if ((seenAt.get(n.key) ?? Infinity) < n.f) continue;
      bin.left--;
      let done = 0;
      let tried = 0;
      for (const g of this.meetings(n)) {
        if (done >= CLOSED || tried >= 4 * CLOSED || g.f + time(n.at.t) > most) break;
        const leg = this.exact(n, g);
        if (this.closing) tried++;
        if (!leg) continue;
        done++;
        const spent = n.spent + Math.abs(leg.burn);
        const worth = this.value.at(leg.orbit);
        const f = spent + (n.passes + 1) * o.each + time(leg.t1) + worth;
        const key = `${leg.to},${Math.round(12 * Math.log(leg.orbit.rp))},${Math.round(16 * Math.log(leg.orbit.ra))},${Math.round(leg.t1 / (3 * DAY))}`;
        if ((seenAt.get(key) ?? Infinity) <= f) continue;
        seenAt.set(key, f);
        const c = this.node({ moon: leg.to, t: leg.t1, v: leg.v1 }, spent, leg, n, f, key);
        put(c, worth);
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
      const id = `${start}:${legs.map((l) => l.to).join()}`;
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
      const c = coast(s, r, v, gone);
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
    const end = coast(s, g.r, g.v, last);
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
