/**
 * A tour made up one step at a time on the Tisserand graph (tisserand.ts), with no destination and no dates: leave a body on any
 * orbit that meets it, and from each body reached go on to another or come back to the same one. Every body moves on a circle,
 * all in one plane, so a step is worked out at once, and each begins with exactly the v-infinity and direction the one before
 * ended with.
 *
 * In one plane v-infinity has a pump angle and a side: +1 leaving (or arriving) on the way out from the center, crank 0 in
 * flyby.ts, -1 on the way in, crank pi; 0 where the orbit only touches the body's circle, where it is both. A pass is taken to
 * keep its side, as the graph does (`onePass`).
 *
 * Without dates it is not known where a body is that has not been passed yet: it is taken to be wherever it is needed. One passed
 * before is known, as it moves on at its own even rate from there (routes.ts has the same). So a flight says how far that body
 * is from where the orbit comes to it (`miss`), and `goals` gives the orbits on which it is there. Energy alone would have
 * the Earth to Venus and back in 240 days, when the Earth is a quarter of its way from there: no date can fly that cheaply.
 * An orbit crosses a circle twice, so there are several ways to fly the same steps (`Way`): all of them that meet the bodies are
 * kept, as which of them is right can hang on a step still to come.
 *
 * What it leaves out: the tilt and the stretch of the orbits, so a body can be some degrees from there. The search for dates
 * (chain-search.ts), which `routeOf` is made for, has the last word.
 *
 * Planning aid only (docs/rust-and-typescript.md): nothing here is scored. Units: SI, rad.
 */
import { maxTurn } from './flyby';
import type { RouteLeg, RoutePlanet } from './routes';
import { circular, onePass, orbitAt, orbitPeriod, passesNeeded, progradePumps, pumpAt, resonancePumps, vInfAt, type Orbit, type Ratio } from './tisserand';

/** A body on its circle. */
export type Place = Pick<RoutePlanet, 'id' | 'a' | 'gm' | 'minRadius'>;
export type Side = -1 | 0 | 1;

/** One leg: from a body to the next, or with `ratio` back to the same one. How it is flown is in the `Way`s. */
export interface Step {
  from: string;
  to: string;
  orbit: Orbit;
  ratio: Ratio | null;
  /** v-infinity leaving `from` and reaching `to`, m/s, and the pump angles of the two. */
  out: number;
  into: number;
  left: number;
  pump: number;
}

export interface Tour { start: string; steps: readonly Step[] }

/** How a step is flown. */
export interface Flight {
  /** Flight time, s, with how many complete revolutions before it, and the angle around the center it goes by, rad. */
  tof: number;
  revs: number;
  sweep: number;
  /** Leaving and arriving. */
  from: Side;
  side: Side;
  /** How far the body reached is from there then, rad (ahead: positive); null: it was not passed before, so it may be there. */
  miss: number | null;
}

/** One way to fly the steps so far: when and in what direction from the center, rad, the ship is, and each body passed was last. */
export interface Way { flights: readonly Flight[]; time: number; lon: number; seen: ReadonlyMap<string, { time: number; lon: number }>; off: number }

/** The body reached last, and how it is met; `w` null: still on it, to leave at any v-infinity. `ways`: the likeliest first. */
export interface Here { place: Place; w: number | null; pump: number; ways: readonly Way[] }

/** Pump angles, rad, from the largest orbit to the smallest. */
export type Pumps = readonly [number, number];

/**
 * Another body the line comes to, at an orbit. One not passed before: where that meets it slowest, of those in reach of one pass if there
 * are any. One passed before: where it is there, as many as there are; if one pass gives none, as the others.
 */
export interface Goal { id: string; pump: number; orbit: Orbit; w: number; passes: number }

/** v-infinity (Tisserand's relation) where an orbit comes to a body; null: it does not. (One that only touches the circle may miss it by rounding.) */
function speedOn({ rp, ra }: Orbit, { a }: Place, mu: number): number | null {
  return rp <= a * (1 + 1e-9) && ra >= a * (1 - 1e-9) ? vInfAt({ rp: Math.min(rp, a), ra: Math.max(ra, a) }, a, mu) : null;
}
/** The pump angle there. */
const pumpOn = ({ rp, ra }: Orbit, { a }: Place, mu: number): number => pumpAt({ rp: Math.min(rp, a), ra: Math.max(ra, a) }, a, mu);

const placeOf = (places: readonly Place[], id: string): Place => {
  const p = places.find((q) => q.id === id);
  if (!p) throw new Error(`no body "${id}" to go to`);
  return p;
};
const speedAt = (p: Place, mu: number) => Math.sqrt(mu / p.a);
/** Slower than this part of the body's own speed is no v-infinity to go by: it is on the body's own orbit. */
const LEAST = 1e-4;
/** The same v-infinity, to rounding. */
const SAME = 1e-6;

