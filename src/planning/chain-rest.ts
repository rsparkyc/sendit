/**
 * What is left of a flyby chain once some of it has been flown: the best dates (and crank angles) from there on.
 *
 * A flight never meets a planet quite when its chain does, and what a day costs can be nothing or hundreds of m/s: where a
 * flyby already passes as low as it may, the ship cannot be turned any further, and arriving late there has to be paid
 * for with a burn. So the date to arrive at the next stop is chosen together with all that follows, for the least in all.
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody } from './bodies';
import { evaluateChain, lowPenalty, nelderMead, type ChainOptions, type ChainResult, type LegSpec } from './flyby';
import { systemOf } from './system';

const DEG = Math.PI / 180;

export interface FlownChain {
  seq: readonly string[];
  /** What the chain goes around (default: the body everything goes around). */
  central?: string;
  /** Encounter dates, s TDB: as flown up to stop `at`, and as planned after it. */
  times: readonly number[];
  legs: readonly LegSpec[];
  /** Spheres of influence of the stops' bodies, m. */
  soi: readonly number[];
  /** How low the last stop is passed, from the center, m. */
  arrival: number;
  /** Index of the stop the ship has just left. */
  at: number;
  /** The date of the next stop is given too: only what follows is chosen, and `cost` is what that takes. */
  met?: boolean;
  /** No stop later than this, s TDB (a mission's time limit). */
  latest?: number;
}

export interface RestOfChain {
  times: number[];
  legs: LegSpec[];
  /** Null: it cannot be flown. */
  result: ChainResult | null;
  /** What it takes from here, m/s, with the penalty for passes that are too low. */
  cost: number;
}

const flybyCost = (f: ChainResult['flybys'][number]) => f.periapsisDv + lowPenalty(f.rpPowered, f.minRadius);

/** The parts of a chain after stop `at`: the burns at the flybys after it, and the arrival, with what too low a pass counts for. */
export function costAfter(r: ChainResult, at: number): number {
  return r.arrivalDv + r.flybys.slice(at).reduce((s, f) => s + flybyCost(f), 0);
}

/** How far dates (ticks of the system: days about the Sun) and crank angles may move. The last stop's is nobody's to keep: up to this part of its leg. */
const TICKS = 30;
const LAST = 0.35;
const CRANK = 40 * DEG;

/**
 * How much sooner than in a straight line at v-infinity a ship gets from the edge of a sphere of influence (radius soi, m) to a
 * closest approach at rp: hours at the Earth, weeks at Jupiter, whose pull has it arrive that much before a chain that
 * meets the planet's center, s.
 */
export function headStart(mu: number, vInf: number, rp: number, soi: number): number {
  const k = mu / vInf ** 3;
  const e = 1 + (rp * vInf * vInf) / mu;
  const c = (1 + (soi * vInf * vInf) / mu) / e;
  if (!(c > 1)) return 0;
  const F = Math.log(c + Math.sqrt(c * c - 1));
  return soi / vInf - k * (e * Math.sinh(F) - F);
}

/**
 * The dates after stop `at` that take the least. `leg`: what the leg being flown takes when it arrives at a date; without it,
 * what the chain has as the burn at the flyby it leaves from.
 */
export function restOfChain(ephem: Ephemeris, bodies: readonly BodyData[], c: FlownChain, opts: ChainOptions, leg?: (arrival: number) => number): RestOfChain {
  const { seq, at } = c;
  const n = seq.length;
  const least = TICKS * systemOf(bodies, c.central).tick;
  // (No later than it was, when that was late already.)
  const latest = Math.max(c.latest ?? Infinity, c.times[n - 1]);
  // After a resonant return the date follows from the leg; for the one being flown, unless `leg` knows better what a date takes.
  const free = (i: number) => (i === at + 1 ? !c.met && (!!leg || !c.legs[i - 1]?.resonance) : !c.legs[i - 1]?.resonance);
  const held = c.met || leg ? at + 1 : at;
  const dates = Array.from({ length: n - 1 - at }, (_, i) => at + 1 + i).filter(free);
  const span = (i: number) => (i === n - 1 ? Math.max(least, LAST * (c.times[i] - c.times[i - 1])) : least);
  const cranks = c.legs.map((l, i) => (i > at && l.resonance ? i : -1)).filter((i) => i >= 0);
  let early = c.times.map(() => 0);
  /** From the passes of a chain that is about right. */
  const headStarts = (r: ChainResult) => r.states.map((_, i) => {
    if (i === 0) return 0;
    const f = i < n - 1 ? r.flybys[i - 1] : null;
    const mu = ephem.gm[findBody(bodies, seq[i])];
    const s = f ? headStart(mu, (f.vInfInMag + f.vInfOutMag) / 2, Math.max(f.rpPowered, f.minRadius), c.soi[i]) : headStart(mu, r.arrivalVInf, c.arrival, c.soi[i]);
    return Number.isFinite(s) ? s : 0;
  });
  const build = (u: readonly number[], times0: readonly number[], legs0: readonly LegSpec[]): RestOfChain => {
    const times = [...times0];
    dates.forEach((i, k) => { times[i] += (2 * u[k] - 1) * span(i); });
    const legs = legs0.map((l) => ({ ...l }));
    cranks.forEach((i, k) => { legs[i].crank = (legs[i].crank ?? 0) + (2 * u[dates.length + k] - 1) * CRANK; });
    const none = { times, legs, result: null, cost: Infinity };
    for (const i of dates) if (!(times[i] > times[i - 1]) || Math.abs(times[i] - c.times[i]) > span(i) || times[i] > latest) return none;
    const result = evaluateChain(ephem, bodies, seq, times, { ...opts, central: c.central, legs, held, headStart: early });
    if (!result.ok || !(result.times[n - 1] <= latest)) return none;
    const now = c.met ? 0 : leg ? leg(result.times[at + 1]) : at > 0 ? flybyCost(result.flybys[at - 1]) : 0;
    return { times: result.times, legs, result, cost: now + costAfter(result, at) };
  };
  const half = Array<number>(dates.length + cranks.length).fill(0.5);
  let best = build(half, c.times, c.legs);
  for (let k = 0; k < 2 && best.result; k++) {
    early = headStarts(best.result);
    best = build(half, c.times, c.legs);
  }
  if (!half.length || !best.result) return best;
  // The best is often on an edge, a pass as low as it may be: the search stops short of it, and is begun again from there.
  for (const step of [0.03, 0.03, 0.01, 0.003, 0.001]) {
    const { times, legs } = best;
    const r = nelderMead((u) => build(u, times, legs).cost, half, step, 60 * half.length);
    if (r.c < best.cost) best = build(r.u, times, legs);
    if (best.result) { early = headStarts(best.result); best = build(half, best.times, best.legs); }
  }
  return best;
}
