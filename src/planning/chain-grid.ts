/**
 * The Flyby chain tab's porkchop plots: one grid per leg of a chain, each cell
 * the cost of the WHOLE chain if that leg left on the cell's date and flew for
 * the cell's time, plus the rules for what else moves (the coupling).
 *
 * Coupling. A flyby date is the arrival of one leg and the departure of the next:
 *  - a leg's flight time (a plot's vertical axis): later stops move along and
 *    keep their flight times;
 *  - the first leg's departure: the launch moves, every later stop with it;
 *  - a later leg's departure: that flyby's date moves by stretching or
 *    shrinking the leg before it; the launch stays put and later legs keep
 *    their flight times;
 *  - a resonant return has a fixed flight time, so it is never stretched: it
 *    moves as a block with the flyby after it, and the nearest earlier leg that
 *    is not resonant takes up the change (there always is one: a resonant
 *    return needs an incoming leg).
 *
 * Costs are evaluateChain's (flyby.ts), including its choice between the two
 * N-revolution branches of 'best' legs, which is made the same way: the cost is
 * a sum of terms that each depend on two neighboring legs, so the cheapest way
 * to (or on from) each branch is enough. A capture at the last stop is the last of
 * these terms: it depends on how the last leg arrives.
 *
 * Planning aid only; nothing here is scored.
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody, minFlybyAltitude, parkingAltitude } from './bodies';
import { bodyReturnTime, evaluateChain, flybyBurn, legRetrograde, lowPenalty, poweredPeriapsis, progradeTransferAngle, resonantLeg, type ChainResult, type LegSpec, type Resonance } from './flyby';
import { captureDv, departureDv, type Vec3 } from './kepler';
import { lambertInto, solveLambert } from './lambert';
import type { ArrivalOrbit } from './porkchop';
import { pairMu, systemOf } from './system';

const DAY = 86400;

// -- Coupling ---------------------------------------------------------------------

/** When a resonant leg (0-based) that starts at t ends, and when one that ends at t started, s. */
export interface ReturnTimes {
  after(leg: number, t: number): number;
  before(leg: number, t: number): number;
}

/** Which legs are resonant returns (fixed flight time). */
export const resonantFlags = (legs: readonly LegSpec[]): boolean[] => legs.map((l) => !!l.resonance);

/** The leg (0-based) that gets longer or shorter when leg k's departure moves; -1 when the launch moves instead. */
export function stretchedLeg(resonant: readonly boolean[], k: number): number {
  let p = k - 1;
  while (p >= 0 && resonant[p]) p--;
  return p;
}

/**
 * The stop whose flyby the free-flyby line in leg k's (0-based) plot is about: the one the leg leaves, or for the first
 * leg, which leaves from the launch, the one it reaches. Null without one: a chain with no flyby, or a first leg
 * into a resonant return, which leaves as fast as the leg came in whatever the dates.
 */
export function lineFlyby(resonant: readonly boolean[], k: number): number | null {
  return k > 0 ? k : resonant.length > 1 && !resonant[1] ? 1 : null;
}

/** Stop times from the first one and each leg's flight time; resonant legs end when their body is back. */
function build(t0: number, tofs: readonly number[], resonant: readonly boolean[], r: ReturnTimes): number[] {
  const t = [t0];
  tofs.forEach((f, i) => t.push(resonant[i] ? r.after(i, t[i]) : t[i] + f));
  return t;
}

const tofsOf = (times: readonly number[]): number[] => times.slice(1).map((t, i) => t - times[i]);

/** The stop times with every resonant return at its exact date (later stops keep their flight times). */
export const retime = (times: readonly number[], resonant: readonly boolean[], r: ReturnTimes): number[] => build(times[0], tofsOf(times), resonant, r);

/** Vertical: leg k flies for `tof` s (at least minTof); later stops move along. A resonant leg keeps its own flight time. */
export function setFlightTime(times: readonly number[], resonant: readonly boolean[], k: number, tof: number, minTof: number, r: ReturnTimes): number[] {
  const f = tofsOf(times);
  f[k] = Math.max(minTof, tof);
  return build(times[0], f, resonant, r);
}

