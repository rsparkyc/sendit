/**
 * Solves the hypothetical Earth–Moon L1 station (src/mission/historical.ts, id l1-station) and writes
 * its entry in test/fixtures/historical-designs.json (flown without burn errors; historical-repair-run.ts makes the shipped flight). Run on demand (needs the Rust core module):
 *
 *   SOLVE_L1=1 pnpm vitest run test/l1-solve.test.ts --silent=false
 *
 * 1. Launch: the campaign's Lunar flyby reference from Cape Canaveral (Falcon 9, 180 km parking orbit),
 *    whose upper stage flies the translunar injection. Its injection is retimed and trimmed (duration,
 *    start, out-of-plane tilt; Nelder-Mead on the replay) so the coast passes through L1 itself.
 * 2. Insertion: one main-engine burn there that matches L1's velocity (about 0.76 km/s: the craft
 *    arrives near its apogee, slower than the point, which turns with the Moon).
 * 3. Station keeping: once a day a small burn on the 220 N thruster, aimed (Newton on the core's
 *    propagator) so the craft would be back on L1 two days later; only the first day is flown, then
 *    the next trim is solved from the replayed state. L1 of the Earth–Moon pair is an equilibrium of
 *    the elliptic three-body problem (the Moon's eccentricity alone does not pull the craft off it),
 *    so once the arrival error is trimmed out the daily trims only fight the Sun and the instability
 *    that grows from the remaining error: millimetres per second.
 */
import { encodePlan, makePlan, type MissionPlan, type PlanBurn } from '../../src/mission/plan';
import { launchToParams } from '../../src/mission/launch';
import { catalogStages } from '../../src/mission/vehicles';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { HISTORICAL_SPACECRAFT } from '../../src/mission/historical';
import { REPLAY_SAMPLE_STRIDE } from '../../src/app/mission-layer';
import { coreReplay, DAY, nelderMead, stateAt } from './campaign-solver';
import { SOLUTIONS } from './campaign-solutions';
import { coreEngine } from './real-world';
import { fromL1, l1State } from './l1-point';

const FS = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync: (u: URL, e: string) => string; writeFileSync: (u: URL, s: string) => void; existsSync: (u: URL) => boolean };
const DESIGNS = new URL('../fixtures/historical-designs.json', import.meta.url);

const G0 = 9.80665;
const SC = HISTORICAL_SPACECRAFT['l1-station'];
const SITE = 'cape-canaveral';
/** Days held at L1 after the insertion. */
export const L1_HOLD_DAYS = 60;
/** Stage index of the spacecraft (Falcon 9's two stages below it). */
const SC_STAGE = 2;

const burnTime = (m: number, dv: number, e: number) => {
  const ve = SC.engines[e].isp * G0;
  return ((m * ve) / SC.engines[e].thrust) * (1 - Math.exp(-dv / ve));
};

/** Propagate y (7 numbers) from t0 to t1 with one inertial burn `dv` from t0 on engine e. */
function prop(y: ArrayLike<number>, t0: number, t1: number, dv: number[], e: number): Float64Array {
  const n = Math.hypot(...dv);
  const burns = n > 1e-9 ? [{ tStart: t0, duration: burnTime(y[6], n, e), thrust: SC.engines[e].thrust, isp: SC.engines[e].isp, direction: [dv[0] / n, dv[1] / n, dv[2] / n] as [number, number, number], frame: { kind: 'inertial' as const } }] : [];
  const r = coreEngine!.propagate(y, t0, t1, burns, 1e-10, SC.dryMass, null);
  if (r.error) throw new Error(r.error);
  return r.y;
}

function withBurn(p: MissionPlan, t: number, dv: number[], e: number, mass: number): MissionPlan {
  const n = Math.hypot(...dv);
  const b: PlanBurn = { start: t - p.epoch, duration: burnTime(mass, n, e), engine: e, stage: SC_STAGE, direction: [dv[0] / n, dv[1] / n, dv[2] / n], frame: { kind: 'inertial' } };
  return { ...p, burns: [...p.burns, b] };
}

const det = (A: number[][]) => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);

export function solveL1(log: (s: string) => void): void {
  const s = SOLUTIONS['lunar-flyby'][SITE];
  const base = makePlan({
    data: WORLD_FINGERPRINT, epoch: s.params[0], duration: 4.5 * DAY, rtol: 1e-10,
    start: { kind: 'launch', site: SITE, params: launchToParams({ mode: 'parking-orbit', siteId: SITE, launchTime: s.params[0], azimuthDeg: s.params[1], altitudeM: s.params[2] }), ascent: 'vehicle' },
    spacecraft: SC, lowerStages: catalogStages('falcon-9'), burns: s.burns, separations: s.separations,
  });
  const tli = s.burns[0];
  const transfer = (x: number[]): MissionPlan => {
    const start = tli.start + x[1] * 100;
    const duration = tli.duration + x[0];
    return { ...base, burns: [{ ...tli, start, duration, direction: [1, tli.direction[1] + x[2] * 0.01, 0] }], separations: [{ time: start + duration + 600 }] };
  };
  // Closest pass to L1 (after the first day) of a transfer.
  const pass = (x: number[]) => {
    const { samples } = coreReplay(transfer(x), undefined, 8);
    let best = { d: Infinity, v: 0, t: 0 };
    for (let i = 0; i < samples.length; i += REPLAY_SAMPLE_STRIDE) {
      const t = samples[i];
      if (t < base.epoch + DAY) continue;
      const q = fromL1(t, samples.subarray(i + 1, i + 7));
      if (q.d < best.d) best = { ...q, t };
    }
    return best;
  };
  // Start from the grid minimum (injection 0.25 s shorter, 500 s later), then polish.
  let o = nelderMead((x) => pass(x).d, [-0.25, 5, 0], [0.1, 1, 1], 400, 1e-12);
  o = nelderMead((x) => pass(x).d, o.x, [0.02, 0.3, 0.3], 400, 1e-12);
  const arr = pass(o.x);
  log(`transfer ${o.x.map((v) => v.toFixed(5))}: passes ${(arr.d / 1e3).toFixed(2)} km from L1 at +${((arr.t - base.epoch) / DAY).toFixed(3)} d, ${arr.v.toFixed(1)} m/s relative`);

  insertAndHold(transfer(o.x), arr.t, log, DESIGNS, encodePlan);
}

