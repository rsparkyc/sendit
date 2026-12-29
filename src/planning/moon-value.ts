/**
 * What it takes, at the least, to get from an orbit about a planet to a goal with the help of its moons (#310): the guide of
 * the tour search (moon-tour.ts), which needs to know early which of many passes lead somewhere.
 *
 * Moons on circles in one plane, always there when the ship comes by. So it is a limit from below, not a plan: real passes
 * wait for their moon. Every orbit of a grid (periapsis, apoapsis) can be changed by a pass of any moon it crosses, as far as
 * one pass turns it, or by a burn at its highest or lowest point; a revolution costs its time at a price in m/s a day, a pass some m/s for its corrections (`wear`). The
 * least total over all ways on is found by going over the grid until nothing changes.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4). Units: SI.
 */
import { maxTurn } from './flyby';
import { crossingSpeed, insertionDv, type Moon, type MoonSystem } from './moon-system';

const DAY = 86400;

/** What the pass after a short leg takes in corrections, m/s, and the length of leg, s, from which it is less. */
export const EACH = 14;
const SHORT = 12 * DAY;
/**
 * What a leg of dt should take in corrections, m/s: what a pass makes of a small miss has to be put right on the way to the next, and
 * the shorter that is the more it takes. From tours flown at Jupiter (101 passes, 2 arrivals): 14 m/s for legs up to 12 days, 7 for 12 to
 * 20, 3 for 20 to 40, less than 1 for longer ones.
 */
export const wear = (each: number, dt: number): number => each * Math.min(1, (SHORT / dt) ** 2);

/** What the tour is for. Radii from the center, m. */
export type MoonGoal =
  /** Just captured: the orbit after the burn at the planet will do. */
  | { kind: 'capture' }
  /** An orbit about the planet, with its highest point at ra; rp null: no higher than ra, its lowest point wherever that is cheapest, clear of the moons' orbits (planetEnd). */
  | { kind: 'planet'; rp: number | null; ra: number }
  /** An orbit about a moon, reached by a burn at its closest approach. */
  | { kind: 'moon'; moon: string; rp: number; ra: number };

/** Speed at radius r on the orbit rp x ra. */
export const speedAt = (mu: number, rp: number, ra: number, r: number): number => Math.sqrt(Math.max(0, 2 * mu * (1 / r - 1 / (rp + ra))));
export const periodOf = (mu: number, rp: number, ra: number): number => 2 * Math.PI * Math.sqrt(((rp + ra) / 2) ** 3 / mu);

/** Two burns at highest and lowest points from one orbit to another in its plane and with its apsides, the cheaper order, m/s. */
export function changeDv(mu: number, a: { rp: number; ra: number }, b: { rp: number; ra: number }): number {
  const step = (rp0: number, ra0: number, rp1: number, ra1: number, r: number) => Math.abs(speedAt(mu, rp0, ra0, r) - speedAt(mu, rp1, ra1, r));
  const high = a.ra >= b.rp ? step(a.rp, a.ra, b.rp, a.ra, a.ra) + step(b.rp, a.ra, b.rp, b.ra, b.rp) : Infinity;
  const low = b.ra >= a.rp ? step(a.rp, a.ra, a.rp, b.ra, a.rp) + step(a.rp, b.ra, b.rp, b.ra, b.ra) : Infinity;
  return Math.min(high, low);
}

/**
 * The orbit about the planet that ends a tour from another one, and what it takes, m/s. With both ends asked for, just that. With its
 * lowest point left open: the cheapest one no higher than ra that keeps clear of every moon's orbit, since on one that does not,
 * sooner or later the ship meets the moon again.
 */