/** Horizontal: leg k leaves at t. Leg 0 moves the launch; a later one stretches the leg before it (see the file comment). */
export function setDeparture(times: readonly number[], resonant: readonly boolean[], k: number, t: number, minTof: number, r: ReturnTimes): number[] {
  const f = tofsOf(times);
  const p = stretchedLeg(resonant, k);
  if (p < 0) return build(times[0] + (t - times[k]), f, resonant, r);
  let end = t;
  for (let i = k - 1; i > p; i--) end = r.before(i, end);
  f[p] = Math.max(minTof, end - times[p]);
  return build(times[0], f, resonant, r);
}

/** Leg k (0-based) may be a resonant return: it needs the same body at both ends and an incoming leg. */
export const resonantAllowed = (seq: readonly string[], k: number): boolean => k >= 1 && seq[k] === seq[k + 1];

/** The legs' settings with every resonance that is no longer possible back to a plain leg. */
export const dropBadResonances = (seq: readonly string[], legs: readonly LegSpec[]): LegSpec[] =>
  legs.map((l, k) => (l.resonance && !resonantAllowed(seq, k) ? { type: 'auto' } : l));

/** A chain's stops, when it is at each (s), and its legs' settings. */
export interface Chain {
  seq: string[];
  times: number[];
  legs: LegSpec[];
}

/**
 * Move stop `from` to place `to` (0-based). The launch keeps its date. A leg that still joins the same two stops in
 * the same order keeps its flight time and settings, and so does one between other stops of the same two bodies; any
 * other leg is a new plain one that flies for `tof` of its bodies, s. The same chain object when the order of bodies
 * does not change. Resonant returns keep their old length here: `retime` puts them on their exact dates.
 */
export function moveStop(c: Chain, from: number, to: number, tof: (a: string, b: string) => number): Chain {
  const order = c.seq.map((_, i) => i);
  order.splice(to, 0, ...order.splice(from, 1));
  const seq = order.map((i) => c.seq[i]);
  if (seq.every((id, i) => id === c.seq[i])) return c;
  const old = tofsOf(c.times);
  // Each new leg's old one: the one between the same stops first, then one between the same bodies that is left.
  const source = c.legs.map((_, k) => (order[k + 1] === order[k] + 1 ? order[k] : -1));
  source.forEach((s, k) => {
    if (s < 0) source[k] = c.legs.findIndex((_, j) => !source.includes(j) && c.seq[j] === seq[k] && c.seq[j + 1] === seq[k + 1]);
  });
  const times = [c.times[0]];
  source.forEach((s, k) => times.push(times[k] + (s < 0 ? tof(seq[k], seq[k + 1]) : old[s])));
  return { seq, times, legs: dropBadResonances(seq, source.map((s) => (s < 0 ? { type: 'auto' } : c.legs[s]))) };
}

// -- Solver -----------------------------------------------------------------------

/** A solved leg: v-infinity out of its first body (0-2) and into its second (3-5), m/s, and their sizes (6, 7). */
type Sol = readonly number[];

export interface ChainSpec {
  seq: readonly string[];
  legs: readonly LegSpec[];
  /** What happens at the last stop (default: a flyby, which costs nothing). */
  arrivalOrbit?: ArrivalOrbit;
  /** Per stop, s: what its body's pull saves the ship on the way in, and out (flyby.ts ChainOptions.headStart; default: nothing). */
  headStart?: readonly number[];
}

/** One way to fly part of a chain. cost: what evaluateChain minimizes (total plus altitude penalty). */
interface Part {
  cost: number;
  total: number;
  low: boolean;
  /** For the rest of a chain: v-infinity leaving the stop it starts from, m/s. */
  out?: number;
}
interface State extends Part {
  sol: Sol;
}

const NONE: readonly Sol[] = [];
/** Remembered legs (about 200 bytes each) and body states before the memo starts over. */
const MAX_LEGS = 150_000;
const MAX_STATES = 60_000;

/**
 * Solves legs and chains from the ephemeris, remembering each leg and body
 * state: redrawing a plot after a drag reuses nearly every leg. The ephemeris
 * must cover every date asked for within `range` (it throws otherwise);
 * outside the range there is no leg.
 */
