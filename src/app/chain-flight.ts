/**
 * "Use this chain" (Flyby chain tab, #161) as a run of planner jobs: the departure burn, the corrector per leg (with a
 * correction burn after each flyby), the separation after the departure and the capture burn, on a working copy of the
 * plan. The page (planner-ui.ts useChain) and the tests fly chains through this one path. No DOM; the steps are chain-apply.ts's.
 */
import type { Aim } from './aims';
import { withAim } from './aims';
import { arrivalOrbit, type CaptureOrbit } from './capture-orbit';
import { chainLegSteps, declinationDeg, legSpecs } from './chain-apply';
import { lowestPass } from './lowest-pass';
import { findSite, geocentricLatitudeDeg, planAscent, simulationStartOffset, vehicleStages, type MissionPlan } from './mission-layer';
import { launchOf, missionById, siteRemoved, withLaunch, withLaunchRule } from './missions';
import { addSeparation, dvMagnitude, firstStage, G0, nodesOf, stageAt, stageCutoffMass } from './nodes';
import { BODIES, BODY_DATA } from './physics';
import { memberOf, systemOf, type ChainResult, type LegSpec } from './planning-layer';
import type { FromPlanner, ToPlanner } from './protocol';
import { DAY } from './time';
import { stagePlan, stageRows } from './vehicle';
import { defaultInclination, flownTolerance, launchOpportunities } from './transfer';

export interface ChainToFly {
  /** What it goes around (default: the body everything goes around). */
  central?: string;
  seq: string[];
  times: number[];
  result: ChainResult;
  sides: number[];
  capture: CaptureOrbit | null;
}

type Job<T extends string> = Omit<Extract<ToPlanner, { type: T }>, 'id'>;
type Answer<T extends string> = Extract<FromPlanner, { type: T }>;
/** The planner's jobs over an ephemeris span: null when canceled; an error rejects. */
export interface ChainJobs {
  departure(job: Job<'departure'>, ta: number, tb: number): Promise<Answer<'departure'> | null>;
  correct(job: Job<'correct'>, ta: number, tb: number): Promise<Answer<'correct'> | null>;
  split(job: Job<'split'>, ta: number, tb: number): Promise<Answer<'split'> | null>;
  leg(job: Job<'leg'>, ta: number, tb: number): Promise<Answer<'leg'> | null>;
  capture(job: Job<'capture'>, ta: number, tb: number): Promise<Answer<'capture'> | null>;
}

/** A burn put in the plan. */
export interface ChainBurn {
  index: number;
  dv: number;
  /** Stage that fires it (vehicle.ts stageRows). */
  stage: number;
}

export interface Shortage {
  /** The departure, or what comes after it: the corrections and the capture. */
  part: 'departure' | 'after';
  needs: number;
  has: number;
  /** The stage. */
  stage: number;
  /**
   * The departure: the stage above, which could finish it, what it has, what the chain's own burns after it take, and how
   * long its engine would take to finish, s. After a departure in two parts: that stage's own share of it, in `needs` too,
   * and the stage that burned out before it.
   */
  next?: { stage: number; has: number; after: number; length: number };
  finished?: { dv: number; stage: number; has: number };
}

/** A capture, as it is known before the flight: the speed far away it comes with, m/s, the burn were it done at once, and the radius of the body's sphere of influence, m. */
export interface CaptureNeed { body: string; vInf: number; orbit: CaptureOrbit; dv: number; soi: number }

export interface ChainRow {
  leg: number | 'capture';
  from: string;
  body: string;
  ok: boolean;
  /** Why it failed (plain text; distances as altitudes at `body`). */
  error?: string;
  /** The pass as the replay flies it, and the altitude asked. */
  pass?: { altitude: number; t: number; impact: boolean };
  asked?: number;
  /** Null: no burn needed. */
  burn?: ChainBurn | null;
  /** The rest of a departure in two parts, by the next stage, and how long it burns, s. */
  finish?: ChainBurn & { duration: number };
  /** The part of the flight there is too little delta-v for: what it takes and what the stage that flies it has, m/s. */
  short?: Shortage;
  /** There is propellant for the capture, but the engine takes too long over it. */
  weak?: boolean;
  /** `higher`: the arrival was aimed so much higher than the periapsis asked for (less than 0: lower), m, for the orbit to come back to that. `pass`: the closest approach as the burn leaves it, m altitude. */
  capture?: { duration: number; orbit: CaptureOrbit & { flown: boolean }; asked: CaptureOrbit; strays: boolean; higher: number; pass: number | null };
  /** A capture whose orbit comes back too low, or into the body, wherever it arrives. */
  low?: boolean;
}

