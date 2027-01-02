/**
 * Dates for a flyby chain: which departure and flight times (and crank angles of resonant returns) make it cheapest, with
 * every flyby high enough. `optimizeChain` (flyby.ts) samples a box of dates, so the wider the box the thinner the
 * samples; here every departure date and flight time is looked at in even steps, however wide the range.
 *
 * How: a chain's cost is a sum of terms, each about one leg or about the two legs that meet at a flyby. So from the last
 * leg backward the best way on from each leg is found once, for all the ways to come to it (dynamic programming), at the
 * price of the legs and of the pairs of legs that meet, not of all combinations. The steps are far too coarse for the
 * speeds to match (they change by some 100 m/s a day), so what one step can make up for is let through (`SLACK_V`, `SLACK_R`).
 * What is let through makes many ways look equally cheap, so the best several of each stretch of departure dates are then
 * worked out exactly, with evaluateChain itself, in rounds: a little for all, more for the best, all the way for the best few.
 *
 * Going all the way takes patience. Where a burn at a flyby is nearly nothing, or a flyby is just high enough, the cost has a
 * sharp crease, and the cheapest dates lie far along it: Nelder-Mead flattens out against the crease and stops, hundreds of
 * m/s too early. So it is begun again from where it stopped, with new steps, until that no longer helps (`settle`).
 *
 * Steps and stretches are at fixed dates, whatever the range: a wider range looks at all that a narrower one does, and at
 * more, so it does not end worse (test/planning-chain-search.test.ts). Deterministic. It is still a search in steps: a chain
 * that works on a few days only can be missed. Deep-space maneuvers are not considered.
 *
 * With `aim` it looks for dates that come near some v-infinity of a leg, or near the orbits of a whole tour (explored on the Tisserand
 * graph): what they miss by counts as burns do, in the steps and in what is made exact.
 *
 * About the Sun the steps, stretches and flight times below are in days; about another center they are in its ticks (system.ts).
 *
 * Planning aid only (docs/rust-and-typescript.md): nothing here is scored. Units: SI, rad.
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody, minFlybyAltitude, parkingAltitude } from './bodies';
import { bodyReturnTime, evaluateChain, legRetrograde, progradeTransferAngle, resonantLeg, type ChainOptions, type ChainResult, type LegSpec } from './flyby';
import { captureDv, cross, departureDv, orbitThrough, pathThrough, unit, type Orbit, type ReadVec3, type Vec3 } from './kepler';
import { lambertInto, solveLambert } from './lambert';
import { pairMu, systemOf, type System } from './system';

const DAY = 86400;
const TAU = 2 * Math.PI;

/** v-infinity a leg (0-based, not a return) should leave its first planet with and reach its second with, m/s. */
export interface LegAim { leg: number; out: number; in: number }
/**
 * The orbit every leg should be on (returns too), one for each. `laps`: a leg that is no return may go around up to so many whole times (`lapsOn`) before it
 * reaches its body, whatever its `revs`: it is the same orbit, and the body can be there then when it is not at first.
 */
export interface TourAim { orbits: readonly Orbit[]; laps: readonly number[] }

export interface DateSearch {
  /** Departure dates, s TDB. */
  from: number;
  to: number;
  /** Shortest and longest flight time of each leg, s (not used for a resonant return, which has its own). */
  tof: readonly (readonly [number, number])[];
  /** Dates there are planet positions for. */
  range: { from: number; to: number };
  /** Latest arrival at the last stop (a mission's time limit). */
  until?: number;
  /** Come as close as possible to these speeds, or orbits, before being cheap. */
  aim?: LegAim | TourAim | null;
  /** A chain to begin from as well (its dates and legs): the answer is never worse. Not used when it ends after `until` or `range`. */
  seed?: { times: readonly number[]; legs: readonly LegSpec[] };
  /** Try other crank angles of resonant returns than those set. */
  cranks?: boolean;
}

export interface DateSearchResult {
  times: number[];
  /** The legs as searched: only crank angles can differ from those given (-pi to pi, as they are set). */
  legs: LegSpec[];
  result: ChainResult;
  /** Every leg has a solution and every flyby is high enough. */
  flyable: boolean;
  /** Every leg is near the orbit asked for (`nearOrbits`); true when no orbits were. */
  near: boolean;
  evaluations: number;
}

/** Every leg has a solution and no flyby is lower than its lowest safe altitude. */
export const flyable = (r: ChainResult): boolean => r.ok && !r.flybys.some((f) => f.poweredBelowMin);

/** What a miss of 1 m/s of v-infinity counts, m/s: to come that much nearer a burn may be up to twice as large, not more. */
const AIM_WEIGHT = 2;
/** How far a leg's speeds are from those asked for, m/s, both ends together. */
export const aimMiss = (r: ChainResult, a: LegAim): number => {
  const out = a.leg === 0 ? Math.sqrt(r.c3) : r.flybys[a.leg - 1].vInfOutMag;
  const into = a.leg === r.legs.length - 1 ? r.arrivalVInf : r.flybys[a.leg].vInfInMag;
  return Math.abs(out - a.out) + Math.abs(into - a.in);
};

