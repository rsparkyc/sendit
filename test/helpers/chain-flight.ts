/**
 * Reference solver for a flyby-chain flight (Earth -> flyby body -> target
 * flyby) on the Rust core, through exactly what the planner worker runs
 * (src/app/planner-core.ts). A tool for deriving campaign references, not
 * gameplay code; the 'flyby-chain-near-dates' strategy of campaign-solvers.ts (#51).
 *
 *  1. `chainGeometry`: the patched-conic chain (`chain` job) near given dates
 *     gives the departure asymptote, the intermediate pass (altitude from the
 *     powered-flyby radius, B-plane side from the required turn, the `sides` the chain job reports) and the
 *     arrival date;
 *  2. `solveChainFlight`, per launch site: the launch opportunity that puts
 *     the parking orbit in the asymptote's plane, the upper stage's departure
 *     burn (`departure`), the corrector on it toward that pass (`correct`);
 *     the upper stage separates; one spacecraft trim a few days after the
 *     pass, corrected toward the final pass;
 *  3. the plan flown by the scoring replay, the passes measured from its events.
 */
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan } from '../../src/app/mission-layer';
import { initialPlan, withLaunch, type MissionEntry } from '../../src/app/missions';
import { addNode, nodesOf } from '../../src/app/nodes';
import type { CoreEngine } from '../../src/app/core-engine';
import { plannerCore } from '../../src/app/planner-core';
import type { ChainResult } from '../../src/planning/flyby';
import type { StrategyParameters } from '../../src/mission/mission-solver';
import type { FromPlanner } from '../../src/app/protocol';
import { defaultInclination, launchOpportunities, measuredClosest } from '../../src/app/transfer';

const DAY = 86400;
export const iso = (t: number) => new Date(Date.UTC(2000, 0, 1, 12) + t * 1000).toISOString().slice(0, 16);

export interface ChainGeometry {
  seq: string[];
  times: number[];
  c3: number;
  vInf: number[];
  /** Intermediate pass: altitude (m) and B-plane side (deg, transfer.ts PassSide). */
  passAltitude: number;
  passTheta: number;
  passVInf: number;
  arrivalVInf: number;
}

export interface SiteFlight {
  site: string;
  /** campaign-solutions.json fields plus the scores gen-campaign-sites.py reads. */
  solution: { params: number[]; duration: number; rtol: number; burns: MissionPlan['burns']; separations: MissionPlan['separations']; dv: number; ascent: number; flight: number; time: number };
  plan: MissionPlan;
  launch: { t: number; azimuthDeg: number };
  departureDv: number;
  pass: { altitude: number; speed: number; t: number } | null;
  arrival: { altitude: number; speed: number; t: number } | null;
  trimDv: number;
  success: boolean;
  detail: string;
}

type Planner = ReturnType<typeof plannerCore>;

/**
 * What the chain searches behind the committed references minimized: the flybys' v-infinity changes in full, where a
 * chain's cost now is their periapsis burns (planning/flyby.ts). Kept, so that solving those missions again
 * (jupiter-saturn, venus-to-mercury) starts from the same dates. The new cost moves the dates, and with them par and
 * limits, so it belongs in a release.
 */
export function referenceChainCost(r: ChainResult): number {
  let changes = 0;
  let low = 0;
  for (const f of r.flybys) {
    changes += Math.abs(f.mismatch);
    if (!(f.rpPowered >= f.minRadius)) low += (10e3 * (f.minRadius - (Number.isFinite(f.rpPowered) ? f.rpPowered : 0))) / f.minRadius;
  }
  const total = r.departureDv + changes + r.arrivalDv;
  return r.ok && Number.isFinite(total) ? total + low : Infinity;
}

/**
 * The game's planner core, with its results collected. The small-burn seed (#172) is off: venus-to-mercury's
 * committed references were solved just before it, and with it the trim after Venus comes out different (up to
 * 140 m/s cheaper). Turning it on changes that mission's par and limits, so it belongs in a release.
 */
export function makePlanner(engine: CoreEngine) {
  const out: FromPlanner[] = [];
  const core = plannerCore(engine, (m) => out.push(m), { core: 0 }, { seedSmallBurns: false, chainCost: referenceChainCost });
  const take = <T extends FromPlanner['type']>(type: T) => {
    const m = out.filter((x) => x.type === type || x.type === 'error').at(-1);
    if (!m || m.type === 'error') throw new Error(m ? (m as { message: string }).message : `no ${type}`);
    return m as Extract<FromPlanner, { type: T }>;
  };
  return { core, take };
}

/** The chain optimised within ±windowDays of `times`. */
export function chainGeometry(p: { core: Planner; take: ReturnType<typeof makePlanner>['take'] }, seq: string[], times: number[], windowDays: number): ChainGeometry {
  p.core.chain({ type: 'chain', id: 1, seq, times, windowDays });
  const ch = p.take('chain');
  const r = ch.result;
  const fv = r.flybys[0];
  return {
    seq, times: ch.times, c3: r.c3, vInf: [...r.departureVInf],
    passAltitude: fv.rpPowered - fv.radius, passTheta: ch.sides[0], passVInf: fv.vInfInMag, arrivalVInf: r.arrivalVInf,
  };
}