export interface ChainFlight {
  state: 'running' | 'done' | 'failed' | 'canceled';
  rows: ChainRow[];
  /** The plan with the legs that worked. */
  plan: MissionPlan;
  /** Legs in it. */
  applied: number;
  legs: number;
  /** The departure burn. */
  first: number | null;
  aims: readonly Aim[];
  /** What the chain takes, m/s: its departure and the burns after it; and the capture that is the last of those. */
  needs: { departure: number; after: number; capture?: CaptureNeed };
  /** What is being worked out, while running. */
  doing: string;
}

export interface ChainHost {
  missionId: string;
  /** The flight has begun: the launch stays. */
  begun: boolean;
  /** The plan within the mission's limits, and why it would not be valid. */
  within(plan: MissionPlan): MissionPlan;
  refusal(plan: MissionPlan): string | null;
}

const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

/** Time in orbit before a departure, at the least, s: stages with nothing left are dropped in it. */
export const FIRST_COAST = 50;

/** What the stage that fires burn i has for it, m/s. */
function dvLeft(plan: MissionPlan, i: number): number {
  const x = nodesOf(plan)[i];
  return vehicleStages(plan)[x.stage].engines[0].isp * G0 * Math.log(x.m0 / stageCutoffMass(plan, i));
}

/** This part of a departure is not worth starting on a stage. */
const NEXT_TO_NOTHING = 0.1;

/**
 * The plan with the stage that is to fly a departure of `dv` on top: one that reached orbit with too little left for it is
 * dropped there, when a stage above it, short of the spacecraft, has enough (Ariane 5's core arrives nearly empty). So is
 * one with next to nothing left under a spacecraft that has enough for all of it, with `after`: a first burn of a few
 * seconds on the old stage is no help (Falcon 9 under the 23 t kick stage has some 100 m/s).
 */
export function departureStage(plan: MissionPlan, dv: number, after = 0): MissionPlan {
  const k = firstStage(plan);
  const stages = stagePlan(plan, planAscent(plan, BODY_DATA));
  const last = stages.length - 1;
  if (plan.separations?.length || plan.burns.length || k >= last || stages[k].dvLeft >= dv) return plan;
  let to = k + 1;
  while (to < last && stages[to].dvLeft < dv) to++;
  if (to >= last && !(stages.slice(k, last).reduce((s, q) => s + q.dvLeft, 0) < NEXT_TO_NOTHING * dv && stages[last].dvLeft >= dv + after)) return plan;
  return dropTo(plan, k, to);
}

/** With stages k to `to` - 1 dropped in orbit. */
function dropTo(plan: MissionPlan, k: number, to: number): MissionPlan {
  let p = plan;
  for (let q = k; q < to; q++) {
    const a = addSeparation(p, simulationStartOffset(plan.start) + 10 * (q - k + 1));
    if ('error' in a) return plan;
    p = a.plan;
  }
  return p;
}

/** Longest burn that finishes a departure, s, were it all done at once: by then the ship is far from the planet, where a burn does little. */
const LONGEST_FINISH = 3600;