/**
 * How far an orbit is from the one asked for, as part of the speed at the closest distance of that one: the two are compared as
 * the Tisserand graph's axes have them, by the speeds of circles at their closest and farthest distances (sqrt(mu/r)), added. So it
 * is the distance seen on the map; the same in every system; and a farthest distance counts for less the farther out it is, as it takes
 * less to change. From 0.25 x 0.74 to 0.30 x 0.74 it is 0.09, to 0.46 x 0.94 it is 0.33. (An orbit that escapes: as far as goes.)
 */
export const orbitMiss = (o: Orbit | null, asked: Orbit): number =>
  (o ? Math.abs(Math.sqrt(asked.rp / o.rp) - 1) + Math.abs(Math.sqrt(asked.rp / o.ra) - Math.sqrt(asked.rp / asked.ra)) : Infinity);
/**
 * An orbit is near the one asked for up to this miss. Asked for is an orbit between circles in one plane, and real planets are not on
 * those: one with an eccentricity of 0.2 (Mercury) is a fifth nearer or farther, which alone is a miss of about 0.1.
 */
export const NEAR_ORBIT = 0.1;
/** With steps as long as they are, a leg this many times farther off is not gone on with. (It saves most of the work.) */
const FAR_OFF = 2;
const ofLegs = <T>(r: ChainResult, mu: number, through: (r: ReadVec3, v: ReadVec3, mu: number) => T): (T | null)[] =>
  r.legs.map((l, i) => (Number.isFinite(l.v1[0]) ? through(l.arc?.r ?? r.states[i].slice(0, 3), l.v1, mu) : null));
/** The orbits the legs are really on; null: it escapes, or the leg has no solution. */
export const legOrbits = (r: ChainResult, mu: number): (Orbit | null)[] => ofLegs(r, mu, orbitThrough);
/** The same with those that escape, whose farthest distance is Infinity; null: the leg has no solution. */
export const legPaths = (r: ChainResult, mu: number): (Orbit | null)[] => ofLegs(r, mu, pathThrough);
/** Every leg is near the orbit asked for. */
export const nearOrbits = (r: ChainResult, { orbits }: TourAim, mu: number): boolean =>
  legOrbits(r, mu).every((o, i) => orbitMiss(o, orbits[i]) <= NEAR_ORBIT);

/** No more whole revolutions than this are tried. */
const MOST_LAPS = 2;
/** How often a ship may go around on an orbit before it goes on from one body to another: for no longer than two of the slower one's years (`slower`, s), as in explore.ts. */
export const lapsOn = (o: Orbit, slower: number, mu: number): number => Math.min(MOST_LAPS, Math.floor((2 * slower) / (TAU * Math.sqrt(((o.rp + o.ra) / 2) ** 3 / mu))));

/** How many times faster than a ship that only just escapes the center one may cross from orbit to orbit. */
const FASTER = 2;

/**
 * The least time worth looking at for leg i of a chain where the ship can be fast, s; elsewhere Infinity. A pass changes a ship's
 * speed by at most the speed of a circular orbit at the lowest safe altitude. Where that is more than the body's own speed about
 * the center (Jupiter: 42 km/s of 13; the Earth: 8 of 30) a ship can leave it on a hyperbola, and it stays fast past whatever
 * it passes next. Then a Hohmann time says little: Voyager 2 took 21, 16 and 6% of it from Jupiter to Saturn, Uranus and Neptune.
 * What does is the time straight out (or in) between the two orbits at escape speed; the least is that, `FASTER` times as fast.
 */
export function flungTime({ members, center }: System, seq: readonly string[], i: number): number {
  const [from, to] = [seq[i], seq[i + 1]].map((id) => members.find((m) => m.id === id));
  const flung = seq.slice(0, i + 1).some((id) => members.some((m) => m.id === id && m.gm / m.minRadius > center.gm / m.a));
  if (!flung || !from || !to || from === to) return Infinity;
  return (Math.SQRT2 / 3) * (Math.abs(to.a ** 1.5 - from.a ** 1.5) / Math.sqrt(center.gm)) / FASTER;
}

/**
 * Flight times worth looking at for a leg, s: `reference` its Hohmann time (or period), `turn` the time of a revolution, for
 * legs of `revs` whole ones. Long ones matter: Venus to Earth the far way around, in some 700 days, can beat everything
 * near the 146 of its Hohmann transfer. `tick`: the system's (system.ts). `fastest`: `flungTime`, for a leg without revolutions.
 */
export function flightTimes(reference: number, turn: number, revs: number, tick = DAY, fastest = Infinity): [number, number] {
  const long = Math.min(reference + 1100 * tick, Math.max(2.5 * reference, reference + 730 * tick));
  const short = 0.35 * reference;
  return [revs ? short + 0.6 * revs * turn : Math.min(short, fastest), long + 1.5 * revs * turn];
}

/** Ticks between the dates looked at for a body: so many steps in its year, within these limits. */
const STEPS = 45;
const STEP_DAYS = [2.5, 16] as const;
/**
 * A farther body, all of whose flights are long, has longer steps: this part of the shortest. A day less on a flight changes its
 * speeds by about one part in its length, so these steps make up for no more than 16 days do on the shorter flights.
 */