export function hereOf(tour: Tour, places: readonly Place[], mu: number): Here {
  let ways: Way[] = [{ flights: [], time: 0, lon: 0, seen: new Map([[tour.start, { time: 0, lon: 0 }]]), off: 0 }];
  for (const s of tour.steps) ways = flown(ways, s, placeOf(places, s.from), placeOf(places, s.to), mu);
  const last = tour.steps[tour.steps.length - 1];
  return last ? { place: placeOf(places, last.to), w: last.into, pump: last.pump, ways } : { place: placeOf(places, tour.start), w: null, pump: NaN, ways };
}

/** From `yes`, where `is` holds, toward `no`, where it does not: the last place where it does. */
function edge(yes: number, no: number, is: (x: number) => boolean): number {
  for (let i = 0; i < 60; i++) {
    const m = (yes + no) / 2;
    if (m === yes || m === no) break;
    if (is(m)) yes = m;
    else no = m;
  }
  return yes;
}

/** The orbits of v-infinity w at a body that the graph has (tisserand.ts `progradePumps`); null: none. */
export function lineOf(p: Place, w: number, mu: number): Pumps | null {
  const ends = progradePumps(speedAt(p, mu), w);
  // (Just inside: at the ends are a parabola and a fall into the center.)
  return ends && [ends[0] && ends[0] + 1e-6, ends[1] < Math.PI ? ends[1] - 1e-3 : ends[1]];
}

const orbitOn = (p: Place, w: number, pump: number, mu: number): Orbit | null => orbitAt(circular(p.a, mu), w, pump, 0, mu);

/** What one pass can leave on, of that line. */
export function reachOfPass(here: Here, mu: number): Pumps | null {
  const line = here.w === null ? null : lineOf(here.place, here.w, mu);
  if (!line) return null;
  const [lo, hi] = onePass(here.w!, here.pump, here.place.gm, here.place.minRadius);
  const near: Pumps = [Math.max(lo, line[0]), Math.min(hi, line[1])];
  return near[0] <= near[1] ? near : null;
}

/** Every other body the line of the body reached comes to. */
export function goals(here: Here, places: readonly Place[], mu: number): Goal[] {
  const { place: p, w, pump } = here;
  const line = w === null ? null : lineOf(p, w, mu);
  if (w === null || !line) return [];
  const one = reachOfPass(here, mu);
  return places.flatMap((b): Goal[] => {
    if (b.id === p.id) return [];
    const speed = (x: number): number | null => {
      const o = orbitOn(p, w, x, mu);
      return o && speedOn(o, b, mu);
    };
    const meets = (x: number) => speed(x) !== null;
    // Along a line periapsis and apoapsis both only fall: what comes to a body farther out is its beginning, to one farther in its end.
    const [first, last] = b.a > p.a ? line : [line[1], line[0]];
    if (!meets(first)) return [];
    const end = meets(last) ? last : edge(first, last, meets);
    const all: Pumps = [Math.min(first, end), Math.max(first, end)];
    const pass: Pumps | null = one && Math.max(one[0], all[0]) <= Math.min(one[1], all[1]) ? [Math.max(one[0], all[0]), Math.min(one[1], all[1])] : null;
    const there = pass ? inPlace(here, b, pass, mu) : [];
    if (there.length) return there.map((g) => ({ id: b.id, passes: 1, ...g }));
    const [lo, hi] = pass ?? all;
    let best = { pump: lo, w: Infinity };
    for (let i = 0; i <= 24; i++) {
      const x = i === 24 ? hi : lo + ((hi - lo) * i) / 24;
      const v = speed(x);
      if (v !== null && v < best.w) best = { pump: x, w: v };
    }
    const orbit = orbitOn(p, w, best.pump, mu);
    if (!orbit || best.w === Infinity) return [];
    // (How far it is to any orbit that comes there, not to the slowest.)
    return [{ id: b.id, orbit, ...best, passes: pass ? 1 : passesNeeded(w, pump, pump < all[0] ? all[0] : all[1], p.gm, p.minRadius) }];
  });
}

/** Leaving a body at any v-infinity, the slowest way to each other one: the orbit that touches both circles. */
export function slowest(from: Place, places: readonly Place[], mu: number): { id: string; orbit: Orbit; w: number }[] {
  return places.flatMap((b) => {
    const orbit = { rp: Math.min(from.a, b.a), ra: Math.max(from.a, b.a) };
    const w = speedOn(orbit, from, mu);
    return b.id === from.id || w === null ? [] : [{ id: b.id, orbit, w }];
  });
}

