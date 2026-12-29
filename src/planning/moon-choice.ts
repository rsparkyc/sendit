/**
 * Tours of moons built by hand (#310): the passes that can follow one (`nextPasses`), and a tour's first passes as a player wants
 * them (`follow`), for the search (moon-capture.ts) to go on from. A choice that cannot be kept is let go of, and said, with
 * the nearest there is; the others are kept.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4). Units: SI, rad.
 */
import type { Ephemeris } from '../physics/types';
import { maxTurn } from './flyby';
import { dot, norm, scale, unit, type Vec3 } from './kepler';
import { relativeState, type MoonSystem } from './moon-system';
import { wear } from './moon-value';
import { conicOf, leaving, passFrame, relative, type Arrival, type TourLeg, type TourSearch } from './moon-tour';

const DAY = 86400;

/** A pass as chosen; what is left out is free. */
export interface PassChoice {
  moon: string;
  /** Near this time, or within this window, s TDB. */
  t?: number | [number, number];
  /** Pass no lower than this, radius, m. */
  low?: number;
  /** Back at the same moon after m of its periods and n revolutions of the ship. */
  resonance?: { m: number; n: number };
}

export interface PassRefusal {
  stop: number;
  why: 'no-moon' | 'out-of-reach' | 'date' | 'altitude' | 'resonance' | 'time';
  /** The nearest time there is. */
  nearest?: number;
  /** The highest pass there is, radius, m. */
  highest?: number;
}

/** A tour begun: from which start, and the legs after it. */
export interface Path { start: number; first: Arrival; legs: TourLeg[]; spent: number; f: number }

/** Where a path has come to. */
export const arrivalOf = (p: { first: Arrival; legs: readonly TourLeg[] }): Arrival => {
  const l = p.legs.at(-1);
  return l ? { moon: l.to, t: l.t1, v: l.v1 } : p.first;
};

/** A return to the same moon as periods of the moon and revolutions of the ship, when both are whole; null otherwise. */
export function resonanceOf(s: MoonSystem, ephem: Ephemeris, l: TourLeg): { m: number; n: number } | null {
  if (l.from !== l.to) return null;
  const c = conicOf(s, relativeState(ephem, s.central, s.moons[l.from].index, l.t0).r, l.v0);
  if (!c) return null;
  const m = (l.t1 - l.t0) / s.moons[l.from].period;
  const n = ((l.t1 - l.t0) * c.n) / (2 * Math.PI);
  return Math.abs(m - Math.round(m)) < 0.05 && Math.abs(n - Math.round(n)) < 0.1 ? { m: Math.round(m), n: Math.round(n) } : null;
}

/** The smallest and the largest orbit about the planet a pass can leave a ship on that comes to it so. */
export function reachOf(ephem: Ephemeris, s: MoonSystem, at: Arrival, highest: number): { smallest: { rp: number; ra: number }; largest: { rp: number; ra: number } } | null {
  const m = s.moons[at.moon];
  const f = passFrame(ephem, s, m, at.t);
  const u = relative(at.v, f);
  const w = norm(u);
  const most = maxTurn(w, m.mu, m.rMin);
  const pump = Math.acos(Math.max(-1, Math.min(1, dot(u, f.X) / w)));
  const crank = Math.atan2(dot(u, f.N), dot(u, f.Y));
  let out: { smallest: { rp: number; ra: number }; largest: { rp: number; ra: number } } | null = null;
  for (let i = -12; i <= 12; i++) {
    const c = conicOf(s, f.r, leaving(f, w, Math.max(1e-3, Math.min(Math.PI - 1e-3, pump + (i / 12) * most)), crank));
    if (!c || c.rp < s.rMin || c.ra > highest) continue;
    const o = { rp: c.rp, ra: c.ra };
    if (!out) out = { smallest: o, largest: o };
    else if (o.ra < out.smallest.ra) out.smallest = o;
    else if (o.ra > out.largest.ra) out.largest = o;
  }
  return out;
}

/** What a picture of a pass takes. */
export function passPicture(before: ArrayLike<number>, after: ArrayLike<number>, moon: { r: Vec3; v: Vec3 }) {
  const [a, b] = [[before[0], before[1], before[2]] as Vec3, [after[0], after[1], after[2]] as Vec3];
  // (The moon turns the ship toward itself: the lowest point is on the other side.)
  const lowest = unit([a[0] - b[0], a[1] - b[1], a[2] - b[2]]);
  const X = unit(moon.v);
  const h = [moon.r[1] * moon.v[2] - moon.r[2] * moon.v[1], moon.r[2] * moon.v[0] - moon.r[0] * moon.v[2], moon.r[0] * moon.v[1] - moon.r[1] * moon.v[0]] as Vec3;
  const N = unit(h);
  const Y = unit([X[1] * N[2] - X[2] * N[1], X[2] * N[0] - X[0] * N[2], X[0] * N[1] - X[1] * N[0]]);
  return {
    before: a, after: b, lowest, moon: scale(moon.v, 1), turn: Math.acos(Math.max(-1, Math.min(1, dot(a, b) / norm(a) / norm(b)))),
    crank: Math.atan2(dot(b, N), dot(b, Y)), side: (dot(lowest, X) > 0 ? 'ahead' : 'behind') as 'ahead' | 'behind',
  };
}

