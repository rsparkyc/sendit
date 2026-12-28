/**
 * "Use this chain" (Flyby chain tab, #161) as a run of planner jobs: the departure burn, the corrector per leg (with a
 * correction burn after each flyby), the separation after the departure and the capture burn, on a working copy of the
 * plan. The page (planner-ui.ts useChain) and the tests fly chains through this one path. No DOM; the steps are chain-apply.ts's.
 */
import type { Aim } from './aims';
import { withAim } from './aims';
import type { CaptureOrbit } from './capture-orbit';
import { chainLegSteps, declinationDeg } from './chain-apply';
import { findSite, geocentricLatitudeDeg, planAscent, simulationStartOffset, vehicleStages, type MissionPlan } from './mission-layer';
import { launchOf, missionById, siteRemoved, withLaunch, withLaunchRule } from './missions';
import { addSeparation, dvMagnitude, firstStage, G0, nodesOf, stageAt, stageCutoffMass } from './nodes';
import { BODIES, BODY_DATA } from './physics';
import type { ChainResult } from './planning-layer';
import type { FromPlanner, ToPlanner } from './protocol';
import { DAY } from './time';
import { stagePlan } from './vehicle';
import { defaultInclination, flownTolerance, launchOpportunities } from './transfer';

export interface ChainToFly {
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
}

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
  /** The part of the flight there is too little delta-v for: what it takes and what the stage that flies it has, m/s. */
  short?: Shortage;
  capture?: { duration: number; orbit: CaptureOrbit & { flown: boolean }; asked: CaptureOrbit; strays: boolean };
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
  /** What the chain takes, m/s: its departure and the burns after it. */
  needs: { departure: number; after: number };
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

/**
 * The plan with the stage that is to fly a departure of `dv` on top: one that reached orbit with too little left for it is
 * dropped there, when a stage above it, short of the spacecraft, has enough (Ariane 5's core arrives nearly empty).
 */
export function departureStage(plan: MissionPlan, dv: number): MissionPlan {
  const k = firstStage(plan);
  const stages = stagePlan(plan, planAscent(plan, BODY_DATA));
  const last = stages.length - 1;
  if (plan.separations?.length || plan.burns.length || k >= last || stages[k].dvLeft >= dv) return plan;
  let to = k + 1;
  while (to < last && stages[to].dvLeft < dv) to++;
  if (to >= last) return plan;
  let p = plan;
  for (let q = k; q < to; q++) {
    const a = addSeparation(p, simulationStartOffset(plan.start) + 10 * (q - k + 1));
    if ('error' in a) return plan;
    p = a.plan;
  }
  return p;
}