const TAU = 2 * Math.PI;
/** An angle in -pi..pi. */
const wrap = (x: number) => x - TAU * Math.round(x / TAU);

/** From a circle of radius r1 to one of r2 on an orbit, leaving and arriving on these sides, without a complete revolution. */
function arc({ rp, ra }: Orbit, r1: number, from: 1 | -1, r2: number, to: 1 | -1, mu: number): { tof: number; sweep: number } {
  const A = (rp + ra) / 2;
  const e = (ra - rp) / (ra + rp);
  const within = (x: number) => Math.acos(Math.max(-1, Math.min(1, x)));
  const mean = (r: number) => { const E = within((1 - r / A) / e); return E - e * Math.sin(E); };
  const angle = (r: number) => within(((A * (1 - e * e)) / r - 1) / e);
  const on = (x: number) => (x > 1e-9 ? x : x + TAU);
  return { tof: on(to * mean(r2) - from * mean(r1)) * Math.sqrt((A * A * A) / mu), sweep: on(to * angle(r2) - from * angle(r1)) };
}

/** The ways an orbit goes on from the end of `way` to another body: by the two places it comes to that one's circle, and once around before. */
function flights(way: Way, o: Orbit, a: Place, to: Place, mu: number): Flight[] {
  const period = orbitPeriod(o, mu);
  const slow = Math.max(a.a, to.a);
  const most = 2 * orbitPeriod({ rp: slow, ra: slow }, mu);
  const touches = (p: Place) => Math.min(Math.abs(o.rp / p.a - 1), Math.abs(o.ra / p.a - 1)) < 1e-6;
  const was = way.seen.get(to.id);
  const rate = Math.sqrt(mu / to.a ** 3);
  // (It leaves on the side it came by; touching the circle, an orbit is on neither.)
  const side = way.flights[way.flights.length - 1]?.side;
  const out = [];
  for (const from of side ? [side] : touches(a) ? ([1] as const) : ([1, -1] as const)) for (const on of touches(to) ? ([1] as const) : ([1, -1] as const)) {
    const f = arc(o, a.a, from, to.a, on, mu);
    // (Once around only to be in time for a body passed before, and where that is no longer than two of the slower one's years.)
    for (const revs of was && f.tof + period <= most ? [0, 1] : [0]) {
      const tof = f.tof + revs * period;
      const miss = was ? wrap(was.lon + rate * (way.time + tof - was.time) - way.lon - f.sweep) : null;
      out.push({ tof, revs, sweep: f.sweep, from, side: touches(to) ? 0 as Side : on, miss });
    }
  }
  return out;
}

/** Closer than this is there, as far as circles can tell, rad. */
export const THERE = Math.PI / 36;
/** Ways to fly the steps that are kept. */
const MOST_WAYS = 24;

/** The ways with one more step: those on which the bodies are there, or else come nearest to it; the shortest first. */
function flown(ways: readonly Way[], s: Step, from: Place, to: Place, mu: number): Way[] {
  const all = ways.flatMap((way) => {
    const side = way.flights[way.flights.length - 1]?.side || 1;
    // (As long as so many of the body's years; the spacecraft arrives as it left.)
    const next: Flight[] = s.ratio ? [{ tof: s.ratio.m * orbitPeriod({ rp: to.a, ra: to.a }, mu), revs: 0, sweep: 0, from: side, side, miss: 0 }] : flights(way, s.orbit, from, to, mu);
    return next.map((f): Way => {
      const [time, lon] = [way.time + f.tof, way.lon + f.sweep];
      return { flights: [...way.flights, f], time, lon, seen: new Map(way.seen).set(s.to, { time, lon }), off: way.off + Math.max(0, Math.abs(f.miss ?? 0) - THERE) };
    });
  });
  const least = Math.min(...all.map((w) => w.off));
  return all.filter((w) => w.off <= least + 1e-9).sort((x, y) => x.time - y.time).slice(0, MOST_WAYS);
}

/** How a step from here would be flown. */
export const flightOf = (here: Here, s: Step, places: readonly Place[], mu: number): Flight => {
  const [way] = flown(here.ways, s, here.place, placeOf(places, s.to), mu);
  return way.flights[way.flights.length - 1];
};