export class ChainSolver {
  private readonly cen: number;
  private readonly mu: number;
  private readonly pole: Vec3;
  /** The unit of the grids' axes, s (system.ts): a day about the Sun. */
  readonly tick: number;
  private raw = new Map<number, Map<number, Float64Array>>();
  private rel = new Map<number, Map<number, Float64Array>>();
  private nStates = 0;
  private legMemo = new Map<string, Map<number, Map<number, readonly Sol[]>>>();
  private nLegs = 0;
  private readonly buf = new Float64Array(6);
  /** `source` with body states remembered, for the resonant-return code. */
  private readonly cached: Ephemeris;
  /** Lambert legs solved so far (not from the memo). */
  solved = 0;

  constructor(private readonly source: Ephemeris, readonly bodies: readonly BodyData[], readonly range: { from: number; to: number } = { from: -Infinity, to: Infinity }, private readonly central?: string) {
    const { center, pole, tick } = systemOf(bodies, central);
    this.cen = findBody(bodies, center.id);
    this.pole = pole;
    this.tick = tick;
    this.mu = source.gm[this.cen];
    this.cached = {
      count: source.count,
      gm: source.gm,
      positions: (t, out) => source.positions(t, out),
      bodyState: (b, t, out) => out.set(this.rawState(b, t)),
    };
  }

  private rawState(b: number, t: number): Float64Array {
    let m = this.raw.get(b);
    if (!m) this.raw.set(b, (m = new Map()));
    let s = m.get(t);
    if (!s) {
      s = new Float64Array(6);
      this.source.bodyState(b, t, s);
      m.set(t, s);
      this.nStates++;
    }
    return s;
  }

  private state(b: number, t: number): Float64Array {
    let m = this.rel.get(b);
    if (!m) this.rel.set(b, (m = new Map()));
    let s = m.get(t);
    if (!s) {
      const x = this.rawState(b, t);
      const c = this.rawState(this.cen, t);
      s = x.map((v, i) => v - c[i]);
      m.set(t, s);
    }
    return s;
  }

  /** Start the memo over when it has grown too big. Call between grids, not during one. */
  trim(): void {
    if (this.nLegs > MAX_LEGS) {
      this.legMemo = new Map();
      this.nLegs = 0;
    }
    if (this.nStates > MAX_STATES) {
      this.raw = new Map();
      this.rel = new Map();
      this.nStates = 0;
    }
  }

  /** evaluateChain with the remembered body states (or without, for dates that will not be asked for again). */
  chain(c: ChainSpec, times: readonly number[], remember = true): ChainResult {
    return evaluateChain(remember ? this.cached : this.source, this.bodies, c.seq, times, { central: this.central, legs: c.legs, arrivalOrbit: c.arrivalOrbit, headStart: c.headStart });
  }

  /** Roughly when a resonant leg leaving (dir 1) or ending (-1) at t has its other end. NaN when that is out of range. */
  private guess(b: number, r: Resonance, t: number, dir: 1 | -1): number {
    if (!(t >= this.range.from && t <= this.range.to)) return NaN;
    const s = this.state(b, t);
    const v2 = s[3] * s[3] + s[4] * s[4] + s[5] * s[5];
    const muB = pairMu(this.mu, this.source.gm[b]);
    const a = 1 / (2 / Math.hypot(s[0], s[1], s[2]) - v2 / muB);
    const length = (r === 'half' ? 0.5 : r.m) * 2 * Math.PI * Math.sqrt((a * a * a) / muB);
    // The solved date can be a good part of a half period off on an elliptical orbit.
    const far = t + dir * 1.3 * length;
    return far >= this.range.from && far <= this.range.to ? t + dir * length : NaN;
  }

  /** The resonant legs' return times; NaN out of range. */
  returns(c: ChainSpec): ReturnTimes {
    const idx = c.seq.map((id) => findBody(this.bodies, id));
    const memo = new Map<string, number>();
    const solve = (leg: number, t: number, dir: 1 | -1): number => {
      const key = `${leg},${dir},${t}`;
      let out = memo.get(key);
      if (out === undefined) memo.set(key, (out = find(idx[leg], c.legs[leg].resonance as Resonance, t, dir)));
      return out;
    };
    const find = (b: number, r: Resonance, t: number, dir: 1 | -1): number => {
      const g = this.guess(b, r, t, dir);
      return Number.isNaN(g) ? NaN : bodyReturnTime(this.cached, b, this.cen, this.state(b, t), g, r === 'half' ? Math.PI : 0);
    };
    return { after: (leg, t) => solve(leg, t, 1), before: (leg, t) => solve(leg, t, -1) };
  }

