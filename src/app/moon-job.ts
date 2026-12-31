/**
 * The planner's jobs for a capture with the help of moons (moon-types.ts): the search (planning/moon-capture.ts), and a tour
 * flown as burns in the plan (moon-flight.ts) up to the goal: the burn into orbit about the last moon, or the burns that
 * make the orbit about the planet. What it says it reached is what the scoring replay has, and flown on for a year: an orbit
 * high over a moon can be pulled into the ground by the planet within days.
 * No DOM. The central body and its moons come from the body data.
 */
import type { Ephemeris } from '../physics/types';
import { G0, addNode, dvMagnitude, nodesOf, stageAt } from './nodes';
import { vehicleStages, type MissionPlan } from './mission-layer';
import type { Altitudes, MoonAsk, MoonFlyAnswer, MoonNext, MoonNextAnswer, MoonRefusal, MoonSearchAnswer, MoonStop, MoonTotals, MoonTour } from './moon-types';
import { orbitLasts, tooLow } from './orbit-lasts';
import { aimTime, flyMoons, goesBy, type MoonFlight, type StateBefore } from './moon-flight';
import { BODIES, BODY_DATA } from './physics';
import { EACH, EFFORTS, GoalValue, NEVER, TourSearch, wear, conicOf, crossed, hillRadius, hyperbola, impactAt, meanAt, moonSystem, passPicture, planetEnd, reachOf, realCoaster, relativeState, resonanceOf, SEARCHED, searchMoonCapture, startsOf, type Arrival, type CaptureStart, type MoonCapture, type MoonCaptureInput, type MoonGoal, type MoonSystem, type PassChoice, type PassRefusal, type TourLeg } from './planning-layer';
import type { FromPlanner, ToPlanner } from './protocol';
import { DAY } from './time';

/** How long the last orbit is flown on, days. */
export const LASTING = 365;
/** How far past the longest time asked for a flight may go where it gets behind the tour it follows. */
const OVERTIME = 1.15;
/** Tours are looked for within this share of it: flown, they take longer. */
const KEPT = 0.9;
/** What flying tours has taken, against dv, corrections and losses as the search has them: least and most (1.02 to 1.84, most of them 1.04 to 1.36). */
const GROWTH = [1, 1.9] as const;
/** A flight that took this many times what its tour should have (burns and corrections) is dear: the tour is flown again, up to `AGAIN` times, and the cheapest kept. */
const DEAR = 1.5;
const AGAIN = 2;
/**
 * What the capture burn is changed by then, m/s. Which way on is taken at a pass hangs on the last digits, so each time is another
 * draw: a tour that took 2,437 m/s in one browser took 1,237 to 1,533 in twelve flights begun up to 0.0012 m/s apart.
 */
const NUDGE = 2e-4;
/** Orbits tried where the one asked for does not last: their highest point, as a share of the altitude asked for. */
const LOWER = [1, 0.7, 0.5, 0.35, 0.25, 0.15, 0.1];
/** The next passes are looked for this long after one, s, and this many of them are told. */
const SOON = 300 * DAY;
const OPTIONS = 60;
/** Of those, this many are followed a pass further. All of them however long it takes: a slow computer has the same answer as a fast one. */
const AHEAD = 12;
/** Lowest points tried for an orbit that is to last, in lowest safe radii of the planet. */
const LIFTS = [1.05, 1.2, 1.5, 2, 3];
/** When a burn of a plan ignites. */
const ignition = (p: MissionPlan, index: number): number => p.epoch + p.burns[index].start;
/** The last pass of a tour. */
const arrivalAt = (c: MoonCapture): Arrival => { const l = c.tour.legs.at(-1); return l ? { moon: l.to, t: l.t1, v: l.v1 } : c.start.at; };
/** Less than this left at the goal is said to be only just enough, m/s. */
const THIN = 50;
/** An orbit whose lowest point comes this near the ground does not count as lasting, m. */
const CLEAR = 20e3;

type Result = { outcome: string; reason: string; finalState: ArrayLike<number>; finalT: number; events: readonly { kind: string; t: number; body?: string; altitude?: number }[] };
type CaptureJob = Extract<ToPlanner, { type: 'capture' }>;

export interface MoonHost {
  stateBefore: StateBefore;
  replay(plan: MissionPlan, missionId: string): Result;
  capture(job: Omit<CaptureJob, 'id'>): Promise<Extract<FromPlanner, { type: 'capture' }>>;
  post(m: FromPlanner): void;
  /** Lets messages in; rejects once canceled. */
  pause(): Promise<void>;
  now(): number;
}

const index = (id: string) => BODY_DATA.findIndex((b) => b.id === id);
const radius = (id: string) => BODY_DATA[index(id)].referenceRadius;
const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

/** What is kept from job to job. */
export interface MoonMemory { key: string; starts: readonly CaptureStart[]; valueKey: string; value: GoalValue | null }
export const moonMemory = (): MoonMemory => ({ key: '', starts: [], valueKey: '', value: null });