/** How many tours are followed from choice to choice. */
const KEPT = 60;

/**
 * The tours whose first passes are the ones chosen, the best first. `free`: a search for the goal 'capture', to which every orbit is as
 * good (what is chosen need not lead to the goal); `rest`: what an orbit still takes to the goal, m/s.
 */
export function follow(ephem: Ephemeris, s: MoonSystem, starts: readonly { at: Arrival; spent: number }[], choices: readonly PassChoice[], free: TourSearch, rest: (o: { rp: number; ra: number }) => number, since: number): { paths: Path[]; refused: PassRefusal[]; kept: number } {
  const { price, each } = free.o;
  const refused: PassRefusal[] = [];
  const worth = (at: Arrival, spent: number, worn: number) => {
    const c = conicOf(s, relativeState(ephem, s.central, s.moons[at.moon].index, at.t).r, at.v);
    return spent + worn + (price * (at.t - since)) / DAY + (c ? Math.min(2000, rest(c)) : 2000);
  };
  let paths: Path[] = starts.map((q, i) => ({ start: i, first: q.at, legs: [], spent: q.spent, f: worth(q.at, q.spent, 0) }));
  /** What a set of ways on is narrowed to by one choice, or a refusal and all of it. */
  const narrowed = (k: number, all: Path[]): Path[] => {
    const c = choices[k];
    let out = all;
    if (c.resonance) {
      const { m, n } = c.resonance;
      const some = out.filter((p) => { const l = p.legs.at(-1); const z = l && resonanceOf(s, ephem, l); return z && z.m === m && z.n === n; });
      if (some.length) out = some;
      else refused.push({ stop: k, why: 'resonance' });
    }
    if (c.t !== undefined) {
      const P = s.moons.find((m) => m.id === c.moon)!.period;
      const [t0, t1] = typeof c.t === 'number' ? [c.t - P / 2, c.t + P / 2] : c.t;
      const off = (p: Path) => { const { t } = arrivalOf(p); return Math.max(0, t0 - t, t - t1); };
      const some = out.filter((p) => off(p) === 0);
      if (some.length) {
        const mid = c.t;
        // (Of those near it the nearest, unless it is much dearer.)
        out = typeof mid === 'number' ? some.map((p) => ({ ...p, f: p.f + (50 * Math.abs(arrivalOf(p).t - mid)) / P })) : some;
      } else {
        const near = out.reduce((p, q) => (off(q) < off(p) ? q : p));
        // (Of those as near the best, and that one's date is the one told.)
        out = out.filter((p) => off(p) <= off(near) + P / 2).map((p) => ({ ...p, f: p.f + (50 * (off(p) - off(near))) / P })).sort((a, b) => a.f - b.f);
        refused.push({ stop: k, why: 'date', nearest: arrivalOf(out[0]).t });
      }
    }
    return out.sort((a, b) => a.f - b.f).slice(0, KEPT);
  };
  for (const [k, c] of choices.entries()) {
    const moon = s.moons.findIndex((m) => m.id === c.moon);
    if (moon < 0) { refused.push({ stop: k, why: 'no-moon' }); return { paths, refused, kept: k }; }
    let all: Path[];
    if (!k) all = paths.filter((p) => p.first.moon === moon);
    else {
      const on = paths.flatMap((p) => {
        const at = arrivalOf(p);
        return free.onward(at).filter((l) => l.to === moon).map((l): Path => ({ start: p.start, first: p.first, legs: [...p.legs, l], spent: p.spent + Math.abs(l.burn), f: worth({ moon: l.to, t: l.t1, v: l.v1 }, p.spent + Math.abs(l.burn), [...p.legs, l].reduce((d, z) => d + wear(each, z.t1 - z.t0), 0)) }));
      });
      const { low } = choices[k - 1];
      const high = low === undefined ? on : on.filter((p) => p.legs[k - 1].rp >= low);
      if (on.length && !high.length) refused.push({ stop: k - 1, why: 'altitude', highest: Math.max(...on.map((p) => p.legs[k - 1].rp)) });
      all = high.length ? high : on;
    }
    if (!all.length) {
      const from = Array.isArray(c.t) ? c.t[0] : c.t;
      refused.push({ stop: k, why: from !== undefined && from > free.o.latest ? 'time' : 'out-of-reach' });
      return { paths, refused, kept: k };
    }
    paths = narrowed(k, all);
  }
  return { paths, refused, kept: choices.length };
}
