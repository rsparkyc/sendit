/**
 * Makes the shipped historical flights (src/mission/data/historical-plans.json) from their designs
 * (test/fixtures/historical-designs.json, solved without burn errors), so they fly their tours with the errors of this
 * physics model: finished flights, each burn with its seed (hash-seeds.ts). Run on demand (needs the Rust core module):
 *
 *   REPAIR_HISTORICAL=1 ONLY=messenger pnpm vitest run test/historical-repair.test.ts --silent=false
 *
 * MESSENGER and Parker keep every burn of the design (the launch, the deep-space manoeuvres,
 * the insertion) and gain small trajectory-correction trims, as the real missions flew: in each coast
 * after a spacecraft burn, before each encounter (flyby, the insertion's periapsis, Parker's last
 * perihelion), a few trims aimed so the actual flight is where the exact (designed) flight was at
 * the encounter (dispersion-repair.ts solveTrim: Jacobian from exact flights, residual from the actual
 * one). A coast with no encounter that ends at a burn gets trims aimed at that burn's start.
 *
 * The L1 station keeps its translunar injection and gains two trims on the 220 N thruster aimed at the
 * nominal insertion point; the insertion and the daily trims are then re-solved from the actual flight
 * (l1-solve-run.ts insertAndHold), as they were solved originally.
 */
import { decodePlan, encodePlan, type MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { catalogStages } from '../../src/mission/vehicles';
import { HISTORICAL_SPACECRAFT } from '../../src/mission/historical';
import type { CompleteMission } from '../../src/mission/objectives';
import { coreReplay, scIndex, stackAt } from './campaign-solver';
import { pseudoMission } from './historical-solver';
import { exact, posAt, solveTrim } from './dispersion-repair';
import { flownToEnd } from './hash-seeds';
import { insertAndHold } from './l1-solve-run';

const FS = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync: (u: URL, e: string) => string; writeFileSync: (u: URL, s: string) => void };
const DESIGNS = new URL('../fixtures/historical-designs.json', import.meta.url);
const OUT = new URL('../../src/mission/data/historical-plans.json', import.meta.url);
const flight = (p: MissionPlan): string => encodePlan(flownToEnd(p));
const HOUR = 3600;
const DAY = 86400;

interface Achieved { label: string; body: string; t: number; altitudeKm: number }
type Entry = { plan: string; digest: string; deltaV: number; totalDeltaV: number; achieved: Achieved[]; l1?: { arrival: number } };

const read = (u: URL): Record<string, Entry> => JSON.parse(fs.readFileSync(u, 'utf8'));

/** A design's plan, stamped with the current physics model. */
function restamped(e: Entry): MissionPlan {
  return { ...decodePlan(e.plan), model: PHYSICS_MODEL };
}

/** Periapsis of `body` in a replay nearest to t (within 20 days), or null. */
function nearest(events: readonly { kind: string; body: string; t: number; altitude: number }[], body: string, t: number) {
  let best: (typeof events)[number] | null = null;
  for (const ev of events) if (ev.kind === 'periapsis' && ev.body === body && Math.abs(ev.t - t) < 20 * DAY && (!best || Math.abs(ev.t - t) < Math.abs(best.t - t))) best = ev;
  return best;
}

/** Fly the plan through encode -> decode -> replay and store it with its achieved encounters (near the old ones). */
function store(id: string, plan: MissionPlan, log: (s: string) => void): void {
  const all = read(OUT);
  const old = read(DESIGNS)[id];
  const flown = decodePlan(flight(plan));
  const r = coreReplay(flown, undefined, 1).r;
  if (r.outcome !== 'completed') throw new Error(`${id}: final replay ${r.outcome} ${r.reason}`);
  const achieved = old.achieved.map((a) => {
    const ev = nearest(r.events, a.body, a.t);
    if (!ev) throw new Error(`${id}: no ${a.body} periapsis near ${a.label}`);
    log(`  ${a.label}: ${((ev.t - a.t) / HOUR).toFixed(2)} h from the design, altitude ${(ev.altitude / 1e3).toFixed(1)} km (design ${a.altitudeKm})`);
    return { label: a.label, body: a.body, t: ev.t, altitudeKm: Math.round(ev.altitude / 100) / 10 };
  });
  const sc = r.stages[r.stages.length - 1];
  if (!(sc.propellantLeft > 1)) throw new Error(`${id}: the spacecraft runs dry (${sc.deltaV.toFixed(0)} m/s flown, design ${old.deltaV})`);
  all[id] = { ...old, plan: flight(plan), digest: r.digest, deltaV: Math.round(sc.deltaV * 10) / 10, totalDeltaV: Math.round(r.totalDeltaV), achieved };
  fs.writeFileSync(OUT, JSON.stringify(all, null, 1) + '\n');
  log(`${id}: ${r.burns.length} burns, spacecraft dv ${sc.deltaV.toFixed(1)} m/s (design ${old.deltaV}), propellant left ${sc.propellantLeft.toFixed(1)} kg, total ${r.totalDeltaV.toFixed(0)} (design ${old.totalDeltaV}), digest ${r.digest}`);
}

