/**
 * Makes the shipped historical flights (src/mission/data/historical-plans.json) from their designs
 * (test/fixtures/historical-designs.json, solved without burn errors), so they fly their tours with the errors of this
 * physics model: finished flights, each burn with its seed (hash-seeds.ts). Run on demand (needs the Rust core module):
 *
 *   REPAIR_HISTORICAL=1 ONLY=messenger pnpm vitest run test/historical-repair.test.ts --silent=false
 *
 * MESSENGER and Parker keep the design's launch, departure and insertion; each deep-space manoeuvre is solved again from
 * where the flight then is, and small trajectory-correction trims are added, as the real missions flew (repairTour).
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
import { exact, posAt, solveTrim, withTrim } from './dispersion-repair';
import { flownToEnd, model3Seeds } from './hash-seeds';
import { insertAndHold } from './l1-solve-run';

const FS = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync: (u: URL, e: string) => string; writeFileSync: (u: URL, s: string) => void };
const G0 = 9.80665;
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

/** Two days before an encounter, where the flight is compared with the design: m apart there cost m/s to mend. */
const BEFORE = 2 * DAY;
/** How much a m/s of mismatch left at an encounter weighs against a m/s of trims: the flyby magnifies what is left. */
const WEIGHT = 5;
/** Smallest trim worth flying, m/s. */
const LEAST = 0.003;

/** Barycentric state at absolute time t, or null when the flight ends before. */
function stateAt(p: MissionPlan, t: number): number[] | null {
  const q: MissionPlan = { ...p, duration: t - p.epoch, burns: p.burns.filter((b) => b.start < t - p.epoch), separations: (p.separations ?? []).filter((x) => x.time < t - p.epoch) };
  const r = coreReplay(q).r;
  return r.outcome === 'completed' ? [...r.finalState] : null;
}

/** Solve A x = b (Gaussian elimination, partial pivoting). */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) x[r] = (M[r][n] - x.slice(r + 1).reduce((a, v, k) => a + v * M[r][r + 1 + k], 0)) / M[r][r];
  return x;
}

/** The spacecraft burn that starts at `start` with x (m/s, in its own frame) added to its delta-v. */
function changed(m: CompleteMission, plan: MissionPlan, start: number, x: readonly number[]): MissionPlan {
  const k = burnAt(plan, start), b0 = plan.burns[k], e = m.spacecraft.engines[b0.engine];
  const ve = e.isp * G0, mass = stackAt(m, plan, start).mass, n = Math.hypot(...b0.direction);
  const dv0 = -ve * Math.log(1 - (b0.duration * e.thrust) / (ve * mass));
  const v = b0.direction.map((d, i) => (d / n) * dv0 + x[i]), dv = Math.hypot(...v);
  const b = { ...b0, duration: ((mass * ve) / e.thrust) * (1 - Math.exp(-dv / ve)), direction: [v[0] / dv, v[1] / dv, v[2] / dv] as [number, number, number] };
  return { ...plan, burns: plan.burns.map((o, i) => (i === k ? b : o)) };
}
const burnAt = (plan: MissionPlan, start: number): number => plan.burns.findIndex((b) => Math.abs(plan.epoch + b.start - start) < 1);

/**
 * Trims for a tour, leg by leg (from an encounter to the next), as a navigation team flies one: before each trim or
 * deep-space manoeuvre, what is left of the leg is solved again from where the flight really is, for the least delta-v
 * that brings it back to the design's position AND velocity just before the encounter; the first of them is flown, with
 * its error; and so on. (Meeting the position alone leaves the wrong speed, which the flyby turns into a far larger miss
 * later.) Then a few late trims at the encounter itself.
 */