/** How the stage above k would finish a departure of `dv` that takes all k has, before the chain's burns of `after`: what is asked of it. Null: k is the last. */
export function finishing(plan: MissionPlan, k: number, dv: number, after: number): { stage: number; has: number; rest: number; length: number; ok: boolean } | null {
  const rows = stageRows(plan);
  if (k >= rows.length - 1) return null;
  const stages = stagePlan(plan, planAscent(plan, BODY_DATA));
  const stage = k + 1;
  const { isp, thrust, wetMass, above } = rows[stage];
  const rest = dv - stages[k].dvLeft;
  const has = stages[stage].dvLeft;
  const length = (((wetMass + above) * isp * G0) / thrust) * (1 - Math.exp(-rest / (isp * G0)));
  return { stage, has, rest, length, ok: length <= LONGEST_FINISH && has >= rest + (stage === rows.length - 1 ? after : 0) };
}

/** departureStage; and where no one stage has enough, with the first on top of which that and the next have, together. */
export function departurePlan(plan: MissionPlan, dv: number, after: number): MissionPlan {
  const one = departureStage(plan, dv, after);
  const k = firstStage(plan);
  const stages = stagePlan(plan, planAscent(plan, BODY_DATA));
  if (one !== plan || plan.separations?.length || plan.burns.length || stages[k].dvLeft >= dv) return one;
  for (let to = k; to < stages.length - 1; to++) if (finishing(plan, to, dv, after)?.ok) return dropTo(plan, k, to);
  return plan;
}

/** Where a second way is tried when the first found no correction at all, days (ticks of the system) after the flyby. */
const FEW_DAYS = [{ days: 0 }, { days: 90 }];

/** Room a capture keeps over the lowest safe altitude, m, and how often its arrival is aimed again at most. */
const SAFE_ROOM = 5e3;
const MOST_TRIES = 6;

/** A way of flying the chain so far. */
interface Way {
  plan: MissionPlan;
  rows: ChainRow[];
  aims: readonly Aim[];
  /** The last pass, s TDB. */
  prev: number;
  /** The chain as it is being flown: the dates of the passes so far, and the best ones from there on, with their legs. */
  times: number[];
  legs: LegSpec[];
  /** What the legs after the first took, and with what the rest should take, m/s. */
  spent: number;
  total: number;
  /** The way it came to the last pass from, and when it burned after the pass before, days (null: not at all): to fly that leg again. */
  before?: { way: Way; days: number | null };
}