/** Trims for a tour: before each encounter in each coast after a spacecraft burn (or the kick stage's separation). */
function repairTour(m: CompleteMission, plan: MissionPlan, encounters: Achieved[], log: (s: string) => void): MissionPlan {
  const sc = scIndex(m);
  const end = plan.epoch + plan.duration;
  const starts = plan.burns.map((b) => plan.epoch + b.start);
  const ends = plan.burns.map((b) => plan.epoch + b.start + b.duration);
  const seps = (plan.separations ?? []).map((x) => plan.epoch + x.time);
  // Segments to trim: [from, to-aim]; three trims each, at 2 %, 70 % and 90 % of the way.
  const segs: { from: number; T: number }[] = [];
  for (let i = 0; i < plan.burns.length; i++) {
    const c0 = ends[i];
    const c1 = i + 1 < plan.burns.length ? starts[i + 1] : end;
    const free = Math.max(c0, ...seps.filter((s) => s > c0 && s < c1).map((s) => s + 600));
    if (c1 - free < 2 * DAY || stackAt(m, plan, free).stage !== sc) continue;
    let from = free;
    for (const e of encounters.filter((x) => x.t > free + DAY && x.t < c1).sort((a, b) => a.t - b.t)) {
      if (e.t - from > 2 * DAY) segs.push({ from, T: e.t });
      from = e.t + 2 * DAY;
    }
    if (i + 1 < plan.burns.length && c1 - from > 4 * DAY) segs.push({ from, T: c1 - 60 });
  }
  let p = plan;
  for (const s of segs) {
    const span = s.T - s.from;
    const target = exact(() => posAt(plan, s.T));
    if (!target) throw new Error(`no nominal state at ${s.T}`);
    // Trims by a schedule, then (while the miss at the encounter is over 1 km) late ones aimed at it; a trim
    // that cannot be solved is tried again a little later.
    const missAt = (q: MissionPlan) => {
      const r = posAt(q, s.T);
      return r ? Math.hypot(r[0] - target[0], r[1] - target[1], r[2] - target[2]) : Infinity;
    };
    const fly = (from: MissionPlan, schedule: readonly [number, number][], late: readonly number[]): MissionPlan => {
      let q = from;
      for (const [k, [a, b]] of [...schedule, ...late.map((f): [number, number] => [f * span, span])].entries()) {
        if (k >= schedule.length && missAt(q) < 1e3) break;
        const aim = b === span ? target : exact(() => posAt(plan, s.from + b));
        if (!aim) throw new Error(`no nominal state at ${s.from + b}`);
        let done = false;
        for (let tryNo = 0; tryNo < 4 && !done; tryNo++) {
          const t = s.from + a + tryNo * Math.min(0.01 * span, 0.5 * DAY);
          const l: string[] = [];
          const x = solveTrim(m, q, t, s.from + b, aim, l);
          l.forEach(log);
          if (x) { q = x; done = true; }
        }
        if (!done) log(`  trim at +${((s.from + a - plan.epoch) / DAY).toFixed(1)} d not solved, left out`);
      }
      return q;
    };
    // [when, the point of the designed path aimed at]. No one schedule suits every leg: a point about half a turn (or a whole
    // number of them) around the Sun from the trim costs far too much to aim at. So where the usual one misses or is dear,
    // others are flown too and the cheapest that arrives is kept, as a navigation team would plan it.
    const first = Math.min(0.02 * span, 3 * DAY);
    const last: [number, number][] = [[0.9 * span, span]];
    const late = [0.95, 0.975, 0.99];
    const cost = (q: MissionPlan) => (missAt(q) < 5e3 ? q.burns.reduce((a, b) => a + b.duration, 0) - p.burns.reduce((a, b) => a + b.duration, 0) : Infinity);
    const usual = fly(p, [[first, 0.7 * span], [0.7 * span, 0.9 * span], ...last], late);
    let best = { q: usual, c: cost(usual), name: 'usual' };
    if (best.c > 4) {
      const others: Record<string, [number, number][]> = {
        'at the encounter': [[first, span], [0.5 * span, span], ...last],
        'at the encounter, four': [[first, span], [0.25 * span, span], [0.6 * span, span], ...last],
        'half way': [[first, 0.5 * span], [0.5 * span, 0.9 * span], ...last],
        'thirds': [[first, 0.35 * span], [0.35 * span, 0.7 * span], [0.7 * span, 0.9 * span], ...last],
        'most of the way': [[first, 0.85 * span], [0.4 * span, span], ...last],
        'later': [[2 * first, 0.6 * span], [0.3 * span, 0.8 * span], [0.65 * span, span], ...last],
      };
      for (const [name, sch] of Object.entries(others)) {
        const q = fly(p, sch, late);
        const c = cost(q);
        log(`  schedule "${name}": ${Number.isFinite(c) ? `${c.toFixed(1)} s of trims` : 'misses'} (best so far ${best.name}, ${best.c.toFixed(1)} s)`);
        if (c < best.c) best = { q, c, name };
      }
    }
    if (!Number.isFinite(best.c)) throw new Error(`no trims reach the encounter at +${((s.T - plan.epoch) / DAY).toFixed(1)} d`);
    log(`  kept: ${best.name}`);
    p = best.q;
    const miss = posAt(p, s.T);
    log(`segment to +${((s.T - plan.epoch) / DAY).toFixed(1)} d: miss ${miss ? (Math.hypot(miss[0] - target[0], miss[1] - target[1], miss[2] - target[2]) / 1e3).toFixed(2) : '?'} km`);
  }
  return p;
}

