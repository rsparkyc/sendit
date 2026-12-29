/**
 * A tour of moons in real gravity (#310). The search (moon-tour.ts) works on ellipses; between the first passes, on orbits of
 * months, the Sun and the other moons move the next pass by days, and everything after it. So the tour is gone over leg by leg:
 * each is closed again with the way between the moons flown, and where that no longer fits what comes after, the rest is
 * searched for again from there. What comes out costs what it costs in real gravity, without the corrections of the flight.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4). Units: SI, rad.
 */
import type { Ephemeris } from '../physics/types';
import { ballisticPeriapsis, maxTurn } from './flyby';
import { dot, norm, scale, type Vec3 } from './kepler';
import { insertionDv, type MoonSystem } from './moon-system';
import { conicOf, followLeg, kickLeg, passFrame, wayAtTop, patched, relative, TourSearch, type Arrival, type Coaster, type Tour, type TourLeg, type TourSettings } from './moon-tour';
import { changeDv } from './moon-value';

const DAY = 86400;
/** The most of a moon's turn a leg in real gravity may take. */
const FULL = 0.99;
/** A pass this much off its time, s, still fits the tour behind it. */
const FITS = 8 * 3600;
/** Ways on tried from one place. */
const WAYS = 6;

export interface RealTour extends Tour {
  /** How often the rest was searched for again, and legs flown. */
  searches: number;
  flown: number;
  /** Arrival at the last moon. */
  end: Arrival;
}

/** One leg closed in real gravity from an arrival, like `like`; null when there is none, or none safe. */
export function realLeg(ephem: Ephemeris, s: MoonSystem, at: Arrival, like: TourLeg, by: Coaster, highest: number): TourLeg | null {
  const m = s.moons[like.from];
  const to = s.moons[like.to];
  const f = passFrame(ephem, s, m, at.t);
  const u = relative(at.v, f);
  const w = norm(u);
  const was = passFrame(ephem, s, m, like.t0);
  const v0 = relative(like.v0, was);
  const guess = { pump: Math.acos(Math.max(-1, Math.min(1, dot(v0, was.X) / norm(v0)))), crank: Math.atan2(dot(v0, was.N), dot(v0, was.Y)), dt: like.t1 - like.t0 };
  const real = patched(ephem, s, m, to, by);
  const tol = 0.02 * to.soi + 50e3;
  const most = FULL * maxTurn(w, m.mu, m.rMin);
  const turnOf = (v: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(relative(v, f), u) / (w * w))));
  type Closed = { v0: Vec3; dt: number; v1: Vec3; tBurn: number; burn: number; kick: Vec3 | null };
  let q = null as Closed | null;
  const byPass = () => {
    const z = followLeg(ephem, s, f, w, at.t, to, guess, like.burn, real, tol);
    if (z && turnOf(z.v0) <= most) q = { ...z, burn: like.burn, kick: null };
  };
  const withKick = () => {
    const base = like.kick || !like.burn ? undefined : scale(wayAtTop(s, was.r, like.v0), like.burn);
    const z = kickLeg(ephem, s, f, w, at.t, to, guess, real, tol, true, like.kick ?? base, base);
    if (z && turnOf(z.v0) <= most) q = { ...z, burn: norm(z.kick) };
  };
  // On a loose orbit the burn far out keeps the leg what it was; on a small one the pass alone does.
  const loose = conicOf(s, was.r, like.v0);
  const order = like.kick ? [withKick] : loose && loose.ra > s.calm ? [withKick, byPass] : [byPass, withKick];
  const late = () => (q ? Math.abs(q.dt - guess.dt) : Infinity);
  for (const way of order) {
    const was = q;
    // (One that meets the moon a revolution of its own off is not the leg meant.)
    if (late() < 0.1 * to.period) break;
    const off = late();
    way();
    if (off < late()) q = was;
  }
  if (!q) return null;
  const turn = turnOf(q.v0);
  const c = conicOf(s, passFrame(ephem, s, to, at.t + q.dt).r, q.v1);
  if (!c || c.rp < s.rMin || c.ra > 1.05 * highest) return null;
  return { ...like, t0: at.t, t1: at.t + q.dt, v0: q.v0, v1: q.v1, rp: ballisticPeriapsis(w, m.mu, turn), burn: q.burn, kick: q.kick, tBurn: at.t + q.tBurn, orbit: { rp: c.rp, ra: c.ra } };
}

