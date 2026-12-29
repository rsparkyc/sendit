/**
 * A capture with the help of moons (src/planning/moon-capture.ts) turned into burns in a plan (#310): from a flight that
 * comes to the planet, an aim far out for the plane and height of the closest approach, the capture burn, and one correction
 * on the way to each pass. Each correction is worked out on the flight as the scoring replay has it up to then, and flown
 * through the pass it aims at to the next moon, so that what a pass makes of a miss (a kilometer at one is thousands at the
 * next) is in the aim, not left to a burn after it. After each pass the rest of the tour is gone over from where the
 * ship really is, and searched for again where it no longer holds (moon-real.ts).
 *
 * Ends on the approach to the last moon, aimed at the height asked for; the planner's `capture` job does the burn there.
 * No DOM. Planning aid: only the plan it makes is flown and scored.
 */
import type { Burn, Ephemeris } from '../physics/types';
import { vehicleStages, type MissionPlan } from './mission-layer';
import { leastNorm } from './newton';
import { addNode, G0, nodeToBurn, nodesOf, stageAt, type ManeuverNode } from './nodes';
import { closeWithKick, coast, conicOf, hyperbola, impactAt, insertionDv, meanAt, patched, propagate, realCoaster, lastBurn, realLeg, relativeState, TourSearch, wear, wayAtTop, type Arrival, type Moon, type MoonCapture, type MoonSystem, type TourLeg, type TourSettings } from './planning-layer';
import { DAY } from './time';
import { BODIES } from './physics';

const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

