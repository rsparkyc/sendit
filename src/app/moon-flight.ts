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
import { addNode, nodeToBurn, nodesOf, stageAt, type ManeuverNode } from './nodes';
import { closeWithKick, coast, conicOf, hyperbola, meanAt, patched, propagate, realCoaster, lastBurn, realLeg, relativeState, TourSearch, wayAtTop, type Arrival, type Moon, type MoonCapture, type MoonSystem, type TourLeg, type TourSettings } from './planning-layer';
import { DAY } from './time';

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
  /** Null: none needed. */
  burn: { index: number; dv: number; planned: number } | null;
}

export interface MoonFlight {
  ok: boolean;
  why: string;
  plan: MissionPlan;
  rows: MoonFlightRow[];
  /** The last pass: where the burn into orbit goes. */
  last: { body: string; t: number; rp: number; w: number } | null;
  /** How often the rest of the tour was looked for again. */
  searches: number;
}

/** A correction smaller than this is left out, m/s. */
const LEAST = 0.005;
/** Going by the moon's center would take this much more, m/s: then the tour is reckoned from the pass as it is. */
const DETOUR = 15;
/** How often a way that ends nowhere is gone back on. */
const BACK = 12;
/** A leg that takes this much more than planned is weighed against others, m/s. */
const DEAR = 4;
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