const STEP_OF_FLIGHT = 1 / 25;
/** What dates half a step away can make up for: v-infinity, m/s per tick of step (times the system's `speed`; of the longer steps as of 16), and periapsis, as a share of it. */
const SLACK_V = 40;
const SLACK_R = 0.35;
/** As flyby.ts's penalty for a flyby that is too low, m/s for all of the lowest safe radius. */
const LOW = 40e3;
/** With v-infinity asked for that counts so many times more: no miss is made up for by going too low. */
const LOW_AIMED = 6;
/** Departures are looked at in stretches of this many ticks, and from each the best few are made exact. */
const STRETCH = 60;
const PER_STRETCH = 8;
/** Two picks of a stretch differ by so much in one variable at least (ticks, or tenths of a radian of crank). */
const PICKS_APART = 12;
/** Crank angles tried for a return, besides the one set; and for each of several returns in a row, where all pairs are tried. */
const CRANKS = 12;
const CRANKS_EACH = 6;
/**
 * The rounds in which the picks are made exact: how many go in (all; then the best, no two within `SAME` of each other), the
 * first steps, ticks, and how many evaluations each may take.
 */
const ROUNDS = [
  { best: Infinity, size: 8, evaluations: 100 },
  { best: 30, size: 6, evaluations: 300 },
  { best: 6, size: 3, evaluations: 3000 },
] as const;
const SAME = 2;

/** A Lambert leg and the returns after it: what the search takes as one step. `at`: its first leg. */
interface Segment { at: number; returns: number[] }

/** Ways to fly a segment, one row each. */
class Ways {
  n = 0;
  /** v-infinity out (x, y, z, size) and in at its end (the same), what it costs by itself, and with the best way on. */
  v = new Float64Array(8 * 4096);
  own = new Float64Array(4096);
  all = new Float64Array(4096);
  /** Date it ends at (index), the way on from there, which cranks. */
  end = new Int32Array(4096);
  next = new Int32Array(4096);
  crank = new Int32Array(4096);
  /** The Lambert solution: whole revolutions, twice, and one more for the right branch. */
  lap = new Int32Array(4096);
  add(): number {
    if (this.n === this.own.length) {
      const grow = <T extends Float64Array | Int32Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(2 * a.length);
        b.set(a);
        return b;
      };
      [this.v, this.own, this.all] = [grow(this.v), grow(this.own), grow(this.all)];
      [this.end, this.next, this.crank, this.lap] = [grow(this.end), grow(this.next), grow(this.crank), grow(this.lap)];
    }
    return this.n++;
  }
}