export function planetEnd(s: Pick<MoonSystem, 'mu' | 'bands' | 'rMin'>, a: { rp: number; ra: number }, goal: { rp: number | null; ra: number }): { dv: number; rp: number; ra: number } | null {
  if (goal.rp !== null) return { dv: changeDv(s.mu, a, { rp: goal.rp, ra: goal.ra }), rp: goal.rp, ra: goal.ra };
  let best: { dv: number; rp: number; ra: number } | null = null;
  let lo = s.rMin;
  for (const b of [...s.bands, { lo: Infinity, hi: Infinity }]) {
    if (b.lo > lo) {
      const rp = Math.max(a.rp, lo);
      const ra = Math.min(a.ra, goal.ra, b.lo);
      // (Higher than the way there reaches: the lowest there is, round.)
      const o = ra >= rp ? { rp, ra } : lo <= Math.min(goal.ra, b.lo) ? (rp > lo && a.rp > Math.min(goal.ra, b.lo) ? { rp: Math.min(goal.ra, b.lo), ra: Math.min(goal.ra, b.lo) } : { rp: lo, ra: lo }) : null;
      const dv = o ? changeDv(s.mu, a, o) : Infinity;
      if (o && dv < (best?.dv ?? Infinity)) best = { dv, ...o };
    }
    lo = Math.max(lo, b.hi);
    if (lo > goal.ra) break;
  }
  return best;
}

/** The orbit after a tangential change of speed dv at its highest point (at 'low': its lowest); null when it does not stay closed. */
export function apsisBurn(mu: number, o: { rp: number; ra: number }, dv: number, at: 'high' | 'low'): { rp: number; ra: number } | null {
  const r = at === 'high' ? o.ra : o.rp;
  const v = speedAt(mu, o.rp, o.ra, r) + dv;
  const other = 1 / ((2 * mu) / (r * v) ** 2 - 1 / r);
  if (!(v > 0) || !(other > 0)) return null;
  return other < r ? { rp: other, ra: r } : { rp: r, ra: other };
}

/** Pump angle (from the moon's velocity) of the orbit where it crosses moon m, for relative speed w. */
export function pumpOf(mu: number, m: Moon, rp: number, ra: number, w: number): number {
  const v2 = 2 * mu * (1 / m.a - 1 / (rp + ra));
  return Math.acos(Math.max(-1, Math.min(1, (v2 - m.speed ** 2 - w * w) / (2 * w * m.speed))));
}

/** The orbit after leaving moon m at relative speed w and pump angle q, in the plane; null when it escapes. */
export function orbitFrom(mu: number, m: Moon, w: number, q: number): { rp: number; ra: number; sense: 1 | -1 } | null {
  const vt = m.speed + w * Math.cos(q);
  const vr = w * Math.sin(q);
  const inv = 2 / m.a - (vt * vt + vr * vr) / mu;
  if (!(inv > 0)) return null;
  const e = Math.sqrt(Math.max(0, 1 - (inv * (vt * m.a) ** 2) / mu));
  return { rp: (1 - e) / inv, ra: (1 + e) / inv, sense: vt >= 0 ? 1 : -1 };
}

const PUMPS = [-1, -0.6, -0.3, 0.3, 0.6, 1];
export const APSIS_BURNS = [15, 30, 60, 120, 240];
/** Worth of an orbit the goal cannot be reached from. */
export const NEVER = 1e5;

export class GoalValue {
  private readonly lowP: number;
  private readonly lowA: number;
  private readonly stepP: number;
  private readonly stepA: number;
  private readonly nP = 36;
  private readonly nA = 60;
  private readonly v: Float64Array;
  private readonly t: Float64Array;