  /** Solutions of a Lambert leg: one, or both branches of a 'best' N-revolution leg; none when there is no transfer. */
  lambert(from: number, to: number, spec: LegSpec, t0: number, t1: number): readonly Sol[] {
    const revs = Math.max(0, Math.floor(spec.revs ?? 0));
    const key = `${from},${to},${spec.type ?? 'auto'},${revs},${revs > 0 ? spec.branch ?? 'best' : ''}`;
    let byStart = this.legMemo.get(key);
    if (!byStart) this.legMemo.set(key, (byStart = new Map()));
    let byEnd = byStart.get(t0);
    if (!byEnd) byStart.set(t0, (byEnd = new Map()));
    let out = byEnd.get(t1);
    if (out === undefined) {
      out = this.solve(from, to, spec, revs, t0, t1);
      byEnd.set(t1, out);
      this.nLegs++;
    }
    return out;
  }

  private solve(from: number, to: number, spec: LegSpec, revs: number, t0: number, t1: number): readonly Sol[] {
    if (!(t1 > t0 && t0 >= this.range.from && t1 <= this.range.to)) return NONE;
    this.solved++;
    const a = this.state(from, t0);
    const b = this.state(to, t1);
    const type = spec.type ?? 'auto';
    const retro = type !== 'auto' && legRetrograde(type, progradeTransferAngle(a, b, this.pole));
    const sol = (v: ArrayLike<number>, w: ArrayLike<number>, o: number): Sol => {
      const ox = v[0] - a[3], oy = v[1] - a[4], oz = v[2] - a[5];
      const ix = w[o] - b[3], iy = w[o + 1] - b[4], iz = w[o + 2] - b[5];
      return [ox, oy, oz, ix, iy, iz, Math.sqrt(ox * ox + oy * oy + oz * oz), Math.sqrt(ix * ix + iy * iy + iz * iz)];
    };
    if (revs === 0) {
      const q = this.buf;
      return lambertInto(a[0], a[1], a[2], b[0], b[1], b[2], t1 - t0, this.mu, q, retro, 0, this.pole) === 0 ? NONE : [sol(q, q, 3)];
    }
    const want = spec.branch ?? 'best';
    return solveLambert(a, b, t1 - t0, this.mu, { retrograde: retro, maxRevs: revs, refNormal: this.pole })
      .filter((s) => s.revs === revs && (want === 'best' || s.branch === want))
      .map((s) => sol(s.v1, s.v2, 0));
  }

  /** The resonant return flown after arriving with `inc`, or null when that v-infinity cannot fly it. */
  resonant(b: number, spec: LegSpec, inc: Sol, t0: number): Sol | null {
    if (Number.isNaN(this.guess(b, spec.resonance as Resonance, t0, 1))) return null;
    const s = this.state(b, t0);
    const v2: Vec3 = [inc[3] + s[3], inc[4] + s[4], inc[5] + s[5]];
    const r = resonantLeg(this.cached, b, this.cen, this.mu, s, t0, { v2 }, true, spec);
    if (!r.ok) return null;
    const e = this.state(b, r.t1);
    // A whole number of spacecraft periods ends with the velocity it started with.
    const w = r.half ? r.v2 : r.v1;
    const o = [r.v1[0] - s[3], r.v1[1] - s[4], r.v1[2] - s[5]];
    const i = [w[0] - e[3], w[1] - e[4], w[2] - e[5]];
    return [...o, ...i, Math.hypot(o[0], o[1], o[2]), Math.hypot(i[0], i[1], i[2])];
  }
}

/** A chain set up for repeated evaluation: body indices, flyby limits, parking-orbit escape. */
class Setup {
  readonly n: number;
  readonly idx: number[];
  readonly resonant: boolean[];
  readonly returns: ReturnTimes;
  private readonly mu: number[];
  private readonly rMin: number[];
  private readonly rPark: number;
  /** Branches are chosen by cost including the altitude penalty; with nothing to choose it is not needed. */
  private readonly choose: boolean;