export function searchChainDates(ephem: Ephemeris, bodies: readonly BodyData[], seq: readonly string[], search: DateSearch, opts: ChainOptions = {}): DateSearchResult {
  const n = seq.length;
  const legs: LegSpec[] = seq.slice(1).map((_, i) => ({ ...(opts.legs?.[i] ?? { type: opts.legTypes?.[i] ?? 'auto' }) }));
  const idx = seq.map((s) => findBody(bodies, s));
  const { center, pole, tick, speed } = systemOf(bodies, opts.central);
  const cen = findBody(bodies, center.id);
  const mu = ephem.gm[cen];
  const gm = idx.map((b) => ephem.gm[b]);
  const rMin = idx.map((b) => bodies[b].referenceRadius + minFlybyAltitude(bodies[b]));
  const rPark = bodies[idx[0]].referenceRadius + (opts.parkingAltitude ?? parkingAltitude(bodies[idx[0]]));
  const aim = search.aim && 'leg' in search.aim ? search.aim : null;
  const tour = search.aim && 'orbits' in search.aim ? search.aim : null;
  const tooLow = aim || tour ? LOW_AIMED * LOW : LOW;
  const ao = opts.arrivalOrbit;
  const arrive = (w: number) => (ao && ao.kind !== 'flyby' ? captureDv(w, gm[n - 1], bodies[idx[n - 1]].referenceRadius + ao.altitude, ao.eccentricity ?? 0) : 0);

  /**
   * What leg i costs for being on another orbit than asked for, m/s, leaving from s at this speed: little while it is near, so that of
   * tours about as near the cheapest is found, and beyond that as much as a miss of v-infinity; Infinity where no dates near these can be near. `slack`: what dates within a step can make up for, m/s.
   */
  const astray = (i: number, s: ArrayLike<number>, vx: number, vy: number, vz: number, slack = 0): number => {
    const { rp, ra } = tour!.orbits[i];
    const r = Math.sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2]);
    const [hx, hy, hz] = [s[1] * vz - s[2] * vy, s[2] * vx - s[0] * vz, s[0] * vy - s[1] * vx];
    const p = (hx * hx + hy * hy + hz * hz) / mu;
    const k = 2 / r - (vx * vx + vy * vy + vz * vz) / mu;
    const e = Math.sqrt(Math.max(0, 1 - p * k));
    // (Circles' speeds at the closest and the farthest distance; on a hyperbola less than nothing, so that there is a way back from it.)
    const [near, far] = [Math.sqrt((mu * (1 + e)) / p), (Math.sign(1 - e) * Math.sqrt(mu * Math.abs(1 - e))) / Math.sqrt(p)];
    const own = Math.sqrt(mu / rp);
    const miss = Math.max(0, Math.abs(near - own) + Math.abs(far - Math.sqrt(mu / ra)) - slack);
    return slack && miss > FAR_OFF * NEAR_ORBIT * own ? Infinity : (AIM_WEIGHT * miss * miss) / (miss + NEAR_ORBIT * own);
  };

  const buf = new Float64Array(6);
  const known = new Map<number, Map<number, Float64Array>>();
  /** A body's place and speed about the center. */
  const stateNow = (b: number, t: number): Float64Array => {
    const s = new Float64Array(6);
    ephem.bodyState(b, t, s);
    ephem.bodyState(cen, t, buf);
    for (let k = 0; k < 6; k++) s[k] -= buf[k];
    return s;
  };
  /** The same, kept for the next time the date comes up. */
  const state = (b: number, t: number): Float64Array => {
    let m = known.get(b);
    if (!m) known.set(b, (m = new Map()));
    let s = m.get(t);
    if (!s) m.set(t, (s = stateNow(b, t)));
    return s;
  };
  const mid = Math.max(search.range.from, Math.min(search.range.to, (search.from + search.to) / 2));
  const period = idx.map((b) => {
    const s = state(b, mid);
    const muB = pairMu(mu, ephem.gm[b]);
    const a = 1 / (2 / Math.hypot(s[0], s[1], s[2]) - (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]) / muB);
    return TAU * Math.sqrt((a * a * a) / muB);
  });
  /** Whole ticks and halves, so that the same dates come up in every search. */
  const step = period.map((p, i) => {
    // (The shortest flight to or from it; a return is no flight that could be another length.)
    const flights = [i - 1, i].flatMap((k) => (legs[k] && !legs[k].resonance ? [search.tof[k][0]] : []));
    const most = Math.max(STEP_DAYS[1], (Math.min(...flights) / tick) * STEP_OF_FLIGHT);
    return (Math.round(2 * Math.max(STEP_DAYS[0], Math.min(flights.length ? most : STEP_DAYS[1], p / tick / STEPS))) / 2) * tick;
  });
  const slackV = step.map((s) => SLACK_V * speed * Math.min(STEP_DAYS[1], s / tick));
  const grid = (lo: number, hi: number, s: number): number[] => {
    const out: number[] = [];
    for (let k = Math.ceil(lo / s); k * s <= hi; k++) out.push(k * s);
    return out;
  };

  const segments: Segment[] = [];
  legs.forEach((l, i) => {
    if (l.resonance && segments.length) segments[segments.length - 1].returns.push(i);
    else segments.push({ at: i, returns: [] });
  });

  /** What a flyby at stop i costs, less what dates within a step can make up for: from (x, y, z, size) at a to the same at b. */
  const pass = (i: number, slack: number, slackR: number, a: Float64Array, p: number, b: Float64Array, q: number): number => {
    const u = a[p + 3], w = b[q + 3];
    const c = (a[p] * b[q] + a[p + 1] * b[q + 1] + a[p + 2] * b[q + 2]) / (u * w);
    const half = Math.sqrt(Math.max(0, (1 - c) / 2));
    const rp = half > 0 ? (gm[i] / (u * w)) * (1 / half - 1) : Infinity;
    const low = 1 - (rp * (1 + slackR)) / rMin[i];
    const more = Math.abs(w - u) - slack;
    let cost = low > 0 ? tooLow * low : 0;
    if (more > 0) {
      const k = (2 * gm[i]) / Math.max(rp, rMin[i]);
      const lo = Math.min(u, w);
      cost += Math.sqrt((lo + more) * (lo + more) + k) - Math.sqrt(lo * lo + k);
    }
    return cost;
  };

  // -- Every way to fly each segment -----------------------------------------------------------
  /** For each segment: its ways, those that leave on each date (from .. to), the dates it leaves on, and those its Lambert leg arrives on. */
  const all: { ways: Ways; from: Int32Array; dep: number[]; arr: number[]; angles: number[][] }[] = [];
  let dep = grid(search.from, search.to, step[0]);
  if (!dep.length) dep = [(search.from + search.to) / 2];
  // (The end itself is where the next chunk of planet positions begins, which there may not be.)
  const latest = Math.min(search.range.to - 1, search.until ?? Infinity);
  /** The least time from the end of leg i to the last stop: what ends too late for that is not looked at. (Of a return somewhat less than it takes.) */
  const rest = legs.map((_, i) => legs.slice(i + 1).reduce((a, l, k) => a + (l.resonance ? 0.7 * (l.resonance === 'half' ? 0.5 : l.resonance.m) * period[i + 1 + k] : search.tof[i + 1 + k][0]), 0));
  let evaluations = 0;
  segments.forEach(({ at: i, returns }, k) => {
    const spec = legs[i];
    const revs = Math.max(0, Math.floor(spec.revs ?? 0));
    const [short, long] = search.tof[i];
    const first = dep.reduce((a, b) => Math.min(a, b), Infinity);
    const last = dep.reduce((a, b) => Math.max(a, b), -Infinity);
    const arr = grid(first + short, Math.min(latest - rest[i], last + long), step[i + 1]);
    // The returns after it: when each ends, for each date the leg arrives; and the cranks to try.
    const cranks = returns.length > 1 ? CRANKS_EACH : CRANKS;
    const angles = returns.map((r) => {
      const now = legs[r].crank ?? 0;
      if (legs[r].resonance === 'half') return search.cranks ? [now, now >= 0 ? -1 : 1] : [now];
      return search.cranks ? [now, ...Array.from({ length: cranks }, (_, j) => -Math.PI + (TAU * (j + 1)) / cranks).filter((c) => Math.abs(c - now) > 1e-6)] : [now];
    });
    const ends = arr.map((t) => {
      const out = [t];
      for (const r of returns) {
        const res = legs[r].resonance!;
        const guess = out[out.length - 1] + (res === 'half' ? 0.5 : res.m) * period[r];
        // (It looks a little past it.)
        out.push(guess <= latest - 0.3 * period[r] ? bodyReturnTime(ephem, idx[r], cen, state(idx[r], out[out.length - 1]), guess, res === 'half' ? Math.PI : 0) : NaN);
        if (Number.isNaN(out[out.length - 1])) break;
      }
      return out;
    });
    const ways = new Ways();
    const from = new Int32Array(dep.length + 1);
    const used = new Uint8Array(arr.length);
    const [sV, sR] = [slackV[i + 1], SLACK_R];
    const tmp = new Float64Array(8);
    const aimed = aim && aim.leg === i ? aim : null;
    /** One Lambert solution: with every return after it. */
    const put = (a: Float64Array, b: Float64Array, j: number, v1: ArrayLike<number>, v2: ArrayLike<number>, o: number, lap = 0): void => {
      const ox = v1[0] - a[3], oy = v1[1] - a[4], oz = v1[2] - a[5];
      const ix = v2[o] - b[3], iy = v2[o + 1] - b[4], iz = v2[o + 2] - b[5];
      const [os, is] = [Math.sqrt(ox * ox + oy * oy + oz * oz), Math.sqrt(ix * ix + iy * iy + iz * iz)];
      if (!Number.isFinite(os + is)) return;
      let own = k === 0 ? departureDv(os, gm[0], rPark) : 0;
      if (aimed) own += AIM_WEIGHT * (Math.max(0, Math.abs(os - aimed.out) - sV / 2) + Math.max(0, Math.abs(is - aimed.in) - sV / 2));
      if (tour) own += astray(i, a, v1[0], v1[1], v1[2], sV);
      if (own === Infinity) return;
      const add = (x: number, y: number, z: number, s: number, cost: number, crank: number) => {
        const w = ways.add();
        ways.v.set([ox, oy, oz, os, x, y, z, s], 8 * w);
        ways.own[w] = cost;
        ways.end[w] = j;
        ways.crank[w] = crank;
        ways.lap[w] = lap;
        used[j] = 1;
      };
      const on = (m: number, x: number, y: number, z: number, s: number, cost: number, crank: number, scale: number): void => {
        if (m === returns.length) return add(x, y, z, s, cost, crank);
        const r = returns[m];
        const [t0, t1] = [ends[j][m], ends[j][m + 1]];
        if (!(t1 <= latest)) return;
        const s0 = state(idx[r], t0);
        const s1 = state(idx[r], t1);
        angles[m].forEach((angle, q) => {
          let vx: number, vy: number, vz: number, wx: number, wy: number, wz: number;
          if (legs[r].resonance === 'half') {
            const h = resonantLeg(ephem, idx[r], cen, mu, s0, t0, { v2: [x + s0[3], y + s0[4], z + s0[5]] }, true, { ...legs[r], crank: angle });
            if (!h.ok) return;
            [vx, vy, vz] = h.v1;
            [wx, wy, wz] = h.v2;
          } else {
            const f = frames[j][m];
            const c = (f.v2 - f.v * f.v - s * s) / (2 * s * f.v);
            if (!(Math.abs(c) <= 1)) return;
            const p = Math.sqrt(1 - c * c);
            const [cy, cn] = [s * p * Math.cos(angle), s * p * Math.sin(angle)];
            wx = vx = s0[3] + s * c * f.x[0] + cy * f.y[0] + cn * f.n[0];
            wy = vy = s0[4] + s * c * f.x[1] + cy * f.y[1] + cn * f.n[1];
            wz = vz = s0[5] + s * c * f.x[2] + cy * f.y[2] + cn * f.n[2];
          }
          tmp[0] = x; tmp[1] = y; tmp[2] = z; tmp[3] = s;
          tmp[4] = vx - s0[3]; tmp[5] = vy - s0[4]; tmp[6] = vz - s0[5];
          tmp[7] = Math.sqrt(tmp[4] * tmp[4] + tmp[5] * tmp[5] + tmp[6] * tmp[6]);
          const c = pass(r, sV, sR, tmp, 0, tmp, 4);
          // (Far too low: no dates near these make up for that.)
          if (c > tooLow / 2) return;
          const off = tour ? astray(r, s0, vx, vy, vz, sV) : 0;
          if (off === Infinity) return;
          const [ex, ey, ez] = [wx - s1[3], wy - s1[4], wz - s1[5]];
          on(m + 1, ex, ey, ez, Math.sqrt(ex * ex + ey * ey + ez * ez), cost + c + off, crank + q * scale, scale * angles[m].length);
        });
      };
      on(0, ix, iy, iz, is, own, 0, 1);
    };
    /** What an m:n return needs of its planet at the date it leaves. */
    const frames = arr.map((_, j) => returns.map((r, m) => {
      const s = state(idx[r], ends[j][m]);
      const res = legs[r].resonance!;
      const v: Vec3 = [s[3], s[4], s[5]];
      const x = unit(v);
      const nn = unit(cross([s[0], s[1], s[2]], v));
      const a = res === 'half' ? NaN : Math.cbrt(mu * ((ends[j][m + 1] - ends[j][m]) / res.n / TAU) ** 2);
      return { x, n: nn, y: unit(cross(x, nn)), v: Math.hypot(...v), v2: mu * (2 / Math.hypot(s[0], s[1], s[2]) - 1 / a) };
    }));
    const type = spec.type ?? 'auto';
    let j0 = 0;
    // (The dates it leaves on go up, also after returns.)
    dep.forEach((t0, d) => {
      from[d] = ways.n;
      if (!(t0 >= search.range.from && t0 <= latest)) return;
      const a = state(idx[i], t0);
      while (j0 < arr.length && arr[j0] < t0 + short) j0++;
      for (let j = j0; j < arr.length && arr[j] <= t0 + long; j++) {
        const b = state(idx[i + 1], arr[j]);
        const retro = type !== 'auto' && legRetrograde(type, progradeTransferAngle(a, b, pole));
        evaluations++;
        if (tour) {
          for (const s of solveLambert(a, b, arr[j] - t0, mu, { retrograde: retro, maxRevs: Math.max(revs, tour.laps[i]), refNormal: pole })) put(a, b, j, s.v1, s.v2, 0, 2 * s.revs + Number(s.branch === 'right'));
        } else if (revs === 0) {
          if (lambertInto(a[0], a[1], a[2], b[0], b[1], b[2], arr[j] - t0, mu, buf, retro, 0, pole)) put(a, b, j, buf, buf, 3);
        } else {
          for (const s of solveLambert(a, b, arr[j] - t0, mu, { retrograde: retro, maxRevs: revs, refNormal: pole })) {
            if (s.revs === revs && ((spec.branch ?? 'best') === 'best' || s.branch === spec.branch)) put(a, b, j, s.v1, s.v2, 0);
          }
        }
      }
    });
    from[dep.length] = ways.n;
    // The next segment leaves on the dates this one ends, the ones it can end on.
    const place = new Int32Array(arr.length).fill(-1);
    const kept = arr.map((_, j) => j).filter((j) => used[j]);
    kept.forEach((j, q) => {
      place[j] = q;
    });
    for (let w = 0; w < ways.n; w++) ways.end[w] = place[ways.end[w]];
    all.push({ ways, from, dep, arr: kept.map((j) => arr[j]), angles });
    dep = kept.map((j) => ends[j][returns.length]);
  });

  // -- The best way on, from the last segment backward -------------------------------------------
  for (let k = all.length - 1; k >= 0; k--) {
    const { ways } = all[k];
    const next = all[k + 1];
    if (!next) {
      for (let w = 0; w < ways.n; w++) {
        ways.all[w] = ways.own[w] + arrive(ways.v[8 * w + 7]);
        ways.next[w] = -1;
      }
      continue;
    }
    const stop = segments[k + 1].at;
    const [sV, sR] = [slackV[stop], SLACK_R];
    // Cheapest first: once the rest alone costs more than the best so far there is nothing left to find.
    const order = new Int32Array(next.ways.n);
    for (let w = 0; w < order.length; w++) order[w] = w;
    for (let d = 0; d + 1 < next.from.length; d++) order.subarray(next.from[d], next.from[d + 1]).sort((a, b) => next.ways.all[a] - next.ways.all[b]);
    for (let w = 0; w < ways.n; w++) {
      const d = ways.end[w];
      let best = Infinity;
      let at = -1;
      for (let q = next.from[d]; q < next.from[d + 1]; q++) {
        const o = order[q];
        const rest = next.ways.all[o];
        if (rest >= best) break;
        const c = rest + pass(stop, sV, sR, ways.v, 8 * w + 4, next.ways.v, 8 * o);
        if (c < best) {
          best = c;
          at = o;
        }
      }
      ways.all[w] = ways.own[w] + best;
      ways.next[w] = at;
    }
  }

  // -- Made exact -------------------------------------------------------------------------------
  const under = (r: ChainResult) => r.flybys.reduce((a, f, i) => a + Math.max(0, 1 - f.rpPowered / rMin[i + 1]), 0);
  const off = (r: ChainResult) => (aim ? AIM_WEIGHT * aimMiss(r, aim) : !r.ok ? 0 : r.legs.reduce((a, l, i) => a + astray(i, r.states[i], ...l.v1), 0));
  const cost = (r: ChainResult) => (aim || tour ? r.cost + (tooLow - LOW) * under(r) + off(r) : r.cost);
  /** What is free: the departure, each Lambert leg's flight time, ticks; and each m:n return's crank, in tenths of a radian. */
  const free = [-1, ...legs.flatMap((l, i) => (!l.resonance || (search.cranks && l.resonance !== 'half') ? [i] : []))];
  /** About how long the return that is leg i takes, s. */
  const back = (i: number) => (legs[i].resonance === 'half' ? 0.5 : (legs[i].resonance as { m: number }).m) * period[i];
  const build = (x: readonly number[], signs: readonly LegSpec[]): { times: number[]; legs: LegSpec[] } => {
    const out = signs.map((l) => ({ ...l }));
    const tof = new Float64Array(n - 1);
    free.forEach((i, q) => {
      if (i < 0) return;
      if (legs[i].resonance) out[i].crank = x[q] / 10;
      else tof[i] = x[q] * tick;
    });
    const times = [x[0] * tick];
    for (let i = 0; i < n - 1; i++) {
      const res = legs[i].resonance;
      const t = times[i];
      // (A return takes what it takes; the next leg's flight time counts from its end.)
      times.push(!res ? t + tof[i] : t >= search.range.from && t + 1.3 * back(i) <= latest ? bodyReturnTime(ephem, idx[i], cen, stateNow(idx[i], t), t + back(i), res === 'half' ? Math.PI : 0) : NaN);
    }
    return { times, legs: out };
  };
  const bounds = free.map((i): [number, number] => (i < 0 ? [search.from / tick, search.to / tick] : legs[i].resonance ? [-Infinity, Infinity] : [search.tof[i][0] / tick, search.tof[i][1] / tick]));
  const evaluate = (c: { times: number[]; legs: LegSpec[] }): ChainResult | null => {
    evaluations++;
    if (!(c.times[0] >= search.range.from && c.times[n - 1] <= latest)) return null;
    return evaluateChain(ephem, bodies, seq, c.times, { ...opts, legs: c.legs });
  };
  /** (Where the steps are longer, farther apart by as much: else all picks of a stretch are the same tour.) */
  const apart = free.map((i) => PICKS_APART * (i < 0 || legs[i].resonance ? 1 : Math.max(1, step[i + 1] / tick / STEP_DAYS[1])));
  /** A leg with the revolutions and branch of `Ways.lap`. */
  const around = ({ type }: LegSpec, lap: number): LegSpec => ({ type, ...(lap > 1 ? { revs: lap >> 1, branch: lap & 1 ? 'right' : 'left' } : {}) });
  /** They go around as often, the same way. (Only for a tour can they differ.) */
  const alike = (a: readonly LegSpec[], b: readonly LegSpec[]) => !tour || a.every((l, i) => l.revs === b[i].revs && l.branch === b[i].branch);
  interface Start { x: number[]; legs: LegSpec[]; c: number }
  const starts: Start[] = [];
  const stretches = new Map<number, { w: number; d: number }[]>();
  all[0].dep.forEach((t, d) => {
    const key = Math.floor(t / (STRETCH * tick));
    let list = stretches.get(key);
    if (!list) stretches.set(key, (list = []));
    for (let w = all[0].from[d]; w < all[0].from[d + 1]; w++) if (Number.isFinite(all[0].ways.all[w])) list.push({ w, d });
  });
  for (const list of stretches.values()) {
    list.sort((a, b) => all[0].ways.all[a.w] - all[0].ways.all[b.w]);
    const picked: Pick<Start, 'x' | 'legs'>[] = [];
    for (const { w, d } of list) {
      if (picked.length >= PER_STRETCH) break;
      // The whole chain, following the best way on.
      const mine = legs.map((l) => ({ ...l }));
      const tof = new Float64Array(n - 1);
      let t = all[0].dep[d];
      const x = [t / tick];
      for (let k = 0, o = w; k < all.length; k++) {
        const { ways, arr, angles } = all[k];
        const { at, returns } = segments[k];
        const e = ways.end[o];
        tof[at] = arr[e] - t;
        if (tour) mine[at] = around(mine[at], ways.lap[o]);
        let code = ways.crank[o];
        returns.forEach((r, m) => {
          mine[r].crank = angles[m][code % angles[m].length];
          code = Math.floor(code / angles[m].length);
        });
        if (all[k + 1]) t = all[k + 1].dep[e];
        o = ways.next[o];
      }
      for (const i of free) if (i >= 0) x.push(legs[i].resonance ? 10 * (mine[i].crank ?? 0) : tof[i] / tick);
      if (picked.some((p) => alike(p.legs, mine) && p.x.every((q, j) => Math.abs(q - x[j]) < apart[j]))) continue;
      picked.push({ x, legs: mine });
      starts.push({ x, legs: mine, c: Infinity });
    }
  }
  // (The chain begun with is one more place to start from, with the crank angles it has.)
  // (Not one that ends after the planet positions do: it cannot be worked out.)
  const seed = search.seed && search.seed.times[n - 1] <= latest ? { times: [...search.seed.times], legs: search.seed.legs.map((l) => ({ ...l })) } : null;
  if (seed) starts.push({ x: free.map((i) => (i < 0 ? seed.times[0] / tick : legs[i].resonance ? 10 * (seed.legs[i].crank ?? 0) : (seed.times[i + 1] - seed.times[i]) / tick)), legs: seed.legs, c: Infinity });
  const polish = (s: Start, size: number, most: number): Start => {
    const at = (x: readonly number[]) => {
      const r = evaluate(build(x, s.legs));
      const c = r ? cost(r) : Infinity;
      return Number.isNaN(c) ? Infinity : c;
    };
    return { ...settle(at, s.x, free.map((i) => (i >= 0 && legs[i].resonance ? 1.5 : size)), bounds, most), legs: s.legs };
  };
  let found = starts;
  for (const round of ROUNDS) {
    const into: Start[] = [];
    for (const s of found) {
      if (into.length >= round.best) break;
      if (round.best === Infinity || !into.some((o) => alike(o.legs, s.legs) && o.x.every((v, i) => Math.abs(v - s.x[i]) < SAME))) into.push(s);
    }
    // (Those that go no further stay in the running as they are.)
    found = [...into.map((s) => polish(s, round.size, round.evaluations)), ...found.filter((s) => !into.includes(s))].sort((a, b) => a.c - b.c);
  }
  found = found.slice(0, ROUNDS[1].best);
  /** (Crank angles go round freely while they are searched: here they come back to -180 to 180 degrees.) */
  const answer = (c: { times: number[]; legs: LegSpec[] }): DateSearchResult => {
    const mine = c.legs.map((l) => (l.crank !== undefined && Math.abs(l.crank) > Math.PI ? { ...l, crank: l.crank - TAU * Math.round(l.crank / TAU) } : l));
    const result = evaluateChain(ephem, bodies, seq, c.times, { ...opts, legs: mine });
    return { times: result.times, legs: mine, result, flyable: flyable(result), near: !tour || nearOrbits(result, tour, mu), evaluations };
  };
  const score = (a: DateSearchResult) => (a.flyable ? 0 : 1e9) + (a.near ? 0 : 1e8) + cost(a.result);
  const best = found.filter((s) => Number.isFinite(s.c)).map((s) => answer(build(s.x, s.legs)));
  if (seed) best.push(answer(seed));
  if (!best.length) {
    const middle = build(free.map((_, q) => (q === 0 ? (search.from + search.to) / 2 / tick : (bounds[q][0] + bounds[q][1]) / 2)), legs);
    // (In the middle of what was looked at, or where that is after the planet positions end, as early as can be.)
    best.push(answer(middle.times[n - 1] <= latest ? middle : build(free.map((i, q) => (i >= 0 && legs[i].resonance ? 10 * (legs[i].crank ?? 0) : bounds[q][0])), legs)));
  }
  return { ...best.reduce((a, b) => (score(b) < score(a) ? b : a)), evaluations };
}