  /** `price`: what a day counts for, m/s. `highest`: the largest apoapsis allowed, m. `each`: what a pass counts for, m/s; null: burns alone. */
  constructor(readonly s: MoonSystem, readonly goal: MoonGoal, readonly price: number, readonly highest: number, each: number | null) {
    const outer = Math.max(...s.moons.map((m) => m.a), goal.kind === 'planet' ? goal.rp ?? 0 : 0, 2 * s.rMin);
    this.lowP = Math.log(s.rMin);
    this.stepP = (Math.log(1.6 * outer) - this.lowP) / (this.nP - 1);
    this.lowA = Math.log(goal.kind === 'planet' ? Math.max(s.rMin, 0.8 * goal.ra) : 1.5 * s.rMin);
    this.stepA = (Math.log(highest) - this.lowA) / (this.nA - 1);
    const { nP, nA } = this;
    const N = nP * nA;
    this.v = new Float64Array(N).fill(NEVER);
    this.t = new Float64Array(N);
    // Every way on from every orbit: its price, and the four orbits of the grid around where it leads.
    const from: number[] = [];
    const cost: number[] = [];
    const days: number[] = [];
    const to: number[] = [];
    const share: number[] = [];
    for (let i = 0; i < nP; i++) {
      for (let j = 0; j < nA; j++) {
        const o = { rp: Math.exp(this.lowP + i * this.stepP), ra: Math.exp(this.lowA + j * this.stepA) };
        if (o.ra < o.rp) continue;
        const k = i * nA + j;
        const g = this.direct(o);
        const T = periodOf(s.mu, o.rp, o.ra) / DAY;
        if (g < NEVER) { this.v[k] = g; }
        const add = (q: { rp: number; ra: number } | null, dv: number) => {
          if (!q || q.rp < s.rMin || q.ra > highest) return;
          const x = this.place(q);
          from.push(k); cost.push(dv + price * T); days.push(T); to.push(x.k); share.push(x.p, x.a);
        };
        for (const m of each === null ? [] : s.moons) {
          const w = crossingSpeed(s.mu, m.a, o.rp, o.ra, m.sense);
          if (!(w > 30)) continue;
          const p = pumpOf(s.mu, m, o.rp, o.ra, w);
          const most = 0.95 * maxTurn(w, m.mu, m.rMin);
          for (const u of PUMPS) {
            const q = p + u * most;
            const next = q > 0 && q < Math.PI ? orbitFrom(s.mu, m, w, q) : null;
            if (next && next.sense === 1) add(next, wear(each!, T * DAY));
          }
        }
        for (const d of APSIS_BURNS) for (const sign of [1, -1]) for (const at of ['high', 'low'] as const) add(apsisBurn(s.mu, o, sign * d, at), d);
      }
    }
    const { v, t } = this;
    for (let round = 0; round < 300; round++) {
      let most = 0;
      for (let n = 0; n < from.length; n++) {
        // (There and back in turn: what is known goes both ways fast.)
        const e = round % 2 ? from.length - 1 - n : n;
        const k = to[e];
        const p = share[2 * e];
        const a = share[2 * e + 1];
        const next = cost[e] + (1 - p) * ((1 - a) * v[k] + a * v[k + 1]) + p * ((1 - a) * v[k + nA] + a * v[k + nA + 1]);
        const now = v[from[e]];
        if (next < now - 0.01) {
          v[from[e]] = next;
          t[from[e]] = days[e] + (1 - p) * ((1 - a) * t[k] + a * t[k + 1]) + p * ((1 - a) * t[k + nA] + a * t[k + nA + 1]);
          most = Math.max(most, now - next);
        }
      }
      if (most < 0.1) break;
    }
  }

  /** Where an orbit is on the grid: its corner, and the shares of the next ones. */
  private place(o: { rp: number; ra: number }): { k: number; p: number; a: number } {
    const p = Math.max(0, Math.min(this.nP - 1.000001, (Math.log(o.rp) - this.lowP) / this.stepP));
    const a = Math.max(0, Math.min(this.nA - 1.000001, (Math.log(o.ra) - this.lowA) / this.stepA));
    const i = Math.floor(p);
    const j = Math.floor(a);
    return { k: i * this.nA + j, p: p - i, a: a - j };
  }

  /** What the goal takes from an orbit without another pass, m/s; NEVER when it cannot be. */
  direct(o: { rp: number; ra: number }): number {
    const { goal, s } = this;
    if (goal.kind === 'capture') return 0;
    if (goal.kind === 'planet') return Math.min(NEVER, planetEnd(s, o, goal)?.dv ?? NEVER);
    const m = s.moons.find((q) => q.id === goal.moon);
    const w = m ? crossingSpeed(s.mu, m.a, o.rp, o.ra, m.sense) : NaN;
    return Number.isFinite(w) ? insertionDv(w, m!.mu, goal.rp, goal.ra) : NEVER;
  }

  private read(f: Float64Array, o: { rp: number; ra: number }): number {
    const { k, p, a } = this.place(o);
    return (1 - p) * ((1 - a) * f[k] + a * f[k + 1]) + p * ((1 - a) * f[k + this.nA] + a * f[k + this.nA + 1]);
  }
  /** The least it takes from an orbit, m/s, its time counted at the price. */
  at(o: { rp: number; ra: number }): number {
    return o.rp < this.s.rMin * 0.999 || o.ra > this.highest * 1.001 ? NEVER : this.read(this.v, o);
  }
  /** Days that takes. */
  days(o: { rp: number; ra: number }): number { return this.read(this.t, o); }
}