  constructor(readonly s: ChainSolver, readonly c: ChainSpec, gm: ArrayLike<number>, parking?: number) {
    this.n = c.legs.length;
    this.idx = c.seq.map((id) => findBody(s.bodies, id));
    this.resonant = resonantFlags(c.legs);
    this.returns = s.returns(c);
    this.choose = c.legs.some((l) => !l.resonance && (l.revs ?? 0) > 0 && (l.branch ?? 'best') === 'best');
    this.mu = this.idx.map((b) => gm[b]);
    this.rMin = this.idx.map((b) => s.bodies[b].referenceRadius + minFlybyAltitude(s.bodies[b]));
    this.rPark = s.bodies[this.idx[0]].referenceRadius + (parking ?? parkingAltitude(s.bodies[this.idx[0]]));
  }

  options(i: number, t0: number, t1: number): readonly Sol[] {
    const early = this.c.headStart;
    return this.s.lambert(this.idx[i], this.idx[i + 1], this.c.legs[i], t0 - (early?.[i] ?? 0), t1 + (early?.[i + 1] ?? 0));
  }

  resonantSol(i: number, inc: Sol, t0: number): Sol | null {
    return this.idx[i] === this.idx[i + 1] ? this.s.resonant(this.idx[i], this.c.legs[i], inc, t0) : null;
  }

  launch(o: Sol): number {
    return departureDv(o[6], this.mu[0], this.rPark);
  }

  /** The end of the chain, reached as `a`: the capture burn, if there is one. */
  arrive(a: Sol): Part {
    const o = this.c.arrivalOrbit;
    const v = o?.kind === 'capture' ? captureDv(a[7], this.mu[this.n], this.s.bodies[this.idx[this.n]].referenceRadius + o.altitude, o.eccentricity ?? 0) : 0;
    return { cost: v, total: v, low: false };
  }

  /** The flyby at stop i that arrives as `a` and leaves as `b`: its burn, whether it must pass too low, and the penalty. */
  flyby(i: number, a: Sol, b: Sol): Part {
    const mu = this.mu[i];
    const rm = this.rMin[i];
    const turn = Math.acos(Math.max(-1, Math.min(1, (a[3] * b[0] + a[4] * b[1] + a[5] * b[2]) / (a[7] * b[6]))));
    const most = Math.asin(1 / (1 + (rm * a[7] * a[7]) / mu)) + Math.asin(1 / (1 + (rm * b[6] * b[6]) / mu));
    const low = !(turn <= most);
    // (How far too low is only asked for the penalty.)
    const rp = low && !this.choose ? 0 : poweredPeriapsis(a[7], b[6], mu, turn);
    const total = flybyBurn(a[7], b[6], mu, rp, rm);
    return { total, low, cost: low && this.choose ? total + lowPenalty(rp, rm) : total };
  }

  /** Add leg i, flown from t0 to t1, to each way of reaching stop i (null: leg 0, from the parking orbit). */
  extend(prev: readonly State[] | null, i: number, t0: number, t1: number): State[] {
    const out: State[] = [];
    if (this.resonant[i]) {
      for (const p of prev ?? []) {
        const sol = this.resonantSol(i, p.sol, t0);
        if (!sol) continue;
        const f = this.flyby(i, p.sol, sol);
        out.push({ sol, cost: p.cost + f.cost, total: p.total + f.total, low: p.low || f.low });
      }
      return out;
    }
    for (const sol of this.options(i, t0, t1)) {
      if (!prev) {
        const v = this.launch(sol);
        out.push({ sol, cost: v, total: v, low: false });
        continue;
      }
      let best: State | null = null;
      for (const p of prev) {
        const f = this.flyby(i, p.sol, sol);
        const cost = p.cost + f.cost;
        if (!best || cost < best.cost) best = { sol, cost, total: p.total + f.total, low: p.low || f.low };
      }
      if (best) out.push(best);
    }
    return out;
  }
}

/** Grid axes, whole ticks (system.ts; days about the Sun): departures at midnight (TDB) of day x0 + i sx, flight times y0 + j sy days. */
export interface GridWindow {
  x0: number;
  y0: number;
  sx: number;
  sy: number;
  nx: number;
  ny: number;
}

