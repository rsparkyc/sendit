/** Fly a chain as "Use this chain" does (src/app/chain-flight.ts), with the planner's jobs run in this process, and measure what the scoring replay makes of it. */
import type { CaptureOrbit } from '../../src/app/capture-orbit';
import { arrivalOrbit } from '../../src/app/capture-orbit';
import { flyChain, type ChainFlight, type ChainJobs } from '../../src/app/chain-flight';
import type { CoreEngine } from '../../src/app/core-engine';
import { errorCount, planErrors, WORLD_FINGERPRINT, type MissionPlan, type Spacecraft } from '../../src/app/mission-layer';
import { initialPlan, missionById } from '../../src/app/missions';
import { dvMagnitude, nodesOf, setStages } from '../../src/app/nodes';
import { BODY_DATA } from '../../src/app/physics';
import type { ChainResult, LegSpec } from '../../src/app/planning-layer';
import { plannerCore, type PlannerOptions } from '../../src/app/planner-core';
import type { FromPlanner } from '../../src/app/protocol';
import { calendarToTdb } from '../../src/app/time';
import { measuredClosest } from '../../src/app/transfer';

const DAY = 86400;
export const day = (iso: string): number => {
  const [year, month, d] = iso.split('-').map(Number);
  return calendarToTdb({ year, month, day: d, hour: 0, minute: 0, second: 0 });
};

export interface ChainCase {
  name: string;
  seq: string[];
  dates: (string | number)[];
  legs?: LegSpec[];
  /** Search this many days around the dates. */
  search?: number;
  /** What the chain goes around (default: the Sun). */
  central?: string;
  /** Start a day before the departure in a circular orbit this high at the first stop, m, in a plane that has the departure's direction in it. */
  from?: number;
  capture?: CaptureOrbit | null;
  /** Integrator tolerance of the plan (default: the mission's). */
  rtol?: number;
  /** Lower stages, then the ship; none: the mission's. */
  stages: readonly Spacecraft[];
}

function orbitAt(id: string, altitude: number, to: ArrayLike<number>): MissionPlan['start'] {
  const b = BODY_DATA.find((q) => q.id === id)!;
  const r = b.referenceRadius + altitude;
  const v = Math.sqrt(b.gm / r);
  const [n, m] = [Math.hypot(to[0], to[1], to[2]), Math.hypot(to[0], to[1])];
  return { kind: 'state', center: id, state: [(to[0] / n) * r, (to[1] / n) * r, (to[2] / n) * r, (-to[1] / m) * v, (to[0] / m) * v, 0] };
}

export function chainRunner(engine: CoreEngine, missionId = 'sandbox', opts: PlannerOptions = {}, alter: (jobs: ChainJobs) => ChainJobs = (j) => j) {
  const out: FromPlanner[] = [];
  const core = plannerCore(engine, (m) => { if (m.type !== 'progress') out.push(m); }, { core: 0 }, opts);
  const take = <T extends FromPlanner['type']>(type: T) => {
    const m = out.pop();
    out.length = 0;
    if (m?.type !== type) throw new Error(m?.type === 'error' ? m.message : `no ${type}`);
    return m as Extract<FromPlanner, { type: T }>;
  };
  const jobs: ChainJobs = alter({
    departure: async (job) => { core.departure({ ...job, id: 1 }); return take('departure'); },
    correct: async (job) => { await core.correct({ ...job, id: 1 }); return take('correct'); },
    split: async (job) => { await core.split({ ...job, id: 1 }); return take('split'); },
    leg: async (job) => { await core.leg({ ...job, id: 1 }); return take('leg'); },
    capture: async (job) => { await core.capture({ ...job, id: 1 }); return take('capture'); },
  });
  const chainOf = (c: ChainCase): { times: number[]; result: ChainResult; sides: number[] } => {
    const orbit = arrivalOrbit(c.seq[c.seq.length - 1], c.capture ?? null);
    let times = c.dates.map((d) => (typeof d === 'number' ? d : day(d)));
    if (c.search) {
      core.chain({ type: 'chain', id: 1, central: c.central, seq: c.seq, times, windowDays: c.search, legs: c.legs, arrivalOrbit: orbit });
      ({ times } = take('chain'));
    }
    core.chain({ type: 'chain', id: 1, central: c.central, seq: c.seq, times, windowDays: null, legs: c.legs, arrivalOrbit: orbit });
    const r = take('chain');
    return { times: r.times, result: r.result, sides: r.sides };
  };
  const entry = missionById(missionId)!;
  const fresh = initialPlan(entry, WORLD_FINGERPRINT);
  const planOf = (stages: readonly Spacecraft[]): MissionPlan => (stages.length ? setStages(fresh, stages.length > 1 ? stages.slice(0, -1) : null, stages[stages.length - 1]) : fresh);
  const host = {
    missionId, begun: false,
    within: (p: MissionPlan) => (entry.def && p.duration > entry.def.maxDuration ? { ...p, duration: entry.def.maxDuration } : p),
    refusal: (p: MissionPlan) => { const e = planErrors(p); return errorCount(e) ? [...e.plan, ...[...e.burns.values()].flat(), ...[...e.separations.values()].flat()][0] ?? 'invalid' : null; },
  };
  return {
    chainOf,
    /** A capture burn alone, at the end of a plan. */
    capture: (job: Parameters<ChainJobs['capture']>[0]) => jobs.capture(job, 0, 0) as Promise<Extract<FromPlanner, { type: 'capture' }>>,
    async fly(c: ChainCase): Promise<{ f: ChainFlight; ch: ReturnType<typeof chainOf>; ms: number }> {
      const ch = chainOf(c);
      const t0 = performance.now();
      const own = planOf(c.stages);
      const plan = c.rtol === undefined ? own : { ...own, rtol: c.rtol };
      const f = await flyChain({ central: c.central, seq: c.seq, ...ch, capture: c.capture ?? null }, c.from === undefined ? plan : { ...plan, epoch: Math.round(ch.times[0] - DAY), start: orbitAt(c.seq[0], c.from, ch.result.departureVInf) }, host, jobs, () => undefined);
      return { f, ch, ms: performance.now() - t0 };
    },
    /** The finished plan in the scoring replay: each leg's closest approach, m altitude, and the burns' delta-v, m/s. */
    flown(f: ChainFlight) {
      const { result, evaluation } = engine.replayFull(f.plan, missionId, entry.def ?? null, 1);
      const passes = f.rows.filter((r) => r.pass).map((r) => measuredClosest(result.events.filter((e) => Math.abs(e.t - r.pass!.t) < 5 * DAY), r.body)?.altitude ?? NaN);
      return { result, evaluation, passes, burns: nodesOf(f.plan).map((n) => ({ dv: dvMagnitude(n.node.dv), stage: n.stage, m0: n.m0, m1: n.m1, duration: n.burn.duration })) };
    },
  };
}