/** Fly the chain from one site: departure by the upper stage, a spacecraft trim `trimAfterDays` after the pass. */
export async function solveChainFlight(p: ReturnType<typeof makePlanner>, engine: CoreEngine, m: MissionEntry, g: ChainGeometry, site: string, o: { parkingAltitude: number; arrivalAltitude: number; trimAfterDays: number }): Promise<SiteFlight> {
  const { core, take } = p;
  const [tDep, tPass, tArr] = g.times;
  const [, passBody, arrBody] = g.seq;
  const dla = (Math.asin(g.vInf[2] / Math.hypot(...g.vInf)) * 180) / Math.PI;
  // The lowest parking inclination with an allowed launch azimuth from this site (range safety).
  const inc0 = defaultInclination(geocentricLatitudeDeg(launchSite(site)), dla);
  let op: ReturnType<typeof launchOpportunities>[number] | undefined;
  for (let inc = inc0; inc <= 120 && !op; inc += 2) op = launchOpportunities(site, g.vInf, tDep, inc, tDep - 2 * DAY, tDep).filter((x) => x.allowed && x.t < tDep - 3 * 3600).at(-1);
  if (!op) throw new Error(`no allowed launch opportunity (inclination ${inc0.toFixed(1)} to 120)`);
  let plan: MissionPlan = withLaunch(initialPlan(m, WORLD_FINGERPRINT), { site, time: op.t, azimuthDeg: op.azimuthDeg, altitudeM: o.parkingAltitude });
  plan = { ...plan, data: WORLD_FINGERPRINT };
  core.departure({ type: 'departure', id: 2, plan, departure: 'earth', vInf: g.vInf, tDep, tArr: tPass });
  const dep = take('departure');
  if (dep.warning && /cannot complete|Not enough/.test(dep.warning)) throw new Error(dep.warning);
  await core.correct({ type: 'correct', id: 3, plan: dep.plan, missionId: 'sandbox', burn: dep.index, target: { body: passBody, altitude: g.passAltitude, theta: g.passTheta, tArr: tPass } });
  const cv = take('correct');
  if (!cv.ok || !cv.plan) throw new Error(`${passBody}: ${cv.message}`);
  plan = cv.plan;
  const b0 = plan.burns[dep.index];
  plan = { ...plan, separations: [{ time: b0.start + b0.duration + 600 }], duration: tArr + 20 * DAY - plan.epoch };
  // The trim, `trimAfterDays` after the pass; if the corrector fails from there, a few other days.
  let cm: Extract<FromPlanner, { type: 'correct' }> | null = null;
  for (const days of [o.trimAfterDays, 2, 10, 20, 3, 7]) {
    const added = addNode(plan, { t: cv.measured!.t + days * DAY - plan.epoch, dv: [0, 0, 1], frame: { kind: 'inertial' }, engine: 0 });
    await core.correct({ type: 'correct', id: 4, plan: added.plan, missionId: 'sandbox', burn: added.index, target: { body: arrBody, altitude: o.arrivalAltitude, theta: null, tArr } });
    cm = take('correct');
    if (cm.ok && cm.plan) break;
  }
  if (!cm?.ok || !cm.plan) throw new Error(`${arrBody}: ${cm?.message}`);
  plan = cm.plan;
  const rep = engine.replayFull(plan, m.id, m.def!, 1);
  const ev = rep.evaluation!;
  const nodes = nodesOf(plan);
  return {
    site, plan, launch: { t: op.t, azimuthDeg: op.azimuthDeg }, departureDv: dep.dv,
    solution: { params: [op.t, op.azimuthDeg, o.parkingAltitude], duration: plan.duration, rtol: plan.rtol, burns: plan.burns, separations: plan.separations, dv: ev.deltaV, ascent: ev.ascentDeltaV, flight: ev.flightDeltaV, time: ev.missionTime },
    pass: measuredClosest(rep.result.events, passBody), arrival: measuredClosest(rep.result.events, arrBody),
    trimDv: Math.hypot(...nodes[nodes.length - 1].node.dv),
    success: ev.success, detail: `${rep.result.outcome} ${rep.result.reason}: ${ev.objectives.map((x) => `${x.ok ? 'ok' : 'NO'} ${x.detail}`).join('; ')}`,
  };
}

/**
 * The 'flyby-chain-near-dates' strategy (mission-solver.ts): the chain optimized within `dateRange` of the given
 * dates, flown from `site` with the flyby the chain asks for and a spacecraft trim `trimAfter` it to a pass of the
 * target at `passAltitude`. The chain is the same for every site, so it is kept.
 */
const chains = new Map<string, { p: ReturnType<typeof makePlanner>; g: ChainGeometry }>();
export async function chainNearDates(engine: CoreEngine, m: MissionEntry, o: StrategyParameters<'flyby-chain-near-dates'>, site: string): Promise<MissionPlan> {
  const key = JSON.stringify([o.bodies, o.dates, o.dateRange]);
  let c = chains.get(key);
  if (!c) {
    const p = makePlanner(engine);
    c = { p, g: chainGeometry(p, [...o.bodies], [...o.dates], o.dateRange / DAY) };
    chains.set(key, c);
  }
  return (await solveChainFlight(c.p, engine, m, c.g, site, { parkingAltitude: o.parkingAltitude, arrivalAltitude: o.passAltitude, trimAfterDays: o.trimAfter / DAY })).plan;
}