/** Where in a tick J2000 (which is at noon) is, so that ticks are counted from midnight. */
const phase = (tick: number): number => ((DAY / 2) % tick) / tick;
/** Midnight TDB of a whole day number, s from J2000; or the start of a tick of another length. */
export const dayTime = (d: number, tick = DAY): number => (d + phase(tick)) * tick;
/** Day (or tick) number, with fraction, of a time. */
export const timeDay = (t: number, tick = DAY): number => t / tick - phase(tick);

/** A leg's plot. Cell (i, j) is at j nx + i: departure i, flight time j. NaN: no chain (or leg) there. */
export interface LegGrid {
  leg: number;
  win: GridWindow;
  /** Delta-v of the whole chain with the dot in this cell, m/s (evaluateChain's totalDv). */
  total: Float32Array;
  /** 1 where some flyby of that chain would pass below its lowest safe altitude. */
  low: Uint8Array;
  /** v-infinity leaving this leg's first body, m/s. */
  vOut: Float32Array;
  /** v-infinity out minus in at the plot's flyby (`lineFlyby`), m/s; zero is a free flyby if the turn fits. NaN without one. */
  match: Float32Array;
  /** `match` solved for any departure and flight time, in the axes' units, not only a cell's; NaN where there is no chain. */
  matchAt?(x: number, y: number): number;
}

/**
 * Computes one leg's grid column by column, so a page can spread it over
 * frames. `times` are the chain's stop times; the result does not depend on
 * leg k's own departure and flight time (they are what the axes sweep).
 */
export class GridJob {
  readonly grid: LegGrid;
  private i = 0;
  private readonly u: Setup;
  private readonly tofs: number[];
  private readonly p: number;
  private readonly prefix: readonly State[] | null;
  private readonly earliest: number;
  /** Rest of the chain from each option of a later leg, by leg and departure time (filled as cells ask). */
  private readonly tails: Map<number, { sol: Sol; rest: Part | null }[]>[];

  constructor(private readonly solver: ChainSolver, private readonly c: ChainSpec, readonly times: readonly number[], readonly k: number, win: GridWindow, gm: ArrayLike<number>, private readonly opts: { minTof: number; parkingAltitude?: number }) {
    const n = win.nx * win.ny;
    const nan = () => new Float32Array(n).fill(NaN);
    this.grid = { leg: k, win, total: nan(), low: new Uint8Array(n), vOut: nan(), match: nan(), matchAt: (x, y) => this.matchAt(x, y) };
    const u = (this.u = new Setup(solver, c, gm, opts.parkingAltitude));
    if (u.resonant[k]) throw new Error('a resonant leg has a fixed flight time: no grid');
    this.tofs = tofsOf(times);
    this.p = stretchedLeg(u.resonant, k);
    this.tails = c.legs.map(() => new Map());
    let prefix: readonly State[] | null = null;
    for (let i = 0; i < this.p; i++) prefix = u.extend(prefix, i, times[i], times[i + 1]);
    this.prefix = prefix;
    this.earliest = k === 0 ? -Infinity : times[this.p] + opts.minTof;
  }

  private matchAt(x: number, y: number): number {
    const { resonant, returns } = this.u;
    const { minTof } = this.opts;
    const stop = lineFlyby(resonant, this.k);
    if (stop === null) return NaN;
    const t = setFlightTime(setDeparture(this.times, resonant, this.k, dayTime(x, this.solver.tick), minTof, returns), resonant, this.k, y * this.solver.tick, minTof, returns);
    const { from, to } = this.solver.range;
    if (!(t[0] >= from && t[t.length - 1] <= to)) return NaN;
    const r = this.solver.chain(this.c, t, false);
    return r.ok ? r.flybys[stop - 1].mismatch : NaN;
  }

  /** Compute columns until done or `until()` says stop (checked after each). True when the grid is complete. */
  step(until: () => boolean = () => false): boolean {
    while (this.i < this.grid.win.nx) {
      this.column(this.i++);
      if (until()) break;
    }
    return this.i >= this.grid.win.nx;
  }