export function moonJobs(ephem: Ephemeris, host: MoonHost, memory: MoonMemory) {
  const about = (y: ArrayLike<number>, t: number, body: number) => {
    const b = new Float64Array(6);
    ephem.bodyState(body, t, b);
    const at = (k: number) => y[k] - b[k];
    return { r: [at(0), at(1), at(2)] as [number, number, number], v: [at(3), at(4), at(5)] as [number, number, number] };
  };
  const goalOf = (ask: MoonAsk): MoonGoal => {
    const { goal } = ask;
    if (goal.kind === 'capture') return goal;
    const R = radius(goal.kind === 'moon' ? goal.moon : ask.body);
    return goal.kind === 'moon' ? { kind: 'moon', moon: goal.moon, rp: R + goal.periapsis, ra: R + goal.apoapsis } : { kind: 'planet', rp: goal.periapsis === null ? null : R + goal.periapsis, ra: R + goal.apoapsis };
  };
  const inputOf = (ask: MoonAsk): MoonCaptureInput => ({
    body: ask.body, t: ask.t, vInf: ask.vInf, ...(ask.aim ? { aim: ask.aim } : {}), goal: goalOf(ask), longest: ask.longest * DAY, effort: ask.effort ?? 1,
    ...(ask.stops?.length ? { choices: ask.stops.map((c): PassChoice => ({ moon: c.moon, ...(c.t === undefined ? {} : { t: c.t }), ...(c.altitude === undefined || index(c.moon) < 0 ? {} : { low: radius(c.moon) + c.altitude }), ...(c.resonance ? { resonance: c.resonance } : {}) })) } : {}),
    ...(ask.only ? { only: true } : {}),
    ...(ask.altitude === null ? {} : { rp: radius(ask.body) + ask.altitude }), ...(ask.price === undefined ? {} : { price: ask.price }),
  });
  const alt = (body: string, o: { rp: number; ra: number }): Altitudes => ({ periapsis: o.rp - radius(body), apoapsis: o.ra - radius(body) });
  /** Where a body is about the planet. */
  const place = (s: MoonSystem, moon: number, t: number) => relativeState(ephem, s.central, s.moons[moon].index, t);
  interface Ship { mass: number; dry: number; thrust: number; isp: number }
  /** The stage that is there on arriving. */
  const shipOf = (plan: MissionPlan, t: number): Ship => {
    const stage = vehicleStages(plan)[stageAt(plan, t - plan.epoch)];
    const e = stage.engines[0];
    return { mass: nodesOf(plan).at(-1)?.m1 ?? stage.wetMass, dry: stage.dryMass, thrust: e.thrust, isp: e.isp };
  };
  const lossesOf = (s: MoonSystem, ask: MoonAsk, c: MoonCapture, ship: Ship): number => {
    const w = Math.hypot(...ask.vInf);
    const { normal: n, dv } = c.start;
    const S = ask.vInf.map((v) => v / w);
    const b = impactAt(s, w, c.rp);
    const B = [S[1] * n[2] - S[2] * n[1], S[2] * n[0] - S[0] * n[2], S[0] * n[1] - S[1] * n[0]].map((v) => v * b);
    const aim = ask.aim ? (w * Math.hypot(...B.map((v, k) => v - ask.aim!.B[k]))) / ask.aim.far : 0;
    // (How long the burn takes, and what turning round the planet meanwhile loses of it: 0.7 as the burn follows the motion.)
    const long = ((ship.mass * ship.isp * G0) / ship.thrust) * (1 - Math.exp(-dv / (ship.isp * G0)));
    return aim + (0.7 * dv * (s.mu / c.rp ** 3) * long * long) / 24;
  };
  const tourOf = (s: MoonSystem, ask: MoonAsk, c: MoonCapture, ship: Ship | null = null): MoonTour => {
    const { legs, last } = c.tour;
    const stops: MoonStop[] = [{ kind: 'capture', body: s.id, t: c.t, altitude: c.rp - radius(s.id), vInf: Math.hypot(...ask.vInf), after: alt(s.id, c.start.back), pass: null, chosen: false, burns: [{ kind: 'capture', index: null, t: c.t, dv: c.start.dv, planned: c.start.dv }] }];
    const at = [c.start.at, ...legs.map((l) => ({ moon: l.to, t: l.t1, v: l.v1 }))];
    at.forEach((a, i) => {
      const m = s.moons[a.moon];
      const out = legs[i];
      const end = !out;
      const into = i ? legs[i - 1] : null;
      const moon = place(s, a.moon, a.t);
      const about = (v: ArrayLike<number>) => [0, 1, 2].map((k) => v[k] - moon.v[k]);
      const goal = end && ask.goal.kind === 'moon' && m.id === ask.goal.moon && c.tour.goalDv > 0 ? ask.goal : null;
      const leaves = out ? out.v0 : last ? last.v : null;
      const turned = !goal && leaves && (out || Number.isFinite(last!.rp)) ? passPicture(about(a.v), about(leaves), moon) : null;
      stops.push({
        kind: goal ? 'goal' : 'pass', body: m.id, t: a.t, vInf: Math.hypot(...about(a.v)),
        altitude: goal ? goal.periapsis : out ? out.rp - radius(m.id) : last ? last.rp - radius(m.id) : NaN,
        after: out ? alt(s.id, out.orbit) : !goal && last ? alt(s.id, last.orbit) : null, pass: turned, chosen: i < c.fixed,
        burns: [...(into?.burn ? [{ kind: 'correction' as const, index: null, t: into.tBurn, dv: Math.abs(into.burn), planned: Math.abs(into.burn) }] : []),
          ...(end && c.tour.goalDv ? [{ kind: 'goal' as const, index: null, t: a.t, dv: c.tour.goalDv, planned: c.tour.goalDv }] : [])],
      });
    });
    const losses = ship ? lossesOf(s, ask, c, ship) : 0;
    const all = c.dv + c.corrections + losses;
    return { stops, dv: c.dv, corrections: c.corrections, losses, likely: [GROWTH[0] * all, GROWTH[1] * all], days: c.time / DAY, capture: c };
  };
  /** The ask with the arrival as the plan's flight has it: read a few days out, inside which the planet's pull is nearly all. */
  const arriving = (plan: MissionPlan | null, ask: MoonAsk): MoonAsk | string => {
    if (!plan) return ask;
    const { y, t } = host.stateBefore(plan, plan.burns.length, ask.t - plan.epoch - 5 * DAY);
    const q = about(y, t, index(ask.body));
    const h = hyperbola(q.r, q.v, ephem.gm[index(ask.body)]);
    if (!h) return `the flight does not come to ${name(ask.body)} from far out`;
    const at = t + h.dt;
    const last = plan.burns.at(-1);
    const far = host.stateBefore(plan, plan.burns.length, aimTime(plan.epoch, last ? last.start + last.duration : 0, at) - plan.epoch);
    return { ...ask, t: at, vInf: [h.before[0], h.before[1], h.before[2]], aim: { B: goesBy(q, h), far: Math.hypot(...about(far.y, far.t, index(ask.body)).r) } };
  };
  const systemFor = (ask: MoonAsk) => moonSystem(ephem, BODY_DATA, ask.body, ask.t, ask.goal.kind === 'moon' ? ask.goal.moon : undefined);
  /** The ways to begin take most of a short search's time, and stay the same from click to click. */
  const startsFor = (s: MoonSystem, input: MoonCaptureInput): readonly CaptureStart[] => {
    const key = JSON.stringify([input.body, input.t, input.vInf, input.aim ?? null, input.goal, input.rp ?? 0, input.price ?? 0, input.longest]);
    if (memory.key !== key) { memory.starts = startsOf(ephem, s, input, realCoaster(ephem, s)); memory.key = key; }
    return memory.starts;
  };
  const refusals = (list: readonly PassRefusal[], ask: MoonAsk): MoonRefusal[] => list.map(({ highest, ...r }) => ({ ...r, ...(highest === undefined ? {} : { highest: highest - radius(ask.stops![r.stop].moon) }) }));

  async function search(m: Extract<ToPlanner, { type: 'moon-search' }>): Promise<void> {
    const t0 = host.now();
    const read = arriving(m.plan, m.ask);
    const ask = typeof read === 'string' ? m.ask : read;
    const done = (a: Partial<MoonSearchAnswer> & { message: string }) => host.post({ type: 'moon-search', id: m.id, ms: host.now() - t0, ok: false, ask, tours: [], alone: null, refused: [], ...a });
    if (typeof read === 'string') return done({ message: read });
    const whole = inputOf(ask);
    const input = m.from ? whole : { ...whole, longest: KEPT * whole.longest };
    const s = systemFor(ask);
    if (!s.moons.length) return done({ message: `${name(ask.body)} has no moon large enough to turn a flight` });
    host.post({ type: 'progress', id: m.id, done: 0, total: input.effort ?? 1, label: `ways into orbit at ${name(ask.body)}` });
    await host.pause();
    const starts = m.from ? [] : startsFor(s, whole);
    const by = realCoaster(ephem, s);
    let found: MoonCapture[] = [];
    let alone: MoonSearchAnswer['alone'] = null;
    let refused: PassRefusal[] = [];
    // Narrow to wide, with a pause between for a cancel; one wider than asked for where nothing found beats going without the moons.
    const effort = input.effort ?? 1;
    const poor = () => !input.only && effort < EFFORTS.length && !(found.length && (!alone || found[0].dv + found[0].corrections < alone.dv));
    // (By groups of starts, as it would by itself.)
    const groups = input.choices?.length || m.from ? [starts] : [...new Set(starts.map((q) => q.group))].map((g) => starts.filter((q) => q.group === g));
    for (let k = 1; k <= effort || (k === effort + 1 && poor()); k++) {
      for (const [i, own] of (groups.length ? groups : [starts]).entries()) {
        host.post({ type: 'progress', id: m.id, done: k - 1 + i / Math.max(1, groups.length), total: Math.max(k, effort), label: `tours of ${name(ask.body)}'s moons` });
        await host.pause();
        const r = searchMoonCapture(ephem, BODY_DATA, { ...input, effort: k, above: k, starts: own, ...(m.from ? { from: m.from, choices: [] } : {}) }, by, found);
        ({ found, refused } = r);
        alone = r.alone && { dv: r.alone.dv, days: r.alone.time / DAY };
      }
      if (input.only) k = effort;
    }
    let longer: MoonSearchAnswer['longer'];
    if (!input.only && !m.from && !(found.length && (!alone || found[0].dv + found[0].corrections < alone.dv))) {
      // Too little time for the moons to help, perhaps: how much would do?
      let more: MoonCapture[] = [];
      for (const [i, own] of groups.entries()) {
        host.post({ type: 'progress', id: m.id, done: i / groups.length, total: 1, label: 'how long it would take' });
        await host.pause();
        more = searchMoonCapture(ephem, BODY_DATA, { ...input, longest: 2 * input.longest, starts: own }, by, more).found;
      }
      const [q] = more;
      if (q && q.time > input.longest && (!alone || q.dv + q.corrections < alone.dv)) longer = { days: Math.ceil(q.time / DAY / KEPT), dv: q.dv };
    }
    const time = longer ? `Allow about ${longer.days} days for one that takes ${Math.round(longer.dv)} m/s` : '';
    const none = found.length ? (longer ? `The moons save nothing within ${ask.longest} days. ${time}` : '') : `No tour of ${name(ask.body)}'s moons reaches that within ${ask.longest} days, with some of them kept for flying it${longer ? `. ${time}` : ''}`;
    const ship = m.plan && shipOf(m.plan, ask.t);
    done({ ok: found.length > 0, message: none, ask, tours: found.map((c) => tourOf(s, ask, c, ship)), alone, refused: refusals(refused, ask), ...(longer ? { longer } : {}) });
  }

  async function next(m: Extract<ToPlanner, { type: 'moon-next' }>): Promise<void> {
    const t0 = host.now();
    const done = (a: Partial<MoonNextAnswer> & { message: string }) => host.post({ type: 'moon-next', id: m.id, ms: host.now() - t0, ok: false, options: [], ...a });
    const ask = m.tour ? m.ask : arriving(m.plan, m.ask);
    if (typeof ask === 'string') return done({ message: ask });
    const input = inputOf(ask);
    const s = systemFor(ask);
    if (!s.moons.length) return done({ message: `${name(ask.body)} has no moon large enough to turn a flight` });
    const highest = 0.4 * hillRadius(s, ask.t);
    const price = input.price ?? 0.2;
    const key = JSON.stringify([input.body, input.goal, price, Math.round(ask.t / (30 * DAY))]);
    if (memory.valueKey !== key) { memory.value = new GoalValue(s, input.goal, price, highest, SEARCHED); memory.valueKey = key; }
    const value = memory.value!;
    const { tour } = m;
    const bare = { goalDv: 0, last: null };
    const at: Arrival | null = tour && arrivalAt(tour);
    const captures: { c: MoonCapture; leg: TourLeg | null }[] = [];
    const free = new TourSearch(ephem, s, { goal: { kind: 'capture' }, price, each: SEARCHED, latest: Math.min(ask.t + input.longest, (at ? at.t : ask.t) + SOON), highest, beam: 1 }, at ? at.t : ask.t);
    if (!tour) {
      for (const q of startsFor(s, input)) {
        const time = q.at.t - ask.t;
        captures.push({ leg: null, c: { t: ask.t, rp: q.rp, start: q, tour: { legs: [], dv: 0, time: 0, ...bare }, dv: q.dv, time, corrections: 0, f: 0, fixed: 1 } });
      }
    } else {
      for (const leg of free.onward(at!)) {
        const legs = [...tour.tour.legs, leg];
        const dv = tour.dv - tour.tour.goalDv + Math.abs(leg.burn);
        captures.push({ leg, c: { ...tour, tour: { legs, dv: legs.reduce((q, l) => q + Math.abs(l.burn), 0), time: leg.t1 - tour.start.at.t, ...bare }, dv, time: leg.t1 - tour.t, corrections: legs.reduce((q, l) => q + wear(EACH, l.t1 - l.t0), 0), f: 0, fixed: legs.length + 1 } });
      }
    }
    const ranked = captures.map(({ c, leg }): MoonNext & { order: number } => {
      const a: Arrival = leg ? { moon: leg.to, t: leg.t1, v: leg.v1 } : c.start.at;
      const p = place(s, a.moon, a.t);
      const on = conicOf(s, p.r, a.v)!;
      const reach = reachOf(ephem, s, a, highest);
      const worth = value.at(on);
      const rest = worth < NEVER / 2 ? worth : null;
      const days = (a.t - (at ? at.t : ask.t)) / DAY;
      const dv = leg ? Math.abs(leg.burn) : c.start.dv;
      const same = alt(s.id, on);
      const deadEnd = !free.goesOn(a) && !(ask.goal.kind === 'moon' && ask.goal.moon === s.moons[a.moon].id);
      return {
        body: s.moons[a.moon].id, t: a.t, vInf: Math.hypot(...[0, 1, 2].map((k) => a.v[k] - p.v[k])), days, resonance: leg && resonanceOf(s, ephem, leg),
        altitude: leg ? leg.rp - radius(s.moons[leg.from].id) : c.rp - radius(s.id), dv, on: same, smallest: reach ? alt(s.id, reach.smallest) : same, largest: reach ? alt(s.id, reach.largest) : same,
        rest, deadEnd, tour: tourOf(s, ask, c), order: dv + price * days + (rest ?? NEVER) + (deadEnd ? 2 * NEVER : 0),
      };
    }).sort((p, q) => p.order - q.order).slice(0, OPTIONS);
    // A step further for those that sort first: where all that can follow leads nowhere, the pass does not either.
    const wanted = (a: Arrival) => ask.goal.kind === 'moon' && ask.goal.moon === s.moons[a.moon].id;
    for (const q of ranked.filter((z) => !z.deadEnd).slice(0, AHEAD)) {
      await host.pause();
      const a = arrivalAt(q.tour.capture);
      const then = new TourSearch(ephem, s, { goal: { kind: 'capture' }, price, each: SEARCHED, latest: Math.min(ask.t + input.longest, a.t + 2 * SOON), highest, beam: 1 }, a.t);
      // (Up to the first that goes on: all of them would take seconds.)
      const leads = () => { for (const l of then.legsOn(a)) { const b = { moon: l.to, t: l.t1, v: l.v1 }; if (wanted(b) || then.goesOn(b)) return true; } return false; };
      if (wanted(a) || leads()) continue;
      q.deadEnd = true;
      q.order += 2 * NEVER;
    }
    const options = ranked.sort((p, q) => p.order - q.order).map(({ order: _, ...q }) => q);
    done({ ok: options.length > 0, options, message: options.length ? '' : tour ? `no moon can be met again after ${name(s.moons[at!.moon].id)}` : 'no capture there meets a moon on the way back in' });
  }

  const stopsOf = (s: MoonSystem, f: Pick<MoonFlight, 'plan' | 'rows'>, fixed: number): MoonStop[] => {
    const out: MoonStop[] = [];
    const burn = (kind: MoonStop['burns'][number]['kind'], b: NonNullable<MoonFlight['rows'][number]['burn']>) => ({ kind, index: b.index, t: ignition(f.plan, b.index), dv: b.dv, planned: b.planned });
    for (const r of f.rows) {
      const burns = r.burn ? [burn(r.kind, r.burn)] : [];
      const last = out.at(-1);
      if (r.kind === 'capture' && last) { last.burns.push(...burns); last.t = r.t; last.after = r.after && alt(s.id, r.after); continue; }
      out.push({ kind: r.kind === 'correction' ? 'pass' : 'capture', body: r.body, t: r.t, altitude: r.rp - radius(r.body), vInf: r.w, after: r.after && alt(s.id, r.after), burns, chosen: r.kind === 'correction' && out.length - 1 < fixed,
        pass: r.before && r.out ? passPicture(r.before, r.out, place(s, s.moons.findIndex((q) => q.id === r.body), r.t)) : null });
    }
    return out;
  };

  const sum = (stops: readonly MoonStop[]) => stops.reduce((q, z) => q + z.burns.reduce((p, b) => p + b.dv, 0), 0);
  const km = (m: number) => Math.round(m / 1e3).toLocaleString('en-US');
  const spare = (left: number) => (left < THIN ? `Only just: ${left < 1 ? 'nothing' : `${left.toFixed(0)} m/s`} is left` : `${left.toFixed(0)} m/s is left`);
  const after = (days: number) => (days >= 1 ? `. It takes ${Math.ceil(days)} days more than the longest time asked for` : '');
  const totalsOf = (plan: MissionPlan, stops: readonly MoonStop[]): MoonTotals => {
    const of = (k: string, g: (b: MoonStop['burns'][number]) => number) => stops.reduce((q, z) => q + z.burns.reduce((p, b) => p + (b.kind === k ? g(b) : 0), 0), 0);
    const nodes = nodesOf(plan);
    const x = nodes[nodes.length - 1] as (typeof nodes)[number] | undefined;
    const stages = vehicleStages(plan);
    const stage = stages[x ? x.stage : stageAt(plan, Infinity)];
    const planned = of('correction', (b) => Math.min(b.dv, b.planned));
    return { aim: of('aim', (b) => b.dv), capture: of('capture', (b) => b.dv), planned, corrections: of('correction', (b) => b.dv) - planned, goal: of('goal', (b) => b.dv), all: sum(stops), left: stage.engines[0].isp * G0 * Math.log((x ? x.m1 : stage.wetMass) / stage.dryMass) };
  };
  /** The orbit about a body from `end` (mission time) on, for LASTING days. */
  const lasting = (s: MoonSystem, body: string, p: MissionPlan, end: number) => {
    const R = radius(body);
    const l = orbitLasts((q) => host.replay(q, '-'), (y, t) => Math.hypot(...about(y, t, index(body)).r) - R, p, body, end, body === s.id ? s.safe - R - 100e3 : CLEAR, LASTING);
    return { ...l, crosses: body === s.id ? crossed(s, R + l.lowest, R + l.highest) : [] };
  };
  /** The first pass of the planet or a moon, from the arrival until `to`, that is lower than is safe: the whole flight is looked through, whatever each step of it was solved for. */
  const low = (ask: MoonAsk, p: MissionPlan, to: number): string | null => {
    const s = systemFor(ask);
    const { events } = host.replay({ ...p, duration: to - p.epoch }, '-');
    const q = tooLow(events, [s.id, ...s.moons.map((m) => m.id)], ask.t - DAY, to, ask.altitude === null ? {} : { [s.id]: ask.altitude });
    return q && `${((q.t - ask.t) / DAY).toFixed(0)} days after the arrival it would pass ${name(q.body)} at ${km(q.altitude)} km, lower than the lowest safe altitude there, ${km(q.lowest)} km`;
  };

  type Flown = MoonFlyAnswer & { furthest: MoonFlight['furthest'] };
  type FlyJob = Extract<ToPlanner, { type: 'moon-fly' }>;

  /** For a flight much dearer than its tour: by how much, and what most of it went into. */
  const dearBy = (a: Flown, c: MoonCapture): string => {
    const { totals: t } = a;
    const had = c.dv + c.corrections;
    if (t.all < DEAR * had) return '';
    const ms = (x: number) => Math.round(x).toLocaleString('en-US');
    const last = a.stops.reduce((q, z) => q + z.burns.filter((b) => b.kind === 'goal').length, 0);
    const parts = [
      { what: last > 1 ? `the last ${last} burns, which bring it clear of the moons, take` : 'the last burn takes', now: t.goal, then: c.tour.goalDv },
      { what: 'corrections take', now: t.corrections, then: c.corrections },
      { what: 'the capture takes', now: t.aim + t.capture, then: c.start.dv },
    ].sort((p, q) => q.now - q.then - (p.now - p.then));
    const [most] = parts;
    return `. It takes ${ms(t.all)} m/s, where the search had ${ms(had)}: ${most.what} ${ms(most.now)}, not ${ms(most.then)}`;
  };

  async function fly(m: FlyJob): Promise<void> {
    const t0 = host.now();
    const list = [m.capture, ...(m.others ?? [])];
    const failed: MoonFlyAnswer['failed'] = [];
    let far: { a: Flown; tour: number; still: number } | null = null;
    const answer = (a: Flown, tour: number): MoonFlyAnswer => { const { furthest: _, ...rest } = a; return { ...rest, tour, failed: failed.filter((q) => q.tour !== tour) }; };
    const post = (a: Flown, tour: number) => host.post({ type: 'moon-fly', id: m.id, ms: host.now() - t0, ...answer(a, tour) });
    /** At the goal: the cheapest so far, where the first was dear. */
    let kept: { a: Flown; tour: number } | null = null;
    let again = 0;
    // Those that begin like one that failed last: they tend to become the same flight.
    const queue = [...list.entries()];
    const begun = new Set<number>();
    while (queue.length && failed.length < (m.tries ?? 3)) {
      const i = Math.max(0, queue.findIndex(([, c]) => !begun.has(c.start.at.t)));
      const [[tour, capture]] = queue.splice(i, 1);
      if ((failed.length || kept) && host.now() - t0 > (m.minutes ?? 5) * 60e3) break;
      begun.add(capture.start.at.t);
      let a: Flown;
      try {
        a = await flyOne({ ...m, capture }, tour, list.length);
      } catch (e) {
        // (Canceled: this throws again. Else a trial went through a body: this tour cannot be flown, another may be.)
        await host.pause();
        a = { furthest: null, reached: 'nothing', tour, failed: [], ok: false, message: (e as Error).message, plan: m.plan, stops: [], totals: totalsOf(m.plan, []), days: 0, orbit: null, instead: null, lasts: null, crosses: [], hits: null, refused: [] };
      }
      const end = a.stops.at(-1);
      // (The last orbit itself is as low as it was asked for.)
      const why = a.ok && end ? low(m.ask, a.plan, end.t + (end.kind === 'goal' ? -1800 : 3600)) : null;
      if (why) a = { ...a, ok: false, reached: 'nothing', message: why };
      if (a.ok) {
        const why = dearBy(a, capture);
        const now = { a: { ...a, message: `${a.message}${why}` }, tour };
        const first = !kept;
        if (!kept || a.totals.all < kept.a.totals.all) kept = now;
        if (!why) break;
        if (first) host.post({ type: 'progress', id: m.id, done: 0, total: 1, label: 'a cheaper way', moons: { stops: a.stops, days: a.days, dv: a.totals.all, tour, tours: list.length, finished: answer(now.a, tour) } });
      }
      if (kept) {
        if (again++ === AGAIN) break;
        const c = list[kept.tour];
        queue.splice(0, queue.length, [kept.tour, { ...c, start: { ...c.start, dv: c.start.dv + again * NUDGE } }]);
        continue;
      }
      failed.push({ tour, message: a.message, dv: a.totals.all, days: a.days });
      const still = a.furthest ? a.furthest.orbit.ra : Infinity;
      if (!far || still < far.still) far = { a, tour, still };
    }
    if (kept) return post(kept.a, kept.tour);
    const { a, tour } = far!;
    post(a.furthest ? await partWay(m, list[tour], a) : a, tour);
  }

  /** Not at the goal: the plan up to where it had come nearest, on the orbit it is on then, and whether that lasts. */
  async function partWay(m: FlyJob, capture: MoonCapture, a: Flown): Promise<Flown> {
    await host.pause();
    const { plan, rows, orbit } = a.furthest!;
    const s = systemFor(m.ask);
    const stops = stopsOf(s, { plan, rows }, capture.fixed);
    const at = rows[rows.length - 1].t;
    const why = low(m.ask, plan, at + 3600);
    if (why) return { ...a, plan: m.plan, stops: [], totals: totalsOf(m.plan, []), message: a.message === why ? why : `${a.message}. ${why}` };
    const free = plan.burns[plan.burns.length - 1];
    const lasts = lasting(s, s.id, plan, Math.max(at - plan.epoch + DAY, free.start + free.duration + 60));
    const o = alt(s.id, orbit);
    return { ...a, reached: 'orbit', plan, stops, totals: totalsOf(plan, stops), days: (at - m.ask.t) / DAY, orbit: o, instead: null, lasts, crosses: crossed(s, orbit.rp, orbit.ra), hits: lasts.hits,
      message: `${a.message}. In orbit about ${name(s.id)}, ${km(o.periapsis)} by ${km(o.apoapsis)} km${lasts.hits === null ? '' : `, but it runs into ${name(lasts.hits)} after ${lasts.days.toFixed(0)} days`}` };
  }

  async function flyOne(m: FlyJob, tour: number, tours: number): Promise<Flown> {
    const { ask } = m;
    const input = inputOf(ask);
    const { goal } = input;
    const planned = systemFor(ask);
    // (Less room than the search keeps: flown, a way on is measured as it is, and the ship may have come lower than planned.)
    const s = { ...planned, rMin: 1.003 * planned.safe };
    const settings = { goal, price: input.price ?? 0.2, each: input.each ?? SEARCHED, latest: ask.t + input.longest, highest: 0.4 * hillRadius(s, ask.t), beam: EFFORTS[0] };
    const guess = m.capture.tour.legs.length + 2;
    const f = await flyMoons(ephem, { plan: m.plan, capture: m.capture, system: s, settings, late: ask.t + OVERTIME * input.longest, only: ask.only }, host.stateBefore, (q) => {
      const stops = stopsOf(s, q, m.capture.fixed);
      const z = stops[stops.length - 1];
      const days = (z.t - ask.t) / DAY;
      host.post({ type: 'progress', id: m.id, done: Math.min(stops.length, guess - 1), total: guess, label: `${stops.length > 1 ? `pass ${stops.length - 1}: ` : ''}${name(z.body)}`, moons: { stops, days, dv: sum(stops), tour, tours } });
    }, host.pause);
    const stops = stopsOf(s, f, m.capture.fixed);
    let { plan } = f;
    const totals = () => totalsOf(plan, stops);
    const done = (a: Partial<MoonFlyAnswer> & { message: string }): Flown => ({ furthest: f.furthest, reached: a.ok ? 'goal' : 'nothing', tour, failed: [], ok: false, plan, stops, totals: totals(), days: stops.length ? (stops[stops.length - 1].t - ask.t) / DAY : 0, orbit: null, instead: null, lasts: null, crosses: [], hits: null, refused: f.stuck < 0 ? [] : [{ stop: f.stuck, why: 'out-of-reach' }], ...a, message: a.ok ? `${spare(totals().left)}${after((a.days ?? NaN) - ask.longest)}` : a.message });
    if (!f.ok) return done({ message: f.why });
    const wont = (l: { days: number; hits: string | null }) => `the orbit about ${name(f.last?.body ?? s.id)} does not last: ${l.hits !== null ? `the ship runs into ${name(l.hits)} after ${l.days < 10 ? l.days.toFixed(1) : l.days.toFixed(0)} days` : 'its lowest point comes too near the ground'}`;
    /** The orbit about the planet after the last pass, and what it runs into. */
    const left = (p: MissionPlan, from: number) => {
      let on: NonNullable<ReturnType<typeof conicOf>> | null = null;
      try {
        const z = host.stateBefore(p, p.burns.length, from);
        const q = about(z.y, z.t, s.central);
        on = conicOf(s, q.r, q.v);
      } catch { /* (Into something within the day: `lasts` says into what.) */ }
      return { on, lasts: lasting(s, s.id, p, from) };
    };
    /** No orbit asked for: the one after the last pass is what there is. Just captured, it is to last: when it comes down, a burn at its highest point lifts it, by as little as does. */
    const asIs = (): Flown => {
      const end = f.rows[f.rows.length - 1];
      const free = plan.burns[plan.burns.length - 1];
      const from = Math.max(end.t - plan.epoch + DAY, free.start + free.duration + 60);
      let { on, lasts } = left(plan, from);
      if (!ask.only && !lasts.ok && on) {
        const P = (2 * Math.PI) / on.n;
        const top = from + ((Math.PI - meanAt(on.e, on.nu) + 4 * Math.PI) % (2 * Math.PI)) / on.n;
        const speed = (r: number, ra: number) => Math.sqrt((2 * s.mu * Math.max(0, r)) / (ra * (ra + r)));
        for (const share of LIFTS) {
          const dv = speed(share * s.safe, on.ra) - speed(on.rp, on.ra);
          if (!(dv > 0.05) || dv > totals().left) break;
          let a: ReturnType<typeof addNode>;
          try { a = addNode(plan, { t: top, dv: [dv, 0, 0], frame: { kind: 'orbital', body: s.id }, engine: 0 }); } catch { break; }
          const z = left(a.plan, top + 0.1 * P);
          if (!z.lasts.ok && z.lasts.days <= lasts.days) continue;
          ({ on, lasts } = { on: z.on ?? on, lasts: z.lasts });
          if (!z.lasts.ok) continue;
          plan = a.plan;
          stops.push({ kind: 'goal', body: s.id, t: plan.epoch + top, altitude: on.ra - radius(s.id), vInf: null, after: alt(s.id, on), pass: null, chosen: false, burns: [{ kind: 'goal', index: a.index, t: ignition(plan, a.index), dv, planned: 0 }] });
          break;
        }
        if (!lasts.ok) ({ on, lasts } = left(plan, from));
      }
      const a = done({ ok: ask.only || lasts.hits === null, stops, totals: totals(), orbit: on && alt(s.id, on), lasts, hits: lasts.hits, crosses: lasts.crosses, message: lasts.hits === null || ask.only ? '' : wont(lasts) });
      return a.ok && lasts.hits !== null ? { ...a, message: `${a.message}. Left as it is, the ship runs into ${name(lasts.hits)} after ${lasts.days.toFixed(0)} days` } : a;
    };
    // (Nothing to do after the last pass.)
    if (!f.last) return asIs();
    const { last } = f;
    const R = radius(last.body);

    host.post({ type: 'progress', id: m.id, done: guess - 1, total: guess, label: `the orbit about ${name(last.body)}`, moons: { stops, days: (last.t - ask.t) / DAY, dv: sum(stops), tour, tours } });
    await host.pause();

    let peri = last.t;
    let asked: Altitudes;
    let base = plan;
    if (goal.kind === 'moon') asked = { periapsis: goal.rp - R, apoapsis: (last.ra ?? goal.ra) - R };
    else if (goal.kind === 'planet') {
      let ends = '';
      const read = (p: MissionPlan, until: number) => {
        let z: ReturnType<StateBefore>;
        // (It can run into a moon on the way.)
        try { z = host.stateBefore(p, p.burns.length, until); } catch (e) { ends = `after the last pass ${(e as Error).message}`; return null; }
        const q = about(z.y, z.t, s.central);
        const c = conicOf(s, q.r, q.v);
        return c && { t: z.t, c };
      };
      const from = read(plan, peri - plan.epoch - 600);
      if (!from) return done({ message: ends || 'the orbit after the last pass is not closed' });
      const { c } = from;
      const end = planetEnd(s, c, goal);
      if (!end) return done({ message: `no orbit so low about ${name(s.id)} keeps clear of its moons` });
      asked = { periapsis: c.rp - R, apoapsis: end.ra - R };
      let ra = c.ra;
      if (Math.abs(end.rp - c.rp) > 1e6 || (goal.rp !== null && Math.abs(end.rp - c.rp) > 1e3)) {
        // The lowest point first, from the highest one before: a burn along the motion there. (One revolution later when that has gone by.)
        const free = plan.burns[plan.burns.length - 1];
        const P = (2 * Math.PI) / c.n;
        let top = from.t - (meanAt(c.e, c.nu) + Math.PI) / c.n - plan.epoch;
        while (top < Math.max(free ? free.start + free.duration : 0, f.rows[f.rows.length - 1].t - plan.epoch) + 6 * 3600) top += P;
        const at = (dv: number) => {
          const a = addNode(plan, { t: top, dv: [dv, 0, 0], frame: { kind: 'orbital', body: s.id }, engine: 0 });
          const g = read(a.plan, top + 0.4 * P);
          return g && { ...a, ...g };
        };
        const want = (r: number) => Math.sqrt((2 * s.mu * r) / (c.ra * (c.ra + r)));
        let dv = want(end.rp) - want(c.rp);
        let z = at(dv);
        for (let k = 0; z && k < 6 && Math.abs(z.c.rp - end.rp) > (goal.rp === null ? 1e6 : 1e3); k++) {
          dv += want(end.rp) - want(Math.min(z.c.rp, z.c.ra));
          z = at(dv);
        }
        if (!z) return done({ message: ends || 'the orbit after the burn at its highest point is not closed' });
        const M = meanAt(z.c.e, z.c.nu);
        base = z.plan;
        peri = z.t + ((((-M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))) / z.c.n;
        ra = z.c.ra;
        asked = { ...asked, periapsis: z.c.rp - R };
        stops.push({ kind: 'goal', body: s.id, t: plan.epoch + top, altitude: c.ra - R, vInf: null, after: alt(s.id, z.c), pass: null, chosen: false, burns: [{ kind: 'goal', index: z.index, t: ignition(base, z.index), dv: Math.abs(dv), planned: 0 }] });
        plan = base;
      }
      if (ra <= end.ra + 2e6) {
        // Nothing to lower.
        const lasts = lasting(s, last.body, plan, peri - plan.epoch);
        if (lasts.ok) return done({ ok: true, plan: { ...plan, duration: Math.max(plan.duration, peri - plan.epoch + LASTING * DAY) }, stops, totals: totals(), days: (peri - ask.t) / DAY, orbit: { periapsis: asked.periapsis, apoapsis: ra - R }, lasts, crosses: lasts.crosses, message: '' });
        asked = { ...asked, apoapsis: 0.99 * (ra - R) };
      }
    } else return asIs();

    let message = '';
    // (About a planet, on an orbit that crosses its moons', another size is another date with them.)
    const tries = goal.kind === 'moon' ? LOWER : [1, 0.98, 0.96, 0.93, 0.9, 0.85];
    let best: { a: Extract<FromPlanner, { type: 'capture' }>; lasts: ReturnType<typeof lasting>; o: Altitudes } | null = null;
    for (const share of tries) {
      await host.pause();
      const o = { periapsis: asked.periapsis, apoapsis: Math.max(asked.periapsis, share * asked.apoapsis) };
      const a = await host.capture({ type: 'capture', plan: base, missionId: m.missionId, body: last.body, tPeri: peri, ...o });
      if (!a.ok || !a.plan) { message ||= a.message; if (a.has !== null) break; continue; }
      const b = a.plan.burns[a.index];
      const lasts = lasting(s, last.body, a.plan, b.start + b.duration);
      if (!best || lasts.ok || lasts.days > best.lasts.days) best = { a, lasts, o };
      if (lasts.ok) break;
    }
    if (!best) return done({ message });
    const { a, lasts, o } = best;
    plan = a.plan!;
    const x = nodesOf(plan)[a.index];
    const goalBurn = { kind: 'goal' as const, index: a.index, t: ignition(plan, a.index), dv: dvMagnitude(x.node.dv), planned: m.capture.tour.goalDv };
    if (goal.kind === 'moon') { const z = stops[stops.length - 1]; z.kind = 'goal'; z.burns.push(goalBurn); }
    else stops.push({ kind: 'goal', body: s.id, t: peri, altitude: a.orbit?.periapsis ?? asked.periapsis, vInf: null, pass: null, chosen: false, after: a.orbit && { periapsis: a.orbit.periapsis, apoapsis: a.orbit.apoapsis }, burns: [goalBurn] });
    return done({
      ok: lasts.ok, plan, stops, totals: totals(), days: (peri - ask.t) / DAY, lasts, hits: lasts.hits, crosses: lasts.crosses,
      orbit: a.orbit && { periapsis: a.orbit.periapsis, apoapsis: a.orbit.apoapsis }, instead: goal.kind === 'moon' ? (Math.abs(o.apoapsis - (goal.ra - R)) > 1e3 ? { periapsis: goal.rp - R, apoapsis: goal.ra - R } : null) : o.apoapsis === asked.apoapsis ? null : asked,
      message: lasts.ok ? '' : wont(lasts),
    });
  }

  return { search, next, fly };
}