function repairTour(m: CompleteMission, plan: MissionPlan, encounters: Achieved[], log: (s: string) => void): MissionPlan {
  const sc = scIndex(m);
  const day = (t: number) => `+${((t - plan.epoch) / DAY).toFixed(1)} d`;
  let from = plan.epoch + Math.max(...(plan.separations ?? []).map((x) => x.time)) + 600;
  let p = plan;
  for (const e of [...encounters].sort((a, b) => a.t - b.t)) {
    const tE = e.t - BEFORE;
    const design = exact(() => stateAt(plan, tE)), at = exact(() => posAt(plan, e.t));
    if (!design || !at) throw new Error(`no nominal state at ${day(e.t)}`);
    // When: soon after the encounter before, the leg's own burns, soon after each, and twice more on the way.
    const own = plan.burns.filter((b) => b.stage === sc && plan.epoch + b.start > from && plan.epoch + b.start < tE).map((b) => ({ t: plan.epoch + b.start, own: true, end: plan.epoch + b.start + b.duration }));
    const when: { t: number; own: boolean }[] = [...own];
    let a = from;
    for (const end of [...own.map((b) => b.t), tE]) {
      const span = end - a;
      if (span > 2 * DAY) when.push({ t: a + Math.min(0.03 * span, 3 * DAY), own: false });
      if (end === tE) for (const f of [0.45, 0.8]) if (span > 20 * DAY) when.push({ t: a + f * span, own: false });
      a = own.find((b) => b.t === end)?.end ?? a;
    }
    when.sort((x, y) => x.t - y.t);
    let spent = 0;
    for (let k = 0; k < when.length; k++) {
      const left = when.slice(k);
      // The flight so far with its errors (the hashes as seeds), what is left of the leg without.
      const seeds = model3Seeds(p), now = left[0].t - p.epoch;
      const flown: MissionPlan = { ...p, now, burns: p.burns.map((b, i) => (b.start < now - 1 ? { ...b, seed: seeds[i] } : b)) };
      const apply = (q: MissionPlan, x: readonly number[], n = left.length) => left.slice(0, n).reduce((acc, w, i) => {
        const d = x.slice(3 * i, 3 * i + 3);
        return w.own ? changed(m, acc, w.t, d) : withTrim(m, acc, w.t, d);
      }, q);
      const residual = (x: readonly number[]): number[] | null => {
        const s = stateAt(apply(flown, x), tE);
        return s && [...x, ...[0, 1, 2].map((i) => (WEIGHT * (s[i] - design[i])) / BEFORE), ...[3, 4, 5].map((i) => WEIGHT * (s[i] - design[i]))];
      };
      const size = (r: readonly number[]) => r.reduce((acc, v) => acc + v * v, 0);
      const n = 3 * left.length;
      let x = new Array<number>(n).fill(0);
      let r = residual(x);
      if (!r) throw new Error(`the flight ends before ${day(tE)}`);
      const before = Math.sqrt(size(r.slice(n))) / WEIGHT;
      for (let it = 0; it < 12; it++) {
        const h = 0.02;
        const J = x.map((_, c) => { const y = residual(x.map((v, i) => (i === c ? v + h : v))); return y && y.map((v, i) => (v - r![i]) / h); });
        if (J.some((c) => !c)) break;
        const A = J.map((ci) => J.map((cj) => ci!.reduce((acc, v, i) => acc + v * cj![i], 0)));
        const dx = solveLinear(A, J.map((c) => -c!.reduce((acc, v, i) => acc + v * r![i], 0)));
        let next: { x: number[]; r: number[] } | null = null;
        for (let step = 1; step > 1e-3 && !next; step /= 2) {
          const y = x.map((v, i) => v + dx[i] * step), f = residual(y);
          if (f && size(f) < size(r)) next = { x: y, r: f };
        }
        if (!next) break;
        const gain = 1 - size(next.r) / size(r);
        ({ x, r } = next);
        if (gain < 1e-4) break;
      }
      const dv = Math.hypot(...x.slice(0, 3));
      if (left[0].own || dv > LEAST) p = apply(p, x, 1);
      if (!left[0].own) spent += dv;
      log(`${day(left[0].t)} ${left[0].own ? 'burn changed by' : 'trim'} ${dv.toFixed(3)} m/s; off by ${before.toFixed(2)} m/s before, ${(Math.sqrt(size(r.slice(n))) / WEIGHT).toFixed(2)} m/s planned (${left.length - 1} more)`);
    }
    // At the encounter itself, until within a kilometer.
    const missAt = () => { const r = posAt(p, e.t); return r ? Math.hypot(r[0] - at[0], r[1] - at[1], r[2] - at[2]) : Infinity; };
    for (const back of [1.8 * DAY, 1 * DAY, 0.5 * DAY]) {
      if (missAt() < 1e3) break;
      const l: string[] = [], q = solveTrim(m, p, e.t - back, e.t, at, l);
      l.forEach(log);
      if (q) p = q;
    }
    const miss = missAt();
    log(`${e.label} at ${day(e.t)}: ${(miss / 1e3).toFixed(2)} km off, ${spent.toFixed(1)} m/s of trims on the way`);
    if (!(miss < 10e3)) throw new Error(`${e.label}: missed by ${(miss / 1e3).toFixed(0)} km`);
    from = e.t + 2 * DAY;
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