  private column(i: number): void {
    const { win, total, low, vOut, match } = this.grid;
    const u = this.u;
    const k = this.k;
    const x = dayTime(win.x0 + i * win.sx, this.solver.tick);
    const ahead = k === 0 && lineFlyby(u.resonant, 0) !== null;
    let inc: readonly State[] | null = null;
    if (k > 0) {
      // Resonant legs just before this one move with its departure; the leg before them is stretched to fit.
      const ends = [x];
      for (let q = k - 1; q > this.p; q--) ends.unshift(u.returns.before(q, ends[0]));
      inc = ends[0] >= this.earliest ? u.extend(this.prefix, this.p, this.times[this.p], ends[0]) : [];
      for (let q = this.p + 1; q < k; q++) inc = u.extend(inc, q, ends[q - this.p - 1], ends[q - this.p]);
    }
    for (let j = 0; j < win.ny; j++) {
      const c = j * win.nx + i;
      const arr = x + (win.y0 + j * win.sy) * this.solver.tick;
      let best = Infinity;
      for (const sol of u.options(k, x, arr)) {
        const rest = this.after(k, sol, arr);
        if (!inc) {
          const v = u.launch(sol);
          const cost = rest ? v + rest.cost : Infinity;
          if (Number.isNaN(vOut[c]) || cost < best) vOut[c] = sol[6];
          if (cost < best) {
            best = cost;
            total[c] = v + rest!.total;
            low[c] = rest!.low ? 1 : 0;
            if (ahead) match[c] = rest!.out! - sol[7];
          }
          continue;
        }
        if (Number.isNaN(vOut[c])) vOut[c] = sol[6];
        for (const s of inc) {
          const f = u.flyby(k, s.sol, sol);
          const cost = rest ? s.cost + f.cost + rest.cost : Infinity;
          if (Number.isNaN(match[c]) || cost < best) {
            vOut[c] = sol[6];
            match[c] = sol[6] - s.sol[7];
          }
          if (cost < best) {
            best = cost;
            total[c] = s.total + f.total + rest!.total;
            low[c] = s.low || f.low || rest!.low ? 1 : 0;
          }
        }
      }
    }
  }

  /** Cheapest way on from stop i + 1, reached at t by leg i as `sol`; null when the chain cannot go on. */
  private after(i: number, sol: Sol, t: number): Part | null {
    const n = i + 1;
    const u = this.u;
    if (n >= u.n) return u.arrive(sol);
    if (u.resonant[n]) {
      const r = u.resonantSol(n, sol, t);
      if (!r) return null;
      const rest = this.after(n, r, u.returns.after(n, t));
      if (!rest) return null;
      const f = u.flyby(n, sol, r);
      return { cost: f.cost + rest.cost, total: f.total + rest.total, low: f.low || rest.low };
    }
    let opts = this.tails[n].get(t);
    if (!opts) {
      const end = t + this.tofs[n];
      opts = u.options(n, t, end).map((o) => ({ sol: o, rest: this.after(n, o, end) }));
      this.tails[n].set(t, opts);
    }
    let best: Part | null = null;
    for (const o of opts) {
      if (!o.rest) continue;
      const f = u.flyby(n, sol, o.sol);
      const cost = f.cost + o.rest.cost;
      if (!best || cost < best.cost) best = { cost, total: f.total + o.rest.total, low: f.low || o.rest.low, out: o.sol[6] };
    }
    return best;
  }
}

/** The cheapest flyable cell (no flyby too low), or -1. */
export function cheapestCell(g: Pick<LegGrid, 'total' | 'low'>): number {
  let at = -1;
  for (let c = 0; c < g.total.length; c++) if (!g.low[c] && g.total[c] < (at < 0 ? Infinity : g.total[at])) at = c;
  return at;
}

/** Over several plots, the flyable cell within `budget` (m/s) closest to its plot's dot, in days moved on both axes together. */
export function nearestWithinBudget(grids: readonly LegGrid[], times: readonly number[], budget: number, tick = DAY): { leg: number; cell: number } | null {
  let best: { leg: number; cell: number } | null = null;
  let dist = Infinity;
  for (const g of grids) {
    const x = timeDay(times[g.leg], tick);
    const y = (times[g.leg + 1] - times[g.leg]) / tick;
    for (let c = 0; c < g.total.length; c++) {
      if (g.low[c] || !(g.total[c] <= budget)) continue;
      const i = c % g.win.nx;
      const d = Math.abs(g.win.x0 + i * g.win.sx - x) + Math.abs(g.win.y0 + ((c - i) / g.win.nx) * g.win.sy - y);
      if (d < dist) {
        dist = d;
        best = { leg: g.leg, cell: c };
      }
    }
  }
  return best;
}