/** Fly `chain` on a copy of `start`. A leg that fails ends it; the legs before it are kept. */
export async function flyChain(chain: ChainToFly, start: MissionPlan, host: ChainHost, jobs: ChainJobs, show: (f: ChainFlight) => void): Promise<ChainFlight> {
  const f: ChainFlight = { state: 'running', rows: [], plan: start, applied: 0, legs: chain.seq.length - 1, first: null, aims: [], needs: { departure: chain.result.departureDv, after: chain.result.totalDv - chain.result.departureDv }, doing: '' };
  const { missionId } = host;
  const system = systemOf(BODY_DATA, chain.central);
  const { tick } = system;
  if (chain.capture) {
    const body = chain.seq[chain.seq.length - 1];
    f.needs.capture = { body, vInf: chain.result.arrivalVInf, orbit: chain.capture, dv: chain.result.arrivalDv, soi: memberOf(system, body)?.soi ?? Infinity };
  }
  const tDep = chain.times[0];
  const end = (state: ChainFlight['state']) => { f.state = state; return f; };
  const doing = (what: string) => { f.doing = what; show(f); };
  const failed = (leg: ChainRow['leg'], body: string, from: string, error: string, more: Partial<ChainRow> = {}) => { f.rows.push({ leg, from, body, ok: false, error, ...more }); return end('failed'); };
  const run = <T>(p: () => Promise<T | null>): Promise<T | null | Error> => p().catch((e: Error) => e);
  const steps = chainLegSteps(chain.seq, chain.times, chain.result, chain.sides, chain.capture?.periapsis);
  if ('error' in steps) throw new Error(`This chain cannot be used: ${steps.error}.`);
  const s1 = steps[0];
  doing('leg 1, departure burn');

  // Leg 1: launch (proposed opportunity) and departure burn.
  const vInf = chain.result.departureVInf;
  const l = launchOf(start);
  let plan0 = start;
  if (l && chain.seq[0] === 'earth' && !host.begun) {
    const site = findSite(l.site);
    if (!site) return failed(1, s1.body, s1.from, siteRemoved(l.site));
    const inc = defaultInclination(geocentricLatitudeDeg(site), declinationDeg(vInf));
    const op = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep + DAY).filter((o) => o.allowed && o.t < tDep - 3 * 3600).at(-1);
    if (!op) return failed(1, s1.body, s1.from, `no allowed launch from ${site.name} reaches a ${inc.toFixed(1)}° plane containing this departure.`);
    plan0 = withLaunchRule(missionById(missionId), withLaunch(start, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
  }
  // The burns at its flybys; that a capture falls short is told once the ship is there.
  const flybys = chain.result.flybys.reduce((s, q) => s + q.periapsisDv, 0);
  plan0 = departurePlan(plan0, chain.result.departureDv, flybys);
  const dep = await run(() => jobs.departure({ type: 'departure', plan: plan0, departure: chain.seq[0], vInf: [vInf[0], vInf[1], vInf[2]], tDep, tArr: chain.times[1] }, plan0.epoch, chain.times[1] + 30 * DAY));
  if (dep === null) return end('canceled');
  if (dep instanceof Error) return failed(1, s1.body, s1.from, `departure burn: ${dep.message}`);
  let work = host.within(dep.plan);
  const why0 = host.refusal(work);
  const node0 = nodesOf(work)[dep.index];
  if (why0) return failed(1, s1.body, s1.from, `departure burn: the plan would not be valid (${why0}).`);
  // Too much for the stage that starts it: it burns out, and the next one finishes, if that has enough for the rest too.
  /** A departure of `dv` in the plan `p` that is too much for its stage: how it falls short, and whether two stages may do. */
  const shared = (p: MissionPlan, dv: number) => {
    const rest = finishing(plan0, node0.stage, dv, flybys);
    const last = rest !== null && rest.stage === (p.lowerStages?.length ?? 0);
    const short: Shortage = { part: 'departure', needs: dv, has: dvLeft(p, dep.index), stage: node0.stage, ...(rest ? { next: { stage: rest.stage, has: rest.has, after: last ? flybys : 0, length: rest.length } } : {}) };
    return { short, may: rest?.ok ?? false };
  };
  /** The plan a departure shared by two stages was worked out from (null: one stage flies it). */
  let whole: MissionPlan | null = null;
  const split = (p: MissionPlan, altitude = s1.altitude) => { whole = p; return run(() => jobs.split({ type: 'split', plan: p, missionId, burn: dep.index, leave: [vInf[0], vInf[1], vInf[2]], target: { body: s1.body, altitude, theta: s1.theta, tArr: s1.tArr }, vInf: s1.vInf, nextStop: steps[1]?.tArr ?? null }, p.epoch, later(p, s1.tArr))); };
  const later = (p: MissionPlan, t: number) => Math.max(p.epoch + p.duration, t + 30 * DAY);
  /** How a departure that one stage cannot complete falls short, once that is known. */
  let lacks = node0.short ? shared(work, dep.dv) : null;
  if (lacks && !lacks.may) return failed(1, s1.body, s1.from, 'not enough propellant for the departure.', { short: lacks.short });
  /** The departure's last burn. */
  let left = dep.index;
  let finished: Shortage['finished'];
  /** What the burns after the departure take: those in the plan on stage k, and one more that takes `dv`, of which there is `has`. */
  const after = (work: MissionPlan, dv: number, has: number, k: number): Shortage => {
    const spent = nodesOf(work).filter((x, i) => i > left && x.stage === k).reduce((sum, x) => sum + dvMagnitude(x.node.dv), 0);
    const own = finished && nodesOf(work)[left].stage === k ? finished : undefined;
    return { part: 'after', needs: spent + dv + (own?.dv ?? 0), has: spent + has + (own?.dv ?? 0), stage: k, ...(own ? { finished: own } : {}) };
  };
  f.first = dep.index;
  const limit = missionById(missionId)?.def?.maxDuration;
  const latest = limit !== undefined ? work.epoch + limit - 2 * DAY : undefined;

  // Leg 1, corrected.
  doing(`leg 1 of ${steps.length}, correcting toward ${name(s1.body)}`);
  const target = { body: s1.body, altitude: s1.altitude, theta: s1.theta, tArr: s1.tArr };
  let r: Answer<'correct'> | Answer<'split'> | null | Error = lacks ? await split(work) : await run(() => jobs.correct({ type: 'correct', plan: work, missionId, burn: dep.index, target }, work.epoch, later(work, s1.tArr)));
  if (r && 'type' in r && r.type === 'correct' && r.ok && r.plan) {
    // (Enough for the departure as it was, but not as corrected.)
    const x = nodesOf(r.plan)[dep.index];
    const s2 = x.short ? shared(r.plan, dvMagnitude(x.node.dv)) : null;
    if (s2?.may) { lacks = s2; r = await split(r.plan); }
  }
  if (r === null) return end('canceled');
  if (r instanceof Error) return failed(1, s1.body, s1.from, r.message, lacks ? { short: lacks.short } : {});
  const next1 = r.ok && r.plan ? host.within(r.plan) : null;
  const why1 = next1 ? host.refusal(next1) : null;
  if (r.type === 'split') {
    // As flown, the finish takes more than what was missing: is there still enough for the rest?
    const [p1, p2] = r.parts ?? [];
    const { short } = lacks!;
    const enough = p2 && p2.has >= p2.dv + short.next!.after;
    if (!r.ok || !enough) return failed(1, s1.body, s1.from, r.ok ? 'not enough propellant for the departure.' : `${r.message}.`, { short: p2 ? { ...short, needs: p1.dv + p2.dv, next: { ...short.next!, length: p2.duration } } : short });
  }
  if (!next1 || !r.measured || why1) return failed(1, s1.body, s1.from, !r.ok ? (dep.warning ? `${r.message}. ${dep.warning}` : r.message) : why1 ? `the plan would not be valid (${why1})` : `the replay shows no approach to ${name(s1.body)}`);
  const at = r.type === 'split' ? r.parts![0].index : dep.index;
  const info = nodesOf(next1)[at];
  if (info.short) return failed(1, s1.body, s1.from, 'not enough propellant for the departure.', { short: shared(next1, dvMagnitude(info.node.dv)).short });
  work = next1;
  const row: ChainRow = { leg: 1, from: s1.from, body: s1.body, ok: r.onTarget, pass: { altitude: r.measured.altitude, t: r.measured.t, impact: r.measured.impact }, asked: s1.altitude, burn: { index: at, dv: dvMagnitude(info.node.dv), stage: info.stage } };
  if (r.type === 'split') {
    const [p1, p2] = r.parts!;
    row.finish = { index: p2.index, dv: p2.dv, stage: nodesOf(next1)[p2.index].stage, duration: p2.duration };
    left = p2.index;
    finished = { dv: p2.dv, stage: info.stage, has: p1.has };
  }
  f.rows.push(row);
  if (!r.onTarget) {
    row.error = 'not on target';
    return end('failed');
  }
  /** Without the lower stage that flew the departure's end: dropped a day after it, so the spacecraft's own small engine fires what follows. */
  const dropped = (p: MissionPlan): MissionPlan => {
    if (nodesOf(p)[left].stage >= (p.lowerStages?.length ?? 0)) return p;
    const db = p.burns[left];
    const sep = addSeparation(p, db.start + db.duration + Math.min(DAY, 0.1 * (s1.tArr - p.epoch - db.start)));
    return 'error' in sep || host.refusal(sep.plan) ? p : sep.plan;
  };
  work = dropped(work);

  // The legs after it. How a leg is best flown depends on those that follow, down to hours that only their flight shows:
  // where two ways are close, both are flown on, and the better one is told by what the next leg really takes.
  const met = (times: readonly number[], k: number, t: number) => times.map((q, i) => (i === k ? t : q));
  let ways: Way[] = [{
    plan: work, rows: f.rows, aims: withAim(f.aims, { body: s1.body, altitude: s1.altitude, theta: r.side, t: r.measured.t }), prev: r.measured.t,
    times: met(chain.times, 1, r.measured.t), legs: legSpecs(chain.result), spent: 0, total: 0,
  }];
  /** The report is about the first of them. */
  const keep = () => { const [w] = ways; Object.assign(f, { plan: w.plan, rows: w.rows, aims: w.aims, applied: w.rows.filter((x) => x.ok && x.leg !== 'capture').length }); };
  keep();
  const arrival = arrivalOrbit(chain.seq[chain.seq.length - 1], chain.capture);
  const all = chain.times[chain.times.length - 1] + 60 * DAY;
  for (const [i, s] of steps.entries()) {
    if (i === 0) continue;
    doing(`leg ${s.leg} of ${steps.length}, correcting toward ${name(s.body)}`);
    const on: Way[] = [];
    /** Why it failed; of several ways, for the one that would take the least. */
    let first: { why: string; more: Partial<ChainRow>; way: Way; needs: number } | null = null;
    const fell = (way: Way, why: string, more: Partial<ChainRow> = {}, needs = Infinity) => { if (!first || needs < first.needs) first = { why, more, way, needs }; };
    let near: Extract<ToPlanner, { type: 'leg' }>['near'] = null;
    for (const w of ways) {
      const a = await run<Answer<'leg'>>(() => jobs.leg({ type: 'leg', plan: w.plan, missionId, altitude: w.rows[i - 1].pass!.altitude, arrival: steps[steps.length - 1].altitude, near, chain: { central: chain.central, seq: chain.seq, times: w.times, legs: w.legs, at: i, latest }, arrivalOrbit: arrival }, w.plan.epoch, Math.max(w.plan.epoch + w.plan.duration, all)));
      if (a === null) return end('canceled');
      if (a instanceof Error) { fell(w, a.message); continue; }
      if (!a.ok) { if (a.burn) fell(w, `${a.message}.`, { short: after(w.plan, a.burn.dv, a.burn.has, stageAt(w.plan, w.prev - w.plan.epoch)) }, w.spent + a.burn.dv); else fell(w, a.message); }
      for (const o of a.options) {
        const plan = host.within(o.plan);
        const why = host.refusal(plan);
        if (why) { fell(w, `the plan would not be valid (${why})`); continue; }
        const { altitude, t, impact } = o.measured;
        const spent = w.spent + (o.burn?.dv ?? 0);
        on.push({
          before: { way: w, days: o.days }, plan, prev: t, times: met(o.rest.times, i + 1, t), legs: o.rest.legs, spent, total: spent + o.after, aims: withAim(w.aims, { body: s.body, altitude: o.asked, theta: o.side, t }),
          rows: [...w.rows, { leg: s.leg, from: s.from, body: s.body, ok: true, pass: { altitude, t, impact }, asked: o.asked, burn: o.burn && { index: o.burn.index, dv: o.burn.dv, stage: nodesOf(plan)[o.burn.index].stage } }],
        });
      }
      // (When to burn is much the same for the second one.)
      const solved = a.tried.filter((q) => q.dv !== null).map((q) => ({ days: q.days, dv: q.burn }));
      const best = solved.filter((q) => a.options.some((o) => o.days !== null && Math.abs(o.days - q.days) < 0.1));
      near = best.length ? best : solved.length ? solved : FEW_DAYS;
    }
    if (!on.length) {
      const { why, more, way } = first!;
      ways = [way];
      keep();
      return failed(s.leg, s.body, s.from, why, more);
    }
    // The best as far as can be told, and the cheapest so far that gets there at another time.
    on.sort((a, b) => a.total - b.total);
    const other = on.filter((w) => Math.abs(w.prev - on[0].prev) > tick / 72 && w.spent < on[0].spent + 1).sort((a, b) => a.spent - b.spent)[0];
    ways = other ? [on[0], other] : [on[0]];
    keep();
  }
  if (!chain.capture) return end('done');

  /** The last leg flown again, to pass its body at another altitude. */
  const arriveAt = async (w: Way, altitude: number): Promise<Way | null | Error> => {
    const s = steps[steps.length - 1];
    const lastRow = w.rows[w.rows.length - 1];
    if (!w.before) {
      // The departure itself; one shared by two stages is worked out again as a whole.
      const target = { body: s.body, altitude, theta: s.theta, tArr: s.tArr };
      const a = whole ? await split(whole, altitude) : await run(() => jobs.correct({ type: 'correct', plan: w.plan, missionId, burn: left, target }, w.plan.epoch, later(w.plan, s.tArr)));
      if (a === null || a instanceof Error) return a;
      const next = a.plan && host.within(a.plan);
      if (!next || !a.ok || !a.onTarget || !a.measured || host.refusal(next) || nodesOf(next).some((x) => x.short)) return new Error(a.message);
      const plan = a.type === 'split' ? dropped(next) : next;
      const dv = (k: number) => dvMagnitude(nodesOf(plan)[k].node.dv);
      const row: ChainRow = { ...lastRow, pass: { altitude: a.measured.altitude, t: a.measured.t, impact: a.measured.impact }, asked: altitude, burn: { ...lastRow.burn!, dv: dv(lastRow.burn!.index) } };
      if (lastRow.finish) row.finish = { ...lastRow.finish, dv: dv(lastRow.finish.index), ...(a.type === 'split' ? { duration: a.parts![1].duration } : {}) };
      return { ...w, plan, prev: a.measured.t, aims: withAim(w.aims, { body: s.body, altitude, theta: a.side, t: a.measured.t }), rows: [...w.rows.slice(0, -1), row] };
    }
    const { way: from, days } = w.before;
    const i = steps.length - 1;
    const a = await run<Answer<'leg'>>(() => jobs.leg({ type: 'leg', plan: from.plan, missionId, altitude: from.rows[i - 1].pass!.altitude, arrival: altitude, near: days === null ? FEW_DAYS : [{ days }], chain: { central: chain.central, seq: chain.seq, times: from.times, legs: from.legs, at: i, latest }, arrivalOrbit: arrival }, from.plan.epoch, Math.max(from.plan.epoch + from.plan.duration, all)));
    if (a === null || a instanceof Error) return a;
    for (const o of a.options) {
      const plan = host.within(o.plan);
      if (host.refusal(plan)) continue;
      const spent = from.spent + (o.burn?.dv ?? 0);
      const row: ChainRow = { ...lastRow, pass: { altitude: o.measured.altitude, t: o.measured.t, impact: o.measured.impact }, asked: o.asked, burn: o.burn && { index: o.burn.index, dv: o.burn.dv, stage: nodesOf(plan)[o.burn.index].stage } };
      return { ...w, plan, prev: o.measured.t, spent, aims: withAim(from.aims, { body: s.body, altitude: o.asked, theta: o.side, t: o.measured.t }), rows: [...from.rows, row] };
    }
    return new Error(a.message);
  };

  // The capture, on the flight just worked out. Without it the legs still make a plan.
  const orbit = chain.capture;
  const { body, from } = steps[steps.length - 1];
  doing(`the capture burn at ${name(body)}`);
  /** The burn at the end of each way, and the way that takes the least with it. */
  let best: { w: Way; c: Answer<'capture'>; needs: number } | null = null;
  let broke: Error | null = null;
  for (const w of ways) {
    const c = await run(() => jobs.capture({ type: 'capture', plan: w.plan, missionId, body, tPeri: w.prev, ...orbit }, w.plan.epoch, w.plan.epoch + w.plan.duration + 30 * DAY));
    if (c === null) return end('canceled');
    if (c instanceof Error) { broke ??= c; continue; }
    // (One that can be flown comes before one that cannot.)
    const needs = w.spent + c.dv + (c.plan && c.orbit && c.has === null ? 0 : 1e6);
    if (!best || needs < best.needs) best = { w, c, needs };
  }
  if (!best) return failed('capture', body, from, `${broke!.message}.`);
  // The orbit does not come back to the height it was captured at: a flattened planet turns a long burn's orbit otherwise than a
  // point would, and moons and the Sun pull at it all the way out and in. To raise it by the burn is dear, by the arrival next to
  // nothing: so that is aimed as much higher (or lower, as far as is safe) as the orbit comes back too low.
  const least = lowestPass(body);
  const goal = Math.max(orbit.periapsis, least + SAFE_ROOM);
  let aimed = orbit.periapsis;
  const lowest = (c: Answer<'capture'>) => Math.min(c.orbit!.periapsis, c.pass ?? Infinity);
  /** How far off, m; below what is safe counts most. */
  const off = (c: Answer<'capture'>) => Math.abs(c.orbit!.periapsis - goal) + (c.plan ? 0 : 1e12) + (lowest(c) < least ? 1e9 : 0);
  /** (One that ends in the body has an orbit too, down to its surface, and no plan.) */
  const flown = (c: Answer<'capture'>) => c.orbit !== null && c.orbit.flown && c.has === null;
  for (let k = 0, at = aimed, step = 0, c = best.c, was = NaN; k < MOST_TRIES && flown(c); k++) {
    if (off(c) <= 0.3 * flownTolerance(goal)) break;
    // (Where it meets the air or the ground is all that is known of an orbit that comes back that low: twice as far, then.)
    const lost = Math.abs(c.orbit!.periapsis - was) < 0.1 * step;
    was = c.orbit!.periapsis;
    const next = Math.max(lost ? at + 2 * step : at + goal - was, at + least + SAFE_ROOM - (c.pass ?? at), least + SAFE_ROOM);
    step = next - at;
    if (Math.abs(step) < 1e3) break;
    at = next;
    doing(`the capture burn at ${name(body)}, for an orbit that comes back to ${Math.round(goal / 1e3).toLocaleString('en-US')} km`);
    const w = await arriveAt(best.w, at);
    if (w === null) return end('canceled');
    if (w instanceof Error) break;
    const q = await run(() => jobs.capture({ type: 'capture', plan: w.plan, missionId, body, tPeri: w.prev, periapsis: at, apoapsis: orbit.apoapsis }, w.plan.epoch, w.plan.epoch + w.plan.duration + 30 * DAY));
    if (q === null) return end('canceled');
    if (q instanceof Error || !flown(q)) break;
    c = q;
    if (off(q) < off(best.c)) { best = { w, c: q, needs: w.spent + q.dv }; aimed = at; }
  }
  ways = [best.w];
  keep();
  const { c } = best;
  const { plan: base, prev } = best.w;
  const next = c.plan ? host.within(c.plan) : null;
  const why = next ? host.refusal(next) : c.message;
  if (c.has !== null) return failed('capture', body, from, `${c.message}.`, { short: after(base, c.dv, c.has, stageAt(base, prev - base.epoch)) });
  if (!next || !c.orbit || why) return failed('capture', body, from, `${why ?? 'no burn found'}.`, flown(c) && !c.plan ? { low: true } : c.plan || !Number.isFinite(c.duration) ? {} : { weak: true });
  if (flown(c) && lowest(c) < least) return failed('capture', body, from, `${c.orbit.periapsis < least ? 'the orbit comes back to' : 'the burn takes the ship down to'} ${Math.round(lowest(c) / 1e3).toLocaleString('en-US')} km, below the lowest safe altitude there, ${Math.round(least / 1e3).toLocaleString('en-US')} km.`, { low: true });
  f.plan = next;
  const strays = Math.abs(c.orbit.periapsis - orbit.periapsis) > flownTolerance(orbit.periapsis) || Math.abs(c.orbit.apoapsis - orbit.apoapsis) > 0.05 * orbit.apoapsis;
  f.rows.push({ leg: 'capture', from, body, ok: true, burn: { index: c.index, dv: c.dv, stage: nodesOf(next)[c.index].stage }, capture: { duration: c.duration, orbit: c.orbit, asked: orbit, strays, higher: aimed - orbit.periapsis, pass: c.pass } });
  return end('done');
}