/** Fly `chain` on a copy of `start`. A leg that fails ends it; the legs before it are kept. */
export async function flyChain(chain: ChainToFly, start: MissionPlan, host: ChainHost, jobs: ChainJobs, show: (f: ChainFlight) => void): Promise<ChainFlight> {
  const f: ChainFlight = { state: 'running', rows: [], plan: start, applied: 0, legs: chain.seq.length - 1, first: null, aims: [], needs: { departure: chain.result.departureDv, after: chain.result.totalDv - chain.result.departureDv }, doing: '' };
  const { missionId } = host;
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
  plan0 = departureStage(plan0, chain.result.departureDv);
  const dep = await run(() => jobs.departure({ type: 'departure', plan: plan0, departure: chain.seq[0], vInf: [vInf[0], vInf[1], vInf[2]], tDep, tArr: chain.times[1] }, plan0.epoch, chain.times[1] + 30 * DAY));
  if (dep === null) return end('canceled');
  if (dep instanceof Error) return failed(1, s1.body, s1.from, `departure burn: ${dep.message}`);
  let work = host.within(dep.plan);
  const why0 = host.refusal(work);
  const node0 = nodesOf(work)[dep.index];
  if (why0) return failed(1, s1.body, s1.from, `departure burn: the plan would not be valid (${why0}).`);
  if (node0.short) return failed(1, s1.body, s1.from, 'not enough propellant for the departure.', { short: { part: 'departure', needs: dep.dv, has: dvLeft(work, dep.index), stage: node0.stage } });
  /** What the burns after the departure take: those in the plan on stage k, and one more that takes `dv`, of which there is `has`. */
  const after = (dv: number, has: number, k: number): Shortage => {
    const spent = nodesOf(work).filter((x, i) => i > dep.index && x.stage === k).reduce((sum, x) => sum + dvMagnitude(x.node.dv), 0);
    return { part: 'after', needs: spent + dv, has: spent + has, stage: k };
  };
  f.first = dep.index;
  const later = (p: MissionPlan, t: number) => Math.max(p.epoch + p.duration, t + 30 * DAY);
  let prev = NaN;
  for (const [i, s] of steps.entries()) {
    doing(`leg ${s.leg} of ${steps.length}, correcting toward ${name(s.body)}`);
    const base = work;
    const target = { body: s.body, altitude: s.altitude, theta: s.theta, tArr: s.tArr };
    const r = await run<Answer<'correct'> | Answer<'leg'>>(() => i === 0
      ? jobs.correct({ type: 'correct', plan: base, missionId, burn: dep.index, target }, base.epoch, later(base, s.tArr))
      : jobs.leg({ type: 'leg', plan: base, missionId, tFlyby: prev, from: s.from, altitude: f.rows[i - 1].pass!.altitude, burnAtFlyby: s.burn, target, vInf: s.vInf, nextStop: steps[i + 1]?.tArr ?? null }, base.epoch, later(base, s.tArr)));
    if (r === null) return end('canceled');
    if (r instanceof Error) return failed(s.leg, s.body, s.from, r.message);
    const next = r.ok && r.plan ? host.within(r.plan) : null;
    const why = next ? host.refusal(next) : null;
    if (r.type === 'leg' && !r.ok && r.burn) return failed(s.leg, s.body, s.from, `${r.message}.`, { short: after(r.burn.dv, r.burn.has, stageAt(base, prev - base.epoch)) });
    if (!next || !r.measured || why) return failed(s.leg, s.body, s.from, !r.ok ? (i === 0 && dep.warning ? `${r.message}. ${dep.warning}` : r.message) : why ? `the plan would not be valid (${why})` : `the replay shows no approach to ${name(s.body)}`);
    const { altitude, t, impact } = r.measured;
    const at = r.type === 'correct' ? dep.index : r.burn?.index ?? null;
    const info = at !== null ? nodesOf(next)[at] : null;
    if (info?.short) return failed(s.leg, s.body, s.from, 'not enough propellant for the departure.', { short: { part: 'departure', needs: dvMagnitude(info.node.dv), has: dvLeft(next, at!), stage: info.stage } });
    work = next;
    const row: ChainRow = { leg: s.leg, from: s.from, body: s.body, ok: r.onTarget, pass: { altitude, t, impact }, asked: s.altitude, burn: info && { index: at!, dv: dvMagnitude(info.node.dv), stage: info.stage } };
    f.rows.push(row);
    if (!r.onTarget) {
      row.error = 'not on target';
      return end('failed');
    }
    if (i === 0 && info!.stage < (work.lowerStages?.length ?? 0)) {
      // Drop a lower stage a day after the departure, so the spacecraft's own small engine fires what follows.
      const db = work.burns[dep.index];
      const sep = addSeparation(work, db.start + db.duration + Math.min(DAY, 0.1 * (s.tArr - work.epoch - db.start)));
      if (!('error' in sep) && !host.refusal(sep.plan)) work = sep.plan;
    }
    f.aims = withAim(f.aims, { body: s.body, altitude: s.altitude, theta: r.side, t });
    prev = t;
    f.plan = work;
    f.applied = s.leg;
  }
  if (!chain.capture) return end('done');

  // The capture, on the flight just worked out. Without it the legs still make a plan.
  const orbit = chain.capture;
  const { body, from } = steps[steps.length - 1];
  doing(`the capture burn at ${name(body)}`);
  const base = work;
  const c = await run(() => jobs.capture({ type: 'capture', plan: base, missionId, body, tPeri: prev, ...orbit }, base.epoch, base.epoch + base.duration + 30 * DAY));
  if (c === null) return end('canceled');
  if (c instanceof Error) return failed('capture', body, from, `${c.message}.`);
  const next = c.plan ? host.within(c.plan) : null;
  const why = next ? host.refusal(next) : c.message;
  if (c.has !== null) return failed('capture', body, from, `${c.message}.`, { short: after(c.dv, c.has, stageAt(base, prev - base.epoch)) });
  if (!next || !c.orbit || why) return failed('capture', body, from, `${why ?? 'no burn found'}.`);
  f.plan = next;
  const strays = Math.abs(c.orbit.periapsis - orbit.periapsis) > flownTolerance(orbit.periapsis) || Math.abs(c.orbit.apoapsis - orbit.apoapsis) > 0.05 * orbit.apoapsis;
  f.rows.push({ leg: 'capture', from, body, ok: true, burn: { index: c.index, dv: c.dv, stage: nodesOf(next)[c.index].stage }, capture: { duration: c.duration, orbit: c.orbit, asked: orbit, strays } });
  return end('done');
}