/**
 * Steps 2 and 3 on a transfer plan that passes L1 at time `pass`: the insertion, then the daily trims,
 * each solved from the replayed state; stores the result in `out`, as `encode` makes it. Also used by the repair
 * (test/helpers/historical-repair-run.ts), which keeps the transfer and adds trims on the way.
 */
export function insertAndHold(transferPlan: MissionPlan, pass: number, log: (s: string) => void, out: URL, encode: (p: MissionPlan) => string): void {
  const arr = { t: pass };
  let plan: MissionPlan = { ...transferPlan, duration: 10 * DAY };
  // Insertion: start 250 s before the pass (the burn is about 500 s), velocity matched to L1's 60 s after it ends.
  const t0 = arr.t - 250;
  const y0 = stateAt(plan, t0);
  let L = l1State(t0);
  let dv = [L[3] - y0[3], L[4] - y0[4], L[5] - y0[5]];
  for (let it = 0; it < 6; it++) {
    const t1 = t0 + burnTime(y0[6], Math.hypot(...dv), 0) + 60;
    const y1 = prop(y0, t0, t1, dv, 0);
    L = l1State(t1);
    const res = [L[3] - y1[3], L[4] - y1[4], L[5] - y1[5]];
    dv = dv.map((x, k) => x + res[k]);
    if (Math.hypot(...res) < 1e-4) break;
  }
  plan = withBurn(plan, t0, dv, 0, y0[6]);
  plan = { ...plan, burns: [...plan.burns].sort((a, b) => a.start - b.start) };
  log(`insertion ${Math.hypot(...dv).toFixed(2)} m/s`);

  // Daily trims: aim to be on L1 two days later.
  const tEnd = arr.t + L1_HOLD_DAYS * DAY;
  let sk = 0;
  for (let t = arr.t + DAY; t < tEnd - 1; t += DAY) {
    const y = stateAt({ ...plan, duration: t - plan.epoch + 1 }, t);
    const tH = t + 2 * DAY;
    const err = (d: number[]) => {
      const z = prop(y, t, tH, d, 1);
      const LL = l1State(tH);
      return [z[0] - LL[0], z[1] - LL[1], z[2] - LL[2]];
    };
    let d = [0, 0, 0];
    for (let it = 0; it < 6; it++) {
      const e0 = err(d);
      if (Math.hypot(...e0) < 50) break;
      const J: number[][] = [[], [], []];
      for (let j = 0; j < 3; j++) {
        const dd = d.slice();
        dd[j] += 0.05;
        const ej = err(dd);
        for (let i = 0; i < 3; i++) J[i][j] = (ej[i] - e0[i]) / 0.05;
      }
      const D = det(J);
      const step = [0, 1, 2].map((c) => det(J.map((row, i) => row.map((v, j) => (j === c ? -e0[i] : v)))) / D);
      d = d.map((v, i) => v + step[i]);
    }
    const n = Math.hypot(...d);
    log(`  +${((t - arr.t) / DAY).toFixed(0)} d: ${(fromL1(t, y).d / 1e3).toFixed(2)} km from L1, trim ${(n * 1000).toFixed(1)} mm/s`);
    if (n >= 0.002) { plan = withBurn(plan, t, d, 1, y[6]); sk += n; }
  }
  plan = { ...plan, duration: tEnd - plan.epoch };
  const { r } = coreReplay(plan, undefined, 1);
  if (r.outcome !== 'completed') throw new Error(`l1: final replay ${r.outcome} ${r.reason}`);
  const scDv = r.stages[r.stages.length - 1].deltaV;
  log(`l1-station: ${r.burns.length} burns, spacecraft dv ${scDv.toFixed(2)} m/s (insertion ${Math.hypot(...dv).toFixed(2)}, station keeping ${sk.toFixed(3)}), total ${r.totalDeltaV.toFixed(1)}, digest ${r.digest}`);
  const all = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
  all['l1-station'] = {
    plan: encode(plan), digest: r.digest, deltaV: Math.round(scDv * 10) / 10, totalDeltaV: Math.round(r.totalDeltaV), achieved: [],
    l1: { arrival: arr.t, insertionDeltaV: Math.round(Math.hypot(...dv) * 100) / 100, stationKeepingDeltaV: Math.round(sk * 1000) / 1000, holdDays: L1_HOLD_DAYS },
  };
  fs.writeFileSync(out, JSON.stringify(all, null, 1) + '\n');
}