const VEHICLE: Record<string, string> = { messenger: 'delta-ii-7925h', parker: 'delta-iv-heavy-star48bv' };

export function repairHistorical(id: 'messenger' | 'parker', log: (s: string) => void): void {
  const e = read(DESIGNS)[id];
  const m = pseudoMission(id, catalogStages(VEHICLE[id]), HISTORICAL_SPACECRAFT[id]);
  const plan = repairTour(m, restamped(e), e.achieved, log);
  store(id, plan, log);
}

export function repairL1(log: (s: string) => void): void {
  const e = read(DESIGNS)['l1-station'];
  const p0 = restamped(e);
  // The transfer: the translunar injection (the upper stage) and the separation, as solved.
  const tli = p0.burns[0];
  const nominal: MissionPlan = { ...p0, burns: [tli], separations: p0.separations, duration: 10 * DAY };
  const insertion = p0.burns.find((b) => b.stage === 2 && b.engine === 0)!;
  const tIns = p0.epoch + insertion.start;
  const m = pseudoMission('l1-station', catalogStages('falcon-9'), HISTORICAL_SPACECRAFT['l1-station']);
  const target = exact(() => posAt(nominal, tIns));
  if (!target) throw new Error('l1: no nominal state at the insertion');
  const free = p0.epoch + Math.max(...(p0.separations ?? []).map((s) => s.time)) + 600;
  const span = tIns - free;
  let p = nominal;
  for (const [a, b] of [[0.02 * span, tIns - free], [0.7 * span, tIns - free]]) {
    const l: string[] = [];
    const q = solveTrim(m, p, free + a, free + b, target, l, 1);
    l.forEach(log);
    if (q) p = q;
  }
  insertAndHold(p, e.l1!.arrival, log, OUT, flight);
  const r = coreReplay(decodePlan(read(OUT)['l1-station'].plan), undefined, 1).r;
  log(`l1-station: ${r.burns.length} burns, digest ${r.digest}`);
}