export async function flyMoons(ephem: Ephemeris, input: MoonFlightInput, stateBefore: StateBefore, show: (f: MoonFlight) => void = () => undefined): Promise<MoonFlight> {
  const { system: s, capture: found, settings: o } = input;
  const f: MoonFlight = { ok: false, why: '', plan: { ...input.plan, duration: Math.max(input.plan.duration, o.latest - input.plan.epoch) }, rows: [], last: null, searches: 0 };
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
  const spare = () => !nodesOf(f.plan).some((n) => n.short);

  // The aim: half way there, the plane and the height the capture wants.
  const n = found.start.normal;
  const tb = epoch + free() + 0.5 * (found.t - epoch - free());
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
  const b = Math.sqrt(found.rp * found.rp + (2 * found.rp * s.mu) / h0.w ** 2 + (s.mu * s.j2) / found.rp / h0.w ** 2);
  /** Across the way in, where a pass in the plane with this normal goes by: B = S x h / w. */
  const flat = less(n, times(S, dot(n, S)));
  const want = times(cross(S, flat), b / norm(flat));
  const aimAt = (x: readonly number[]) => {
    const y = fly(y0.y, y0.t, tCheck, [push(tb, [x[0], x[1], x[2]])]);
    const q = about(y, s.central, tCheck);
    const h = hyperbola(q.r, q.v, s.mu)!;
    const B = times(cross(h.before, cross(q.r, q.v)), 1 / h.w ** 2);
    return [dot(less(B, want), e1), dot(less(B, want), e2)];
  };
  const a = leastNorm(aimAt, [0, 0, 0], 20e3, [0.05, 0.05, 0.05], 20, 20);
  if (!a || a.miss > 200e3) return fail('the closest approach could not be aimed as the capture wants it');
  const aim = push(tb, [a.x[0], a.x[1], a.x[2]]);
  f.rows.push({ kind: 'aim', body: s.id, t: found.t, rp: found.rp, burn: add(aim, 0) });
  show(f);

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
  // (A long burn takes a little more than one at once: from a few guesses, the one that needs the least.)
  let first: { dv: number; kick: V3; tKick: number; at: Arrival } | null = null;
  for (const more of [1, 1.01, 1.02, 1.03, 1.045]) {
    const z = closeWithKick(ephem, s, from, 1e-3, t1, m0, found.start.dv * more, found.start.at.t - t1, patched(ephem, s, null, m0, by), 0.02 * m0.soi + 50e3, true);
    if (z && (!first || z.free + norm(z.kick) < first.dv + norm(first.kick))) first = { dv: z.free, kick: [z.kick[0], z.kick[1], z.kick[2]], tKick: t1 + z.tBurn, at: { moon: found.start.at.moon, t: t1 + z.dt, v: z.v1 } };
  }
  if (!first) return fail(`no capture burn was found that brings the ship back to ${m0.id}`);
  f.rows.push({ kind: 'capture', body: s.id, t: tp, rp: found.rp, burn: add(capture(first.dv), found.start.dv) });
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
    const h = read(y, t);
    if (!h) return null;
    const on = h.t - (READ * m.soi) / h.w;
    return on > t + 1 && on < t + (6 * m.soi) / h.w ? read(fly(y, t, on, []), on) : h;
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
    return e ? l.reduce((q, z) => q + Math.abs(z.burn) + o.each, 0) + (o.price * (e.t1 - at.t)) / DAY + lastBurn(ephem, s, o, { moon: e.to, t: e.t1, v: e.v1 }) : 0;
  };
  /** A miss larger than this is brought in by farOff first, m. */
  const FAR = 5e7;
  /** The ship on its way to a moon: when it gets there and how, when its burn is and what is expected of it, and the legs after. */
  interface Way { to: number; t: number; v: Arrival['v']; tb: number; kick: V3; legs: readonly TourLeg[] }
  type Pass = NonNullable<ReturnType<typeof passAt>>;
  interface Option { key: string; x: V3; p: Pass; leg: TourLeg | null; legs: readonly TourLeg[]; f: number }
  const search = (at: Arrival, wider: number) => {
    f.searches++;
    return new TourSearch(ephem, s, { ...o, beam: wider * (o.beam ?? 15) }, at.t).run([{ at, spent: 0 }], at.t, 8, true);
  };

  /** What can be done at the next pass, the best first, without what was `tried`; a string: why nothing. */
  const options = (way: Way, tried: ReadonlySet<string>): Option[] | string => {
    const m: Moon = s.moons[way.to];
    const next = way.legs[0] ?? null;
    const nothing = `no way on was found from ${m.id}`;
    let st: { y: Float64Array; t: number };
    try { st = state(way.tb - 120); } catch (e) { return `before ${m.id}: ${(e as Error).message}`; }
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
    if (!sent.p) return `the ship does not come by ${m.id}`;
    const direct = { x: sent.x, p: sent.p };
    /** The smallest change of the push `from` that brings the point where the ship goes by to `to`. */
    const bring = (from: V3, to: (B: V3) => number[], tol: number): { x: V3; p: Pass } | null => {
      const z = leastNorm((d) => { const g = pass(plus(from, d)); return g ? to(g.B) : [NaN]; }, [0, 0, 0], tol, [0.01, 0.01, 0.01], 20, 25);
      const y = z && plus(from, z.x);
      const g = z && y && z.miss < 10 * tol ? pass(y) : null;
      return y && g && { x: y, p: g };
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
        const low = goalRp ?? m2.rMin;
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
      const g = pass(y);
      return g && g.rp >= m.rMin ? { x: y, p: g } : null;
    };
    // A tour is reckoned from the moon's center: off to one side the planet's pull is another. So the way through it first,
    // unless that is far from where the last pass has already sent the ship.
    const mid = bring(direct.x, (B) => [dot(B, u1), dot(B, u2)], 20e3);
    const from = mid && (norm(less(mid.x, direct.x)) <= DETOUR || norm(direct.p.B) > 3 * m.soi) ? mid : direct;
    const at: Arrival = { moon: way.to, t: from.p.t, v: plus(relativeState(ephem, s.central, m.index, from.p.t).v, from.p.before) };
    const out: Option[] = [];
    const keyOf = (l: TourLeg | null) => (l ? `${l.to},${Math.round(l.t1 / 7200)}` : 'end');
    const consider = (l: TourLeg, rest: readonly TourLeg[], more: number): void => {
      const key = keyOf(l);
      if (tried.has(key) || out.some((q) => q.key === key)) return;
      const q = into(l, rest[0] ?? null, from);
      if (q) out.push({ key, ...q, leg: l, legs: rest, f: norm(q.x) + more });
    };
    if (next) {
      const planned = realLeg(ephem, s, at, next, by, o.highest);
      if (planned && (way.legs.length === 1 || Math.abs(planned.t1 - next.t1) < FITS)) consider(planned, way.legs.slice(1), after(way.legs, at));
      if (out.length && norm(out[0].x) - norm(way.kick) < DEAR) return out;
    }
    // The end is here, or can be: at the goal's moon.
    if (m.id === goalMoon && goalRp !== null && !tried.has('end')) {
      // (Any side does: the one it is on.)
      const { w } = direct.p;
      const got = bring(direct.x, (B) => [norm(B) - Math.sqrt(goalRp * goalRp + (2 * goalRp * m.mu) / w ** 2)], 2e3);
      if (got) out.push({ key: 'end', ...got, leg: null, legs: [], f: norm(got.x) + lastBurn(ephem, s, o, at) });
      if (!next && got) return out;
    }
    // Dear, or gone: the ways on there are from where the ship really is, the planned one beside them.
    for (const wider of [1, 3]) {
      let good = 0;
      for (const w of search(at, wider)) {
        const [head, ...tail] = w.tour.legs;
        if (!head || tried.has(keyOf(head)) || (out.length && w.f > Math.min(...out.map((q) => q.f)))) continue;
        const l = realLeg(ephem, s, at, head, by, o.highest);
        if (!l || (tail.length && Math.abs(l.t1 - head.t1) > FITS)) continue;
        consider(l, tail, w.f);
        if (++good >= 3) break;
      }
      if (out.some((q) => q.leg)) break;
    }
    return out.length ? out.sort((a, b) => a.f - b.f) : nothing;
  };

  let way: Way = { to: first.at.moon, t: first.at.t, v: first.at.v, tb: first.tKick, kick: first.kick, legs: found.tour.legs };
  /** The passes behind, to go back to where the ways chosen end nowhere. */
  const trail: { way: Way; plan: MissionPlan; rows: number; tried: Set<string> }[] = [];
  let tried = new Set<string>();
  /** The best end so far: with the burn into orbit there. */
  let best: { f: MoonFlight; total: number } | null = null;
  let back = 0;
  for (;;) {
    await new Promise<void>((r) => setTimeout(r, 0));
    const list = options(way, tried);
    const pick = typeof list === 'string' ? null : list[0];
    let why = typeof list === 'string' ? list : '';
    if (pick) {
      const was = { way, plan: f.plan, rows: f.rows.length, tried: new Set([...tried, pick.key]) };
      const m = s.moons[way.to];
      f.rows.push({ kind: 'correction', body: m.id, t: pick.p.t, rp: pick.p.rp, burn: add(push(way.tb, pick.x), norm(way.kick)) });
      trail.push(was);
      tried = new Set();
      if (!spare()) why = `not enough propellant on the way to ${m.id}`;
      else {
        show(f);
        const l = pick.leg;
        if (l) {
          const days = l.t1 - l.t0;
          way = { to: l.to, t: l.t1, v: l.v1, tb: l.burn ? l.tBurn : l.t0 + Math.max(0.12 * days, Math.min(0.3 * days, 0.5 * DAY)), kick: kickOf(l), legs: pick.legs };
          continue;
        }
        const burns = f.rows.reduce((q, r) => q + (r.burn?.dv ?? 0), 0);
        const end: MoonFlight = { ...f, ok: true, why: '', rows: f.rows.slice(), last: { body: m.id, t: pick.p.t, rp: pick.p.rp, w: pick.p.w } };
        const total = burns + pick.f - norm(pick.x);
        if (!best || total < best.total) best = { f: end, total };
        // An end where the tour was still under way is taken only when going back finds no better one.
        if (!was.way.legs.length || back >= BACK) break;
        why = `the tour ends early at ${m.id}`;
      }
    }
    if (back++ >= BACK || !trail.length) { f.why = why; break; }
    // One pass back, or, where that does not help either, one more.
    if (!pick || pick.leg === null || why) {
      const q = trail.pop()!;
      ({ way, tried } = q);
      f.plan = q.plan;
      f.rows.length = q.rows;
    }
  }
  return best ? { ...best.f, searches: f.searches } : f;
}