type V3 = [number, number, number];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: ArrayLike<number>) => Math.hypot(a[0], a[1], a[2]);
const times = (a: ArrayLike<number>, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const less = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export interface MoonFlightInput {
  plan: MissionPlan;
  capture: MoonCapture;
  system: MoonSystem;
  settings: TourSettings;
  /** Past settings.latest, until when the flight may go on where there is no better way, s. */
  late: number;
  /** End with the tour's last pass. */
  only?: boolean;
  /**
   * Do not settle for a last burn much dearer than the tour had, while a cheaper way may be found. Not for a first flight: over
   * 12 flights it made two dearer, by 262 and 433 m/s, one cheaper, by 17, and the rest the same, and took longer. For one that came out dear without it.
   */
  persist?: boolean;
}

/** The state (position and velocity ICRF, mass) of a plan's flight before burn i at mission time `until`, as the replay has it. */
export type StateBefore = (plan: MissionPlan, i: number, until: number) => { y: Float64Array; t: number };

export interface MoonFlightRow {
  kind: 'aim' | 'capture' | 'correction';
  /** The pass it is for: the planet's or a moon's. */
  body: string;
  /** Closest approach there, s TDB, and its radius as aimed, m. */
  t: number;
  rp: number;
  /** Speed far out relative to it, m/s. */
  w: number;
  /** Velocity relative to it far before and far after (null: none planned), m/s. */
  before: V3 | null;
  out: V3 | null;
  /** The orbit about the planet it leads to, radii, m, as far as known. */
  after: { rp: number; ra: number } | null;
  /** Null: none needed. */
  burn: { index: number; dv: number; planned: number } | null;
}

export interface MoonFlight {
  ok: boolean;
  why: string;
  plan: MissionPlan;
  rows: MoonFlightRow[];
  /** The last pass: where the burn into orbit goes. */
  last: { body: string; t: number; rp: number; w: number; /** About a moon: the highest point of the orbit chosen, radius, m. */ ra?: number } | null;
  /** What the goal's burn there should take, m/s. */
  goalDv: number;
  /** Not at the goal: the flight up to where it had come nearest to it. `orbit`: the one it is on then, radii, m. */
  furthest: { plan: MissionPlan; rows: MoonFlightRow[]; orbit: { rp: number; ra: number } } | null;
  /** A chosen pass that could not be flown to (of capture.fixed), or -1. */
  stuck: number;
  /** How often the rest of the tour was looked for again. */
  searches: number;
}

/** A correction smaller than this is left out, m/s. */
const LEAST = 0.005;
/** Going by the moon's center would take this much more, m/s: then the tour is reckoned from the pass as it is. */
const DETOUR = 15;
/** Where nothing else goes on, a correction may be this large, with this much left for the end, m/s. */
const LAST = 300;
const RESERVE = 100;
/** What a day past the longest time counts for, on top of the price of any day, m/s. */
const LATER = 1;
/** The best way on is looked for wider, and past the longest time, when it takes this much more than the tour so far had it, m/s. */
const WORSE = 60;
/** With `persist`: a last burn this much dearer than what the tour still had to come is one to look for a cheaper way for, m/s. */
const FAIR = 150;
/** Passes stay this far over a moon's lowest safe altitude, m: the reading of one ahead is off by less. */
const OVER = 1e3;
/** How often a way that ends nowhere is gone back on. */
const BACK = 12;
/** The same with the goal reached already, for a better way to it. */
const BACK_MORE = 3;
/** A leg that takes this much more than planned is weighed against others, m/s. */
const DEAR = 4;
/** Highest points tried for the orbit about the goal's moon, as shares of the altitude asked for, and how long it has to stay up here, s. (The job then flies it on for longer.) */
const SMALLER = [1, 0.7, 0.5, 0.35, 0.25];
const STAYS = 60 * DAY;
/** A single correction larger than this is not made: another way, or one from a pass earlier, takes less, m/s. */
const DEAREST = 60;
/** A way through a pass is taken when it comes this near where the next one is aimed, m, and this near its time, in periods of that moon. */
const NEAR = 1e7;
const LATE = 0.1;
/** A leg this much off its time, s, still fits what comes after. */
const FITS = 12 * 3600;
/**
 * Tolerance the plan must be flown with, from its launch on (another one moves what is already planned), and trials are: what a
 * coarser one is off by, pass after pass makes into hours.
 */
export const RTOL = 1e-12;

/** Where a flight that passes a moon is aimed: across the way it comes in, m, from the turn wanted of it. */
function aimFor(before: V3, after: V3, mu: number): V3 {
  const w = norm(before);
  const S = times(before, 1 / w);
  const c = Math.max(-1, Math.min(1, dot(before, after) / (w * norm(after))));
  const side = less(times(after, 1 / norm(after)), times(S, c));
  // (Toward the moon is the way it is turned.)
  return times(side, (-mu / (w * w) / Math.tan(Math.acos(c) / 2)) / norm(side));
}

/** When the arrival is aimed: half way from the last burn (`free`, mission time) to the closest approach. */
export const aimTime = (epoch: number, free: number, t: number): number => epoch + free + 0.5 * (t - epoch - free);
/** Where a pass goes by, across the way in: B = S x h / w, m. */
export const goesBy = (q: { r: V3; v: V3 }, h: { before: readonly number[]; w: number }): V3 => times(cross([h.before[0], h.before[1], h.before[2]], cross(q.r, q.v)), 1 / h.w ** 2);

export async function flyMoons(ephem: Ephemeris, input: MoonFlightInput, stateBefore: StateBefore, show: (f: MoonFlight) => void = () => undefined, pause: () => Promise<void> = () => Promise.resolve()): Promise<MoonFlight> {
  const { system: s, capture: found, settings: o } = input;
  const f: MoonFlight = { ok: false, why: '', plan: { ...input.plan, duration: Math.max(input.plan.duration, input.late - input.plan.epoch) }, rows: [], last: null, goalDv: NaN, furthest: null, stuck: -1, searches: 0 };
  const fail = (why: string) => { f.why = why; return f; };
  if (input.plan.rtol > RTOL) return fail(`the plan is flown with a tolerance of ${input.plan.rtol}: moon passes need ${RTOL}, from the launch on`);
  const by = realCoaster(ephem, s);
  const epoch = f.plan.epoch;
  const free = () => { const b = f.plan.burns.at(-1); return b ? b.start + b.duration : 0; };
  const state = (tAbs: number) => stateBefore(f.plan, f.plan.burns.length, tAbs - epoch);
  const about = (y: ArrayLike<number>, body: number, t: number): { r: V3; v: V3 } => {
    const b = new Float64Array(6);
    ephem.bodyState(body, t, b);
    return { r: [y[0] - b[0], y[1] - b[1], y[2] - b[2]], v: [y[3] - b[3], y[4] - b[4], y[5] - b[5]] };
  };
  const craft = () => vehicleStages(f.plan)[stageAt(f.plan, found.t - epoch)];
  /** Absolute burn of a node, for the solver. */
  const burnOf = (node: ManeuverNode, m0: number): Burn => {
    const b = nodeToBurn(node, craft(), m0);
    const e = craft().engines[0];
    return { tStart: epoch + b.start, duration: b.duration, thrust: e.thrust, isp: e.isp, direction: b.direction, frame: node.frame.kind === 'orbital' ? { kind: 'orbital', body: s.central } : { kind: 'inertial' } } as Burn;
  };
  const push = (t: number, dv: V3): ManeuverNode => ({ t: t - epoch, dv, frame: { kind: 'inertial' }, engine: 0 });
  const fly = (y: ArrayLike<number>, t0: number, t1: number, nodes: ManeuverNode[]): Float64Array => propagate(ephem, y, t0, t1, nodes.filter((n) => norm(n.dv) > 1e-9).map((n) => burnOf(n, y[6])), { rtol: RTOL, dryMass: craft().dryMass }).y as Float64Array;
  /** The burn put in the plan. */
  const add = (node: ManeuverNode, planned: number): MoonFlightRow['burn'] => {
    const dv = norm(node.dv);
    if (dv < LEAST) return null;
    const a = addNode(f.plan, node);
    f.plan = a.plan;
    return { index: a.index, dv, planned };
  };
  const mass = () => nodesOf(f.plan).at(-1)?.m1 ?? NaN;
  /** What the stage in use has left, m/s. */
  const left = () => {
    const e = craft().engines[0];
    return e.isp * G0 * Math.log(mass() / craft().dryMass);
  };
  const spare = () => !nodesOf(f.plan).some((n) => n.short);

  /** The lowest the planet is passed from a state (clear of moons) until t1, radius, m. */
  const lowest = (y0: ArrayLike<number>, t0: number, nodes: ManeuverNode[], t1: number): number => {
    let low = Infinity;
    let [y, t] = [y0, t0];
    let left = nodes;
    const on = (to: number) => {
      y = fly(y, t, to, left.filter((n) => epoch + n.t < to));
      left = left.filter((n) => epoch + n.t >= to);
      t = to;
    };
    const next = () => { const q = about(y, s.central, t); const c = conicOf(s, q.r, q.v); return c && { c, dt: (2 * Math.PI - (((meanAt(c.e, c.nu) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))) / c.n }; };
    for (let k = 0; k < 12; k++) {
      let q = next();
      if (!q || t + 0.9 * q.dt > t1) return low;
      // (Most of the way first: burns, tides and moons change when it is.)
      on(t + 0.9 * q.dt);
      q = next();
      if (!q || t + q.dt > t1) return low;
      on(t + q.dt);
      const c = next();
      if (!c) return low;
      low = Math.min(low, c.c.rp);
      const past = t + (0.05 * 2 * Math.PI) / c.c.n;
      if (past >= t1) return low;
      on(past);
    }
    return low;
  };
  /** No pass of the planet may be lower, m from its center. */
  const floor = Math.min(s.safe, found.rp);

  /** The aim and the capture, going by the planet at `high`: the way to the first moon, and how low the planet is passed before it; or why not. */
  type First = { dv: number; kick: V3; tKick: number; at: Arrival };
  const begin = (high: number): { first: First; low: number } | string => {
    // The aim: half way there, the plane and the height the capture wants.
    const n = found.start.normal;
    const tb = aimTime(epoch, free(), found.t);
    const y0 = state(tb - 3600);
    const tCheck = found.t - 5 * DAY;
    const near = (x: readonly number[]) => {
      const y = fly(y0.y, y0.t, tCheck, [push(tb, [x[0], x[1], x[2]])]);
      const q = about(y, s.central, tCheck);
      return hyperbola(q.r, q.v, s.mu)!;
    };
    const h0 = near([0, 0, 0]);
    const S = times(h0.before, 1 / h0.w);
    const T = cross(S, Math.abs(S[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
    const e1 = times(T, 1 / norm(T));
    const e2 = cross(S, e1);
    /** Where a pass in the plane nearest to this one goes by. (The aim turns the way in too.) */
    const wantAt = (h: { before: readonly number[]; w: number }): V3 => {
      const U: V3 = [h.before[0] / h.w, h.before[1] / h.w, h.before[2] / h.w];
      const flat = less(n, times(U, dot(n, U)));
      return times(cross(U, flat), impactAt(s, h.w, high) / norm(flat));
    };
    const aimAt = (x: readonly number[]) => {
      const y = fly(y0.y, y0.t, tCheck, [push(tb, [x[0], x[1], x[2]])]);
      const q = about(y, s.central, tCheck);
      const h = hyperbola(q.r, q.v, s.mu)!;
      const off = less(goesBy(q, h), wantAt(h));
      return [dot(off, e1), dot(off, e2)];
    };
    const a = leastNorm(aimAt, [0, 0, 0], 20e3, [0.05, 0.05, 0.05], 20, 20);
    if (!a || a.miss > 200e3) return (`the flight comes in ${Math.round(norm([...aimAt([0, 0, 0]), 0]) / 1e6) * 1e3} km from where the capture wants it, too far to correct on the way: aim the arrival for a low pass of the planet first`);
    const aim = push(tb, [a.x[0], a.x[1], a.x[2]]);
    f.rows.push({ kind: 'aim', body: s.id, t: found.t, rp: high, w: h0.w, before: null, out: null, after: null, burn: add(aim, 0) });

    // The capture: how much, for the first moon to be there, with a push at the highest point for the plane.
    const y1 = state(tCheck);
    const q1 = about(y1.y, s.central, y1.t);
    let tp = y1.t + hyperbola(q1.r, q1.v, s.mu)!.dt;
    {
      // (The moons and the flattening move it by minutes.)
      const c = about(fly(y1.y, y1.t, tp, []), s.central, tp);
      const e = hyperbola(c.r, c.v, s.mu);
      if (e) tp += e.dt;
    }
    const capture = (dv: number): ManeuverNode => ({ t: tp - epoch, dv: [-dv, 0, 0], frame: { kind: 'orbital', body: s.id }, engine: 0 });
    const long = nodeToBurn(capture(found.start.dv), craft(), y1.y[6]).duration;
    const y2 = state(tp - long / 2 - 1800);
    const t1 = tp + long / 2 + 3 * 3600;
    const from = (dv: number) => {
      try { return about(fly(y2.y, y2.t, t1, [capture(dv)]), s.central, t1); } catch { return null; }
    };
    const m0 = s.moons[found.start.at.moon];
    // A long burn takes more than one at once, the more the longer it is: the one that goes as high, then a little to either side, and of those the one that needs the least.
    let dv0 = found.start.dv;
    for (let k = 0, was: [number, number] | null = null; k < 12; k++) {
      const g = from(dv0);
      const c = g && conicOf(s, g.r, g.v);
      // (By the energy, which is nearly linear in the burn: not captured yet is a high one.)
      const e = g ? dot(g.v, g.v) / 2 - s.mu / norm(g.r) + s.mu / (found.start.ra + found.rp) : NaN;
      if (!Number.isFinite(e)) break;
      const slope: number = was && Math.abs(dv0 - was[0]) > 1e-9 ? (e - was[1]) / (dv0 - was[0]) : -Math.sqrt((2 * s.mu) / high);
      const step = -e / slope;
      was = [dv0, e];
      dv0 += Math.max(-100, Math.min(100, step));
      if (c && Math.abs(step) < 0.05) break;
    }
    let first: First | null = null;
    for (const more of [-0.02, -0.01, -0.004, 0, 0.004, 0.01, 0.02]) {
      // (A step of 1e-3 m/s moves the return by less than it is found to, on a small orbit.)
      const z = closeWithKick(ephem, s, from, 2e-2, t1, m0, dv0 * (1 + more), found.start.at.t - t1, patched(ephem, s, null, m0, by), 0.02 * m0.soi + 50e3, true);
      if (z && (!first || z.free + norm(z.kick) < first.dv + norm(first.kick))) first = { dv: z.free, kick: [z.kick[0], z.kick[1], z.kick[2]], tKick: t1 + z.tBurn, at: { moon: found.start.at.moon, t: t1 + z.dt, v: z.v1 } };
    }
    if (!first) return (`no capture burn was found that brings the ship back to ${name(m0.id)}`);
    // How low the ship really comes: at the capture, as the burn begins before the closest approach and lowers it, and again on the way to the first moon.
    const { at: a1, kick: k1, tKick } = first;
    const high0 = (t: number) => norm(about(fly(y2.y, y2.t, t, [capture(first!.dv)]), s.central, t).r);
    let low = Infinity;
    for (let t = tp - long / 2 - 900; t <= tp + long / 2 + 900; t += 60) low = Math.min(low, high0(t));
    const t3 = tp + long / 2 + 3 * 3600;
    low = Math.min(low, lowest(fly(y2.y, y2.t, t3, [capture(first.dv)]), t3, [push(tKick, k1)], a1.t - (3 * m0.soi) / 5000));
    f.rows.push({ kind: 'capture', body: s.id, t: tp, rp: high, w: h0.w, before: null, out: null, after: found.start.back, burn: add(capture(first.dv), found.start.dv) });
    return { first, low };
  };
  // (A little over it: what is aimed for the lowest safe height must not come out under it.)
  let high = found.rp + 50e3;
  let first: First;
  const bare = f.plan;
  for (let go = 0; ; go++) {
    const q = begin(high);
    if (typeof q === 'string') return fail(q);
    first = q.first;
    if (q.low >= floor + 5e3) break;
    if (go === 5) return fail(`the ship would pass ${name(s.id)} too low at the capture or on its way to ${name(s.moons[found.start.at.moon].id)}`);
    // (The tide lowers it, and the burn takes a while.)
    high += 1.1 * (floor + 50e3 - q.low);
    f.plan = bare;
    f.rows.length = 0;
  }
  if (!spare()) return fail('not enough propellant for the capture');
  show(f);

  // The tour, from there: the legs as they were searched for; each is made exact when the ship comes to it.
  const goalRp = o.goal.kind === 'moon' ? o.goal.rp : null;
  const goalMoon = o.goal.kind === 'moon' ? o.goal.moon : null;
  /** The hyperbola about a moon of a flight stopped short of it, and across the way in where it is aimed. */
  const passAt = (y: ArrayLike<number>, m: Moon, t: number) => {
    const read = (z: ArrayLike<number>, tz: number) => {
      const q = about(z, m.index, tz);
      const h = hyperbola(q.r, q.v, m.mu);
      return h && { ...h, B: times(cross(h.before, cross(q.r, q.v)), 1 / h.w ** 2), t: tz + h.dt };
    };
    // From far off a slow approach is bent much more than its hyperbola has it, so each reading only says where the next is.
    let h = read(y, t);
    let [z, tz] = [y, t];
    for (let k = 0; h && k < 12; k++) {
      const on = h.t - (READ * m.soi) / h.w;
      if (!(on > tz + 1)) return h;
      const far = norm(about(z, m.index, tz).r);
      if (!(on < t + (12 * m.soi) / h.w)) return h;
      // (Most of the way: it can be nearer by then than the reading has it.)
      const next = on - tz > 60 && far > 1.2 * READ * m.soi ? tz + 0.8 * (on - tz) : on;
      z = fly(z, tz, next, []);
      tz = next;
      h = read(z, tz);
      if (next === on && norm(about(z, m.index, tz).r) < 1.2 * READ * m.soi) return h;
    }
    return h;
  };
  /** The burn at a leg's highest point, as a vector. */
  const kickOf = (l: TourLeg): V3 => (l.kick ? times(l.kick, 1) : l.burn ? times(wayAtTop(s, relativeState(ephem, s.central, s.moons[l.from].index, l.t0).r, l.v0), l.burn) : [0, 0, 0]);
  /**
   * Where a flight stops first on its way past a moon, and where it is read off, in spheres of influence. Near, as the planet's
   * pull, which differs from place to place, bends the way; but by the time the flight itself has: one aimed at the center that
   * comes early must not go through it.
   */
  const [STOP, READ] = [1.5, 0.4];
  const shortOf = (m: Moon, w: number, from: number, t: number) => t - Math.min((STOP * m.soi) / Math.max(300, w), 0.3 * (t - from));
  /**
   * How far a flight is from meeting a moon at all, m: where it comes by the moon's distance, ahead of the moon and over its
   * orbit. For a miss of hours, when a flight stopped at the planned time is anywhere. `way`: outward (1) or inward there.
   */
  const farOff = (y: ArrayLike<number>, m: Moon, t: number, way: number): [number, number] => {
    const q = about(y, s.central, t);
    const c = conicOf(s, q.r, q.v);
    const d = norm(relativeState(ephem, s.central, m.index, t).r);
    if (!c || !(c.rp < d && c.ra > d)) return [NaN, NaN];
    const nu = way * Math.acos(Math.max(-1, Math.min(1, ((c.a * (1 - c.e * c.e)) / d - 1) / c.e)));
    let M = meanAt(c.e, nu) - meanAt(c.e, c.nu);
    M -= 2 * Math.PI * Math.round(M / (2 * Math.PI));
    const g = coast(s, q.r, q.v, t, M / c.n);
    if (!g) return [NaN, NaN];
    const b = relativeState(ephem, s.central, m.index, t + M / c.n);
    const n = cross(b.r, b.v);
    return [d * Math.atan2(dot(cross(b.r, g.r), n) / norm(n), dot(b.r, g.r)), dot(g.r, n) / norm(n)];
  };
  /** What the legs from a pass on, and the goal after them, take as they were searched for: burns, and time and passes at their prices. */
  const after = (l: readonly TourLeg[], at: Arrival): number => {
    const e = l.at(-1);
    return e ? l.reduce((q, z) => q + Math.abs(z.burn) + wear(o.each, z.t1 - z.t0), 0) + (o.price * (e.t1 - at.t)) / DAY + lastBurn(ephem, s, o, { moon: e.to, t: e.t1, v: e.v1 }) : 0;
  };
  /** A miss larger than this is brought in by farOff first, m. */
  const FAR = 5e7;
  /** The ship on its way to a moon: when it gets there and how, when its burn is and what is expected of it, and the legs after. */
  interface Way { to: number; t: number; v: Arrival['v']; tb: number; kick: V3; legs: readonly TourLeg[]; /** What the rest should take from there, m/s. */ owed: number }
  type Pass = NonNullable<ReturnType<typeof passAt>>;
  /** A way on from a pass, and what it and the rest should take, time and passes at their prices, m/s. */
  interface Option { key: string; x: V3; p: Pass; leg: TourLeg; legs: readonly TourLeg[]; f: number }
  /** The goal straight from a pass: what it takes after the push, m/s. */
  interface End { x: V3; p: Pass; goalDv: number; last: MoonFlight['last'] }
  const ender = new TourSearch(ephem, s, { ...o, latest: input.late, beam: 1 }, found.start.at.t);
  const search = (at: Arrival, wider: number, latest: number) => {
    f.searches++;
    return new TourSearch(ephem, s, { ...o, latest, beam: wider * (o.beam ?? 15) }, at.t).run([{ at, spent: 0 }], at.t, 8, true);
  };

  /** Is there propellant for it? Where not, more passes may make the last burn smaller. */
  const enough = (e: End) => left() > norm(e.x) + e.goalDv;

  /** Does an orbit up to ra, from a burn at the closest approach, stay up for a while? */
  const stays = (st: { y: Float64Array; t: number }, tb: number, got: { x: V3; p: Pass }, m: Moon, ra: number): boolean => {
    try {
      const y = Float64Array.from(fly(st.y, st.t, got.p.t, [push(tb, got.x)]));
      const q = about(y, m.index, got.p.t);
      const [r, v] = [norm(q.r), norm(q.v)];
      const slow = Math.sqrt((2 * m.mu * ra) / (r * (r + ra))) / v - 1;
      for (let k = 0; k < 3; k++) y[3 + k] += slow * q.v[k];
      const z = propagate(ephem, y, got.p.t, got.p.t + STAYS, [], { rtol: 1e-9 }).y;
      const e = about(z, m.index, got.p.t + STAYS);
      return dot(e.v, e.v) / 2 < m.mu / norm(e.r) && norm(e.r) < m.soi;
    } catch {
      // It ends in the moon.
      return false;
    }
  };

  /** What can be done at the next pass: the ways on, the best first, without what was `tried`, that take less than `most`; and the goal from there. */
  const options = (way: Way, tried: ReadonlySet<string>, most: number, stop: number): { ways: Option[]; end: End | null; why: string } => {
    const m: Moon = s.moons[way.to];
    const next = way.legs[0] ?? null;
    const nothing = `no way on was found from ${name(m.id)}`;
    let st: { y: Float64Array; t: number };
    try { st = state(way.tb - 120); } catch (e) { return { ways: [], end: null, why: `before ${name(m.id)}: ${(e as Error).message}` }; }
    const w0 = next ? norm(less(next.v0, relativeState(ephem, s.central, m.index, next.t0).v)) : 5000;
    const tm = shortOf(m, w0, way.tb, way.t);
    const pass = (x: readonly number[]) => {
      try { return passAt(fly(st.y, st.t, tm, [push(way.tb, [x[0], x[1], x[2]])]), m, tm); } catch { return null; }
    };
    let sent = { x: way.kick, p: pass(way.kick) };
    if (!sent.p || norm(sent.p.B) > FAR) {
      const side = dot(way.v, relativeState(ephem, s.central, m.index, way.t).r) < 0 ? -1 : 1;
      const z = leastNorm((d) => farOff(fly(st.y, st.t, tm, [push(way.tb, plus(way.kick, d))]), m, tm, side), [0, 0, 0], 1e6, [0.01, 0.01, 0.01], 20, 25);
      if (z && z.miss < FAR) sent = { x: plus(way.kick, z.x), p: pass(plus(way.kick, z.x)) };
    }
    if (!sent.p) return { ways: [], end: null, why: `the ship does not come by ${name(m.id)}` };
    const direct = { x: sent.x, p: sent.p };
    /** The smallest change of the push `from` that brings the point where the ship goes by to `to`. */
    const bring = (from: V3, to: (B: V3) => number[], tol: number): { x: V3; p: Pass } | null => {
      const z = leastNorm((d) => { const g = pass(plus(from, d)); return g ? to(g.B) : [NaN]; }, [0, 0, 0], tol, [0.01, 0.01, 0.01], 20, 25);
      const y = z && plus(from, z.x);
      const g = z && y && z.miss < 10 * tol ? pass(y) : null;
      return y && g && { x: y, p: g };
    };
    /** Is the planet passed safely on the way in, with this push? (The burn there may come before the ship goes by the planet, and lowers or raises that.) */
    const high = (q: { x: V3; p: Pass }): boolean => {
      try { return lowest(Float64Array.from(st.y), st.t, [push(way.tb, q.x)], q.p.t - (3 * m.soi) / q.p.w) >= floor + OVER; } catch { return false; }
    };
    const across = (U: V3): [V3, V3] => {
      const k = cross(U, Math.abs(U[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
      const u1 = times(k, 1 / norm(k));
      return [u1, cross(U, u1)];
    };
    const [u1, u2] = across(times(direct.p.before, 1 / direct.p.w));
    /** The push that makes the pass lead into a leg, and through it to the moon after that. */
    const into = (l: TourLeg, then: TourLeg | null, from: { x: V3; p: Pass }): { x: V3; p: Pass } | null => {
      const mv = relativeState(ephem, s.central, m.index, from.p.t).v;
      const A = aimFor(from.p.before, less(l.v0, mv), m.mu);
      const to = (B: V3) => [dot(less(B, A), u1), dot(less(B, A), u2)];
      const got = bring(direct.x, to, 2e3) ?? bring(from.x, to, 2e3);
      if (!got) return null;
      const m2 = s.moons[l.to];
      const b2 = relativeState(ephem, s.central, m2.index, l.t1);
      const in2 = less(l.v1, b2.v);
      const out2 = then ? less(then.v0, relativeState(ephem, s.central, m2.index, then.t0).v) : null;
      const t2 = shortOf(m2, norm(in2), l.burn ? l.tBurn : l.t0, l.t1);
      const kick = l.burn ? [push(l.tBurn, kickOf(l))] : [];
      const target = out2 ? aimFor(in2, out2, m2.mu) : null;
      const [i1, i2] = across(times(in2, 1 / norm(in2)));
      const on = (d: V3) => fly(st.y, st.t, t2, [push(way.tb, d), ...kick]);
      const beyond = (d: V3): number[] => {
        let y: Float64Array;
        try { y = on(d); } catch { return [NaN, NaN]; }
        const g = passAt(y, m2, t2);
        if (!g) return [NaN, NaN];
        // (With nothing after it: a low one, but by more than it is found to over the lowest safe one.)
        const low = goalRp ?? m2.rMin + 50e3;
        const A2 = target ?? times(g.B, Math.sqrt(low ** 2 + (2 * low * m2.mu) / g.w ** 2) / norm(g.B));
        return [dot(less(g.B, A2), i1), dot(less(g.B, A2), i2)];
      };
      let base = got.x;
      const h = [2e-4, 2e-4, 2e-4];
      if (!(Math.hypot(...beyond(base)) < FAR)) {
        const side = dot(l.v1, b2.r) < 0 ? -1 : 1;
        const z = leastNorm((d) => farOff(on(plus(base, d)), m2, t2, side), [0, 0, 0], 1e6, h, 0.5, 25);
        if (z && z.miss < FAR) base = plus(base, z.x);
      }
      let z = leastNorm((d) => beyond(plus(base, d)), [0, 0, 0], 20e3, h, 0.5, 25);
      if (z && z.miss > 500e3) {
        // Back at the same place of the moon's orbit nothing here moves the ship out of the plane: along what it does move, then.
        const [j1, j2] = z.J.map((r) => norm(r) * Math.sign(r.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0)));
        const k = Math.hypot(j1, j2);
        const one = leastNorm((d) => { const e = beyond(plus(base, d)); return [(e[0] * j1 + e[1] * j2) / k]; }, [0, 0, 0], 20e3, h, 0.5, 25);
        const e = one && beyond(plus(base, one.x));
        if (one && e && Math.hypot(...e) < z.miss) z = { ...one, miss: Math.hypot(...e) };
      }
      if (!z || !(z.miss < NEAR)) return null;
      const y = plus(base, z.x);
      const there = passAt(on(y), m2, t2);
      if (!there || Math.abs(there.t - l.t1) > LATE * m2.period) return null;
      // (Nothing puts right a last pass that is too low.)
      if (input.only && !then && goalRp === null && there.rp < m2.rMin + OVER) return null;
      const g = pass(y);
      if (!g || !(g.rp >= m.rMin + OVER)) return null;
      // Past the planet on the way there: no lower than is safe, as flown.
      const clear = g.t + (3 * m.soi) / g.w;
      try {
        if (clear < l.t1 && lowest(fly(st.y, st.t, clear, [push(way.tb, y)]), clear, kick, l.t1 - (3 * m2.soi) / norm(in2)) < floor + OVER) return null;
      } catch { return null; }
      return high({ x: y, p: g }) ? { x: y, p: g } : null;
    };
    // A tour is reckoned from the moon's center: off to one side the planet's pull is another. So the way through it first,
    // unless that is far from where the last pass has already sent the ship.
    const mid = bring(direct.x, (B) => [dot(B, u1), dot(B, u2)], 20e3);
    const from = mid && (norm(less(mid.x, direct.x)) <= DETOUR || norm(direct.p.B) > 3 * m.soi) ? mid : direct;
    const at: Arrival = { moon: way.to, t: from.p.t, v: plus(relativeState(ephem, s.central, m.index, from.p.t).v, from.p.before) };
    /** The next pass is one the player chose. */
    const kept = stop + 1 < found.fixed;
    /**
     * The last pass where nothing follows it. A tour aims at the moon's center: it has to go by somewhere. As it comes, if that is high enough;
     * else low over the moon in the plane of its orbit, on the side that leaves the ship captured and the furthest from the planet.
     */
    const over = (): End | null => {
      const low = m.rMin + 50e3;
      if (direct.p.rp >= m.rMin + OVER) return { ...direct, goalDv: 0, last: null };
      const S = times(direct.p.before, 1 / direct.p.w);
      const flat = cross(s.z, S);
      let pick: { x: V3; p: Pass; rp: number } | null = null;
      // (Higher, or over and under it, where low in the plane turns the ship into the planet.)
      for (const rp of [low, 2 * low, 5 * low]) {
        for (const side of rp === low ? [flat, times(flat, -1)] : [flat, times(flat, -1), s.z as unknown as V3, times(s.z as unknown as V3, -1)]) {
          const U = times(less(side, times(S, dot(side, S))), 1);
          let got: { x: V3; p: Pass } | null = direct;
          for (let k = 0; got && k < 4 && (k === 0 || got.p.rp < m.rMin + OVER); k++) {
            const A = times(U, Math.sqrt(rp * rp + (2 * rp * m.mu) / got.p.w ** 2) / norm(U));
            got = bring(got.x, (B) => [dot(less(B, A), u1), dot(less(B, A), u2)], 2e3);
          }
          if (!got || got.p.rp < m.rMin + OVER || norm(got.x) > DEAREST) continue;
          const t = got.p.t + (3 * m.soi) / got.p.w;
          let y: Float64Array;
          try { y = fly(st.y, st.t, t, [push(way.tb, got.x)]); } catch { continue; }
          const q = about(y, s.central, t);
          const c = conicOf(s, q.r, q.v);
          // On the way in, the planet comes next.
          if (!c || c.ra > o.highest || (dot(q.r, q.v) < 0 && c.rp < floor + OVER)) continue;
          if (!pick || c.rp > pick.rp) pick = { ...got, rp: c.rp };
        }
        if (pick) break;
      }
      return pick && { x: pick.x, p: pick.p, goalDv: 0, last: null };
    };
    const ending = ((): End | null => {
      if (kept || (input.only && next)) return null;
      if (input.only && m.id !== goalMoon) return over();
      const e = ender.end(at);
      if (!e) return null;
      if (goalRp !== null) {
        // (Any side does: the one it is on.)
        if (o.goal.kind !== 'moon') return null;
        const { goal } = o;
        const S = times(direct.p.before, 1 / direct.p.w);
        // The way round in the plane of the moon's orbit, either way, and as it comes: the planet's pull lowers a large orbit about the
        // moon one way round and raises it the other, so on which side the ship goes by can decide whether it stays up.
        const flat = cross(s.z, S);
        const sides: V3[] = [direct.p.B, flat, times(flat, -1)];
        let pick: End | null = null;
        for (const side of sides) {
          let got: { x: V3; p: Pass } | null = direct;
          const U = times(less(side, times(S, dot(side, S))), 1);
          // (How fast it comes in changes a little with the push.)
          for (let k = 0; got && k < 4; k++) {
            const { w } = got.p;
            const A = times(U, Math.sqrt(goalRp * goalRp + (2 * goalRp * m.mu) / w ** 2) / norm(U));
            got = bring(got.x, (B) => [dot(less(B, A), u1), dot(less(B, A), u2)], 2e3);
            if (got && Math.abs(got.p.rp - goalRp) < 5e3) break;
          }
          if (!got || norm(got.x) > DEAREST) continue;
          for (const share of SMALLER) {
            const ra = Math.max(goalRp, m.radius + share * (goal.ra - m.radius));
            const dv = insertionDv(got.p.w, m.mu, goalRp, ra);
            // The burn takes a while: with what is lost by not doing it all at the lowest point.
            const long = (dv * mass()) / craft().engines[0].thrust;
            const goalDv = dv * (1 + ((m.mu / goalRp ** 3) * long * long) / 24);
            if (pick && norm(got.x) + goalDv >= norm(pick.x) + pick.goalDv) break;
            if (!stays(st, way.tb, got, m, ra)) continue;
            pick = { ...got, goalDv, last: { body: m.id, t: got.p.t, rp: got.p.rp, w: got.p.w, ra } };
            break;
          }
        }
        return pick;
      }
      if (!e.last) return over();
      // Past the moon toward the orbit from which the goal takes the least, and on to the closest approach to the planet.
      const A = aimFor(from.p.before, less(e.last.v, relativeState(ephem, s.central, m.index, from.p.t).v), m.mu);
      const got = Number.isFinite(norm(A)) ? bring(direct.x, (B) => [dot(less(B, A), u1), dot(less(B, A), u2)], 2e3) : direct;
      if (!got || got.p.rp < m.rMin + OVER) return null;
      let y: Float64Array;
      let t = got.p.t + (3 * m.soi) / got.p.w;
      try { y = fly(st.y, st.t, t, [push(way.tb, got.x)]); } catch { return null; }
      for (let k = 0; k < 6; k++) {
        const q = about(y, s.central, t);
        const c = conicOf(s, q.r, q.v);
        if (!c || !(c.rp >= s.safe * 0.98)) return null;
        const M = meanAt(c.e, c.nu);
        const more = (k ? -(M - 2 * Math.PI * Math.round(M / (2 * Math.PI))) : 2 * Math.PI - (((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))) / c.n;
        if (k && Math.abs(more) < 30) {
          // (The replay sees what the trials do not: a moon in the way.)
          const a = addNode(f.plan, push(way.tb, got.x));
          try { stateBefore(a.plan, a.plan.burns.length, t + more - epoch); } catch { return null; }
        }
        if (k && Math.abs(more) < 30) return { ...got, goalDv: e.goalDv, last: { body: s.id, t: t + more, rp: c.rp, w: 0 } };
        const next = k ? t + more : t + 0.98 * more;
        // (Never back in time: from the pass again then.)
        try { y = next > t ? fly(y, t, next, []) : fly(st.y, st.t, next, [push(way.tb, got.x)]); } catch { return null; }
        t = next;
      }
      return null;
    })();
    const end = ending && high(ending) ? ending : null;
    /** The goal from here will do: no need to look for a way on. */
    const fair = (e: End) => enough(e) && (!input.persist || norm(e.x) + e.goalDv <= way.owed + FAIR);
    const out: Option[] = [];
    /** Those that take a large correction, for where there is nothing else. */
    const dearer: Option[] = [];
    const dear = end ? `the last burn, at ${name(end.last?.body ?? m.id)}, takes ${Math.ceil(norm(end.x) + end.goalDv)} m/s, and ${Math.floor(left())} m/s is left` : '';
    const none = end && !enough(end) ? dear : `no way on was found from ${name(m.id)}`;
    const keyOf = (l: TourLeg) => `${l.to},${Math.round(l.t1 / 7200)}`;
    const consider = (l: TourLeg, rest: readonly TourLeg[], more: number): void => {
      const key = keyOf(l);
      if (more >= most || tried.has(key) || out.some((q) => q.key === key)) return;
      const q = into(l, rest[0] ?? null, from);
      if (!q) return;
      // (Past the longest time only for something.)
      const f = norm(q.x) + more + LATER * Math.max(0, ((rest.at(-1) ?? l).t1 - o.latest) / DAY);
      if (f >= most) return;
      if (norm(q.x) < DEAREST) out.push({ key, ...q, leg: l, legs: rest, f });
      else if (norm(q.x) < Math.min(LAST, left() - RESERVE)) dearer.push({ key, ...q, leg: l, legs: rest, f });
    };
    if (next) {
      const planned = realLeg(ephem, s, at, next, by, o.highest);
      if (planned && (way.legs.length === 1 || Math.abs(planned.t1 - next.t1) < FITS)) consider(planned, way.legs.slice(1), after(way.legs, at));
      if (out.length && norm(out[0].x) - norm(way.kick) < DEAR) return { ways: out, end, why: none };
    } else if (input.only) return { ways: [], end, why: end ? dear : `the orbit about ${name(m.id)} cannot be reached from the last pass` };
    else if (end && fair(end)) return { ways: [], end, why: none };
    if (kept && next) {
      // The same moon at about the same time, another way.
      const m2 = s.moons[next.to];
      for (const l of ender.onward(at)) {
        if (l.to !== next.to || Math.abs(l.t1 - next.t1) > m2.period / 2) continue;
        const q = realLeg(ephem, s, at, l, by, o.highest) ?? l;
        consider(q, way.legs.slice(1), after(way.legs, at) + 20 * Math.abs(q.t1 - next.t1) / m2.period);
      }
      // (As it was chosen, then: the push through the pass is solved for in real gravity all the same.)
      if (!out.length) consider(next, way.legs.slice(1), after(way.legs, at));
      return { ways: out.sort((a, b) => a.f - b.f), end: null, why: `the pass of ${name(m2.id)} chosen after ${name(m.id)} cannot be flown to` };
    }
    // Dear, or gone: the ways on there are from where the ship really is, the planned one beside them.
    const until = way.t < o.latest ? [o.latest, input.late] : [input.late];
    for (const [wider, latest] of until.flatMap((t) => [[1, t], [2, t]])) {
      let good = 0;
      for (const w of search(at, wider, latest)) {
        const [head, ...tail] = w.tour.legs;
        if (!head || tried.has(keyOf(head)) || w.f >= Math.min(most, ...out.map((q) => q.f))) continue;
        const l = realLeg(ephem, s, at, head, by, o.highest);
        if (!l || (tail.length && Math.abs(l.t1 - head.t1) > FITS)) continue;
        consider(l, tail, w.f);
        if (++good >= 3) break;
      }
      // (With the goal in reach from here, or a way on as good as the one before, a wider search is not worth its time.)
      if ((end && fair(end)) || out.some((q) => q.f <= way.owed + WORSE)) break;
    }
    if (!out.length && !(end && enough(end))) out.push(...dearer);
    const late = input.late - way.t < 30 * DAY ? `the longest time is over: ${Math.round((way.t - found.t) / DAY)} days have gone at ${name(m.id)}, and the goal is not in reach` : none;
    return { ways: out.sort((a, b) => a.f - b.f), end, why: end && !enough(end) ? dear : late };
  };

  let way: Way = { to: first.at.moon, t: first.at.t, v: first.at.v, tb: first.tKick, kick: first.kick, legs: found.tour.legs, owed: Infinity };
  /** The passes behind, to go back to where the ways chosen end nowhere. */
  const trail: { way: Way; plan: MissionPlan; rows: number; tried: Set<string> }[] = [];
  let tried = new Set<string>();
  /** The best way to the goal so far. Every pass it can be reached from is one; going on is worth it only while it can still be better. */
  let best: { f: MoonFlight; worth: number } | null = null;
  const spent = () => f.rows.reduce((q, r) => q + (r.burn?.dv ?? 0), 0);
  /** Burns so far, and time and passes at their prices, at a pass at t, m/s. */
  const sofar = (t: number) => spent() + (o.price * (t - found.t)) / DAY;
  let back = 0;
  let nearest = Infinity;
  for (;;) {
    await pause();
    const { ways, end, why } = options(way, tried, best ? best.worth - sofar(way.t) : Infinity, trail.length);
    const m = s.moons[way.to];
    const here = { plan: f.plan, rows: f.rows.length };
    const put = (q: { x: V3; p: Pass }, leg: TourLeg | null) => { f.rows.push({ kind: 'correction', body: m.id, t: q.p.t, rp: q.p.rp, w: q.p.w, before: [q.p.before[0], q.p.before[1], q.p.before[2]], out: leg && less(leg.v0, relativeState(ephem, s.central, m.index, q.p.t).v), after: leg && leg.orbit, burn: add(push(way.tb, q.x), norm(way.kick)) }); };
    const undo = (to: typeof here) => { f.plan = to.plan; f.rows.length = to.rows; };
    if (end && !tried.size) {
      const worth = sofar(end.last?.t ?? way.t) + norm(end.x) + end.goalDv;
      if (!best || worth < best.worth) {
        put(end, null);
        if (left() > end.goalDv) best = { worth, f: { ...f, ok: true, why: '', stuck: -1, rows: f.rows.slice(), last: end.last, goalDv: end.goalDv } };
        undo(here);
      }
    }
    const pick = ways[0];
    if (pick) {
      trail.push({ way, ...here, tried: new Set([...tried, pick.key]) });
      put(pick, pick.leg);
      tried = new Set();
      if (spare()) {
        show(f);
        const l = pick.leg;
        const still = ender.value.at(l.orbit);
        if (still < nearest) { nearest = still; f.furthest = { plan: f.plan, rows: f.rows.slice(), orbit: l.orbit }; }
        const long = l.t1 - l.t0;
        way = { to: l.to, t: l.t1, v: l.v1, tb: l.burn ? l.tBurn : l.t0 + Math.max(0.12 * long, Math.min(0.3 * long, 0.5 * DAY)), kick: kickOf(l), legs: pick.legs, owed: pick.f - norm(pick.x) - Math.abs(l.burn) - (o.price * (l.t1 - pick.p.t)) / DAY };
        continue;
      }
    }
    if (!pick && trail.length + 1 < found.fixed) f.stuck = Math.max(f.stuck, trail.length + 1);
    f.why = pick ? `not enough propellant on the way to ${name(m.id)}` : why;
    // One pass back, for another way from there.
    const q = trail.pop();
    if (!q || back++ >= (best ? BACK_MORE : BACK)) break;
    ({ way, tried } = q);
    undo(q);
  }
  return best ? { ...best.f, searches: f.searches } : f;
}