/** The orbits between two places of the line on which a body passed before is there. */
function inPlace(here: Here, to: Place, [lo, hi]: Pumps, mu: number): { pump: number; orbit: Orbit; w: number }[] {
  if (!here.ways[0].seen.has(to.id)) return [];
  const orbit = (x: number) => orbitOn(here.place, here.w!, x, mu);
  // (Only the ways that meet every body so far: with none, it is of no use to be exact.)
  const ways = here.ways.filter((w) => w.off === 0);
  const misses = (x: number): number[] => { const o = orbit(x); return o ? ways.flatMap((way) => flights(way, o, here.place, to, mu).map((f) => f.miss!)) : []; };
  const N = 120;
  const found: number[] = [];
  let was = misses(lo);
  for (let i = 1; i <= N; i++) {
    const [x0, x1] = [lo + ((hi - lo) * (i - 1)) / N, lo + ((hi - lo) * i) / N];
    const now = misses(x1);
    // (With as many ways at both, they are the same ones; an angle past half a turn away jumps.)
    if (now.length === was.length) now.forEach((y1, k) => {
      const y0 = was[k];
      if (y0 * y1 > 0 || Math.abs(y1 - y0) > 1) return;
      found.push(edge(x0, x1, (x) => (misses(x)[k] ?? NaN) * y0 > 0));
    });
    was = now;
  }
  return found.sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 0.015).flatMap((pump) => {
    const o = orbit(pump);
    const w = o && speedOn(o, to, mu);
    return o && w ? [{ pump, orbit: o, w }] : [];
  });
}

/** Why a step cannot be taken: the orbit does not come to one of the two, or needs another v-infinity (`need`), or more than one pass. */
export type Refusal = { why: 'misses' } | { why: 'speed'; need: number } | { why: 'passes'; passes: number };

/** How the body reached stands to an orbit: its pump angle there, or why it cannot be left on it. */
export function leaveOn(here: Here, orbit: Orbit, mu: number): { w: number; pump: number } | Refusal {
  const { place: p, w } = here;
  const need = speedOn(orbit, p, mu);
  if (need === null || need < LEAST * speedAt(p, mu)) return { why: 'misses' };
  if (w !== null && Math.abs(need - w) > SAME * speedAt(p, mu)) return { why: 'speed', need };
  const pump = pumpOn(orbit, p, mu);
  if (w === null) return { w: need, pump };
  // (`pumpOn` has rounding of its own where the line begins and ends.)
  const passes = Math.abs(pump - here.pump) <= maxTurn(w, p.gm, p.minRadius) + SAME ? 1 : passesNeeded(w, here.pump, pump, p.gm, p.minRadius);
  return passes > 1 ? { why: 'passes', passes } : { w, pump };
}

/** On to another body by an orbit. */
export function goOn(here: Here, orbit: Orbit, to: Place, mu: number): Step | Refusal {
  const left = leaveOn(here, orbit, mu);
  if ('why' in left) return left;
  const into = speedOn(orbit, to, mu);
  if (to.id === here.place.id || into === null || into < LEAST * speedAt(to, mu)) return { why: 'misses' };
  return { from: here.place.id, to: to.id, orbit: { rp: orbit.rp, ra: orbit.ra }, ratio: null, out: left.w, into, left: left.pump, pump: pumpOn(orbit, to, mu) };
}

/** Back to the body reached, on a resonant return. (From the launch there is none: a return needs a pass to begin with.) */
export function comeBack(here: Here, { m, n }: Ratio, mu: number): Step | Refusal {
  const { place: p, w } = here;
  const mark = w === null ? undefined : resonancePumps(circular(p.a, mu), w, mu, [{ m, n }])[0];
  const line = mark && lineOf(p, w!, mu);
  const orbit = mark && line && mark.pump >= line[0] && mark.pump <= line[1] ? orbitOn(p, w!, mark.pump, mu) : null;
  if (!mark || !orbit) return { why: 'misses' };
  const passes = passesNeeded(w!, here.pump, mark.pump, p.gm, p.minRadius);
  if (passes > 1) return { why: 'passes', passes };
  return { from: p.id, to: p.id, orbit, ratio: { m, n }, out: w!, into: w!, left: mark.pump, pump: mark.pump };
}

/** As much of a route (routes.ts) as a chain is made from. */
export interface RoutePlan { stops: string[]; legs: Pick<RouteLeg, 'tof' | 'resonance' | 'crank' | 'revs'>[];
  /** The orbits picked for the legs, which its dates should keep near; a route of routes.ts has none. */
  orbits?: Orbit[] }

/** The steps, flown the likeliest way. */
export function routeOf({ start, steps }: Tour, { ways: [way] }: Here): RoutePlan {
  return {
    stops: [start, ...steps.map((s) => s.to)],
    legs: steps.map(({ ratio }, i) => ({ tof: way.flights[i].tof, resonance: ratio && { ...ratio }, crank: ratio && way.flights[i].side < 0 ? Math.PI : 0, revs: way.flights[i].revs })),
    orbits: steps.map(({ orbit: { rp, ra } }) => ({ rp, ra })),
  };
}