/** Nelder-Mead gone all the way: begun again from where it stopped, with steps the other way and then smaller ones, until four in a row gain nothing or `most` evaluations are used. */
function settle(f: (x: number[]) => number, x0: readonly number[], size: readonly number[], bounds: readonly (readonly [number, number])[], most: number): { x: number[]; c: number } {
  let left = most;
  const counted = (x: number[]) => (left-- > 0 ? f(x) : Infinity);
  let best = { x: [...x0], c: Infinity };
  let scale = 1;
  for (let idle = 0; left > 0 && idle < 4; ) {
    const m = descend(counted, best.x, size.map((v) => v * scale), bounds, 400);
    if (m.c < best.c - 1) idle = 0;
    else {
      idle++;
      scale = scale > 0 ? -scale : -scale / 3;
    }
    if (m.c < best.c) best = m;
  }
  return best;
}

/** Nelder-Mead within bounds, from x0 with a first step in each direction. */
function descend(f: (x: number[]) => number, x0: readonly number[], size: readonly number[], bounds: readonly (readonly [number, number])[], rounds: number): { x: number[]; c: number } {
  const n = x0.length;
  const within = (x: number[]) => x.map((v, i) => Math.min(bounds[i][1], Math.max(bounds[i][0], v)));
  const at = (x: number[]) => ({ x, c: f(x) });
  let s = [at(within([...x0]))];
  for (let i = 0; i < n; i++) {
    const x = s[0].x.slice();
    x[i] += x[i] + size[i] <= bounds[i][1] && x[i] + size[i] >= bounds[i][0] ? size[i] : -size[i];
    s.push(at(within(x)));
  }
  for (let it = 0; it < rounds; it++) {
    s.sort((a, b) => a.c - b.c);
    const worst = s[n];
    if (Math.abs(worst.c - s[0].c) < 1e-2 && s.every((p) => p.x.every((v, i) => Math.abs(v - s[0].x[i]) < 1e-4))) break;
    const mid = x0.map((_, i) => s.slice(0, n).reduce((q, p) => q + p.x[i], 0) / n);
    const to = (k: number) => at(within(mid.map((v, i) => v + k * (worst.x[i] - v))));
    const r = to(-1);
    if (r.c < s[0].c) {
      const e = to(-2);
      s[n] = e.c < r.c ? e : r;
    } else if (r.c < s[n - 1].c) s[n] = r;
    else {
      const k = to(r.c < worst.c ? -0.5 : 0.5);
      if (k.c < Math.min(r.c, worst.c)) s[n] = k;
      else s = s.map((p, q) => (q === 0 ? p : at(p.x.map((v, i) => s[0].x[i] + 0.5 * (v - s[0].x[i])))));
    }
  }
  return s.reduce((a, b) => (b.c < a.c ? b : a));
}