/** What the goal takes from an arrival at a moon, by the search's own reckoning. */
export function lastBurn(ephem: Ephemeris, s: MoonSystem, o: Pick<TourSettings, 'goal'>, at: Arrival): number {
  const { goal } = o;
  const m = s.moons[at.moon];
  const f = passFrame(ephem, s, m, at.t);
  if (goal.kind === 'moon') return insertionDv(norm(relative(at.v, f)), m.mu, goal.rp, goal.ra);
  if (goal.kind === 'capture') return 0;
  const c = conicOf(s, f.r, at.v);
  return c ? changeDv(s.mu, c, goal) : NaN;
}

/** The tour from `start` in real gravity (`by`), beginning with `plan`; null when no way on was found. */
export function realTour(ephem: Ephemeris, s: MoonSystem, o: TourSettings, start: Arrival, plan: Tour, by: Coaster, searches = 24): RealTour | null {
  let at = start;
  const legs: TourLeg[] = [];
  let todo = plan.legs.slice();
  let last = plan.last;
  let goalDv = plan.goalDv;
  let made = 0;
  let flown = 0;
  const go = (l: TourLeg) => { legs.push(l); at = { moon: l.to, t: l.t1, v: l.v1 }; };
  for (;;) {
    let off = false;
    while (todo.length) {
      const next = todo[0];
      const l = realLeg(ephem, s, at, next, by, o.highest);
      flown++;
      if ((globalThis as any).DBG) console.log('    leg', s.moons[next.from].id, s.moons[next.to].id, ((next.t1 - next.t0) / DAY).toFixed(1), next.burn.toFixed(1), l ? 'late ' + ((l.t1 - next.t1) / 3600).toFixed(2) + ' burn ' + l.burn.toFixed(1) : 'none');
      if (!l) { off = true; break; }
      todo.shift();
      go(l);
      if (Math.abs(l.t1 - next.t1) > FITS && todo.length) { off = true; break; }
    }
    if (!off) break;
    // The rest again, from where the ship really is.
    if ((globalThis as any).DBG) console.log('    again from', s.moons[at.moon].id, 'after', legs.length, 'left', todo.length, 'at', ((at.t - o.latest) / DAY).toFixed(0), conicOf(s, passFrame(ephem, s, s.moons[at.moon], at.t).r, at.v)?.ra);
    for (let on = false; !on;) {
      if (made++ >= searches) return null;
      const from = at;
      let ways: { l: TourLeg | null; rest: TourLeg[]; end: Pick<Tour, 'last' | 'goalDv'>; f: number; late: number }[] = [];
      // A wider search where a narrow one finds no way, or only one that costs far more than the orbit should.
      const c = conicOf(s, passFrame(ephem, s, s.moons[at.moon], at.t).r, at.v);
      let enough = Infinity;
      for (const beam of [1, 3, 9].map((k) => k * (o.beam ?? 15))) {
        const search = new TourSearch(ephem, s, { ...o, beam }, start.t);
        if (c) enough = 1.6 * search.value.at(c) + 300;
        ways = [];
        for (const w of search.run([{ at: from, spent: 0 }], from.t, WAYS, true)) {
          const [head, ...rest] = w.tour.legs;
          const l = head ? realLeg(ephem, s, from, head, by, o.highest) : null;
          if (head) flown++;
          if (head && !l) continue;
          ways.push({ l, rest, end: w.tour, f: w.f, late: l ? Math.abs(l.t1 - head.t1) : 0 });
          if (ways[ways.length - 1].late <= FITS) break;
        }
        if (ways.some((q) => q.f <= enough)) break;
      }
      // The best that comes out as it was searched for, or the nearest to that.
      ways = ways.sort((p, q) => (p.f > enough ? 1 : 0) - (q.f > enough ? 1 : 0) || p.late - q.late);
      const [w] = ways;
      if (!w) return null;
      if (w.l) go(w.l);
      todo = w.rest;
      ({ last, goalDv } = w.end);
      on = !w.l || !w.rest.length || w.late <= FITS;
    }
  }
  if (o.goal.kind === 'moon') goalDv = lastBurn(ephem, s, o, at);
  return { legs, goalDv, dv: legs.reduce((q, l) => q + Math.abs(l.burn), goalDv), time: at.t - start.t, last, searches: made, flown, end: at };
}
/** What a way is ordered by: burns, and time and passes at their prices, m/s. */
export const priced = (o: Pick<TourSettings, 'price' | 'each'>, q: Pick<Tour, 'dv' | 'time' | 'legs'>): number => q.dv + (o.price * q.time) / DAY + o.each * q.legs.length;
