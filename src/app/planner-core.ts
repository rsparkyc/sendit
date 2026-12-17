/**
 * Planner core: the planning aids (run in planner-worker.ts, off the main thread).
 *  - porkchop: Lambert grid in chunks with progress; cancel by message.
 *  - departure: the departure burn for a selected transfer from the real
 *    parking orbit of the current plan (planDeparture), as an ordinary node.
 *  - correct: the differential corrector on one burn of the plan toward a
 *    closest-approach altitude at a body, with the staging that is known to
 *    work, then the corrected plan flown with the scoring replay to measure
 *    the closest approach actually achieved. Cancel: the client terminates.
 *  - trims: correction trims (TCMs) of the spacecraft in the coast before an
 *    encounter, each solved against the flight actually flown (#171).
 *  - chain: flyby-chain plausibility (fixed dates or a date search).
 *
 * Everything physical runs in the Rust core (`engine`): the propagations of the
 * planning code (core-propagate.ts, installed here), the scoring replays, and
 * the ephemeris chunks, which the Lambert grid and the planning code evaluate
 * here (seeded with the chunks the main thread's pool built; the rest the core
 * builds on demand).
 */
import { simulationStartOffset, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { addNode, addSeparation, burnToNode, nodesOf, splitAcrossSeparation, stageAt, stageCutoffMass, updateNode } from './nodes';
import { vehicleStages } from './mission-layer';
import { burnPrecision } from '../mission/plan';
import { stageRows } from './vehicle';
import { BODY_DATA, sourcedEphemeris, type Burn } from './physics';
import type { CoreEngine } from './core-engine';
import { corePropagator, type CorePropagateStats } from './core-propagate';
import { bForPeriapsis, bPlane, computePorkchopAsync, correctBurn, evaluateChain, findBody, flyToTarget, optimizeChain, planDeparture, setPropagator, turnSide, type BPlaneTarget, type ChainResult, type PositionTarget } from './planning-layer';
import type { FlybyTarget, FromPlanner, StageReport, ToPlanner } from './protocol';
import { sandboxSpheres } from './core-ascent';
import { bPlaneAim, beforeBurn, flownTolerance, measuredClosest, nodeFromAbsBurn, onTarget, prefixPlan, sideOf, stagingOffsets, toAbsBurn, trimTimes } from './transfer';

const DAY = 86400;
/** Standard gravity (Isp), m/s^2. */
const G0_SEED = 9.80665;
const bodyIdx = (id: string) => findBody(BODY_DATA, id);
const OBLIQUITY = (84381.406 / 3600) * (Math.PI / 180);

class StageFailed extends Error {}

/** B-plane miss (m) at which the close-in stage is accepted even if the time residual has stalled. */
const B_MISS_OK = 5e3;

export interface PlannerOptions {
  /**
   * Seed small burns by their delta-v vector before the corrector (#172; default on). Off only for the frozen
   * parity check (core/ts/planner.vec.ts), which compares with the TypeScript planner from before the seed.
   */
  seedSmallBurns?: boolean;
}

/**
 * Planning jobs on one core engine; results go to `post` (a worker posts them, a test collects them).
 * Installs the core's propagator for the planning code (`stats` counts its calls).
 */
export function plannerCore(engine: CoreEngine, post: (m: FromPlanner, transfer?: Transferable[]) => void, stats: CorePropagateStats = { core: 0 }, opts: PlannerOptions = {}) {
const ephem = sourcedEphemeris((k) => {
  engine.ensureChunk(k);
  const c = engine.chunk(k);
  if (!c) throw new Error(`the core built no chunk ${k}`);
  return c;
});
setPropagator(corePropagator(engine, stats));
/** The scoring replay in the core: `missionId` '-' flies without events beyond impacts (no spheres, no mission options). */
const replay = (plan: MissionPlan, missionId: string) => engine.replayFull(plan, missionId, missionById(missionId)?.def ?? null, 1).result;
const aborts = new Map<number, AbortController>();

function progress(id: number, done: number, total: number, label: string): void {
  post({ type: 'progress', id, done, total, label });
}

const yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------

async function porkchop(id: number, req: Extract<ToPlanner, { type: 'porkchop' }>['req']): Promise<void> {
  const ac = new AbortController();
  aborts.set(id, ac);
  const t0 = performance.now();
  try {
    const g = await computePorkchopAsync(ephem, BODY_DATA, {
      departure: req.departure, arrival: req.arrival,
      departureTimes: { start: req.depStart, end: req.depEnd, count: req.nDep },
      arrivalTimes: { start: req.arrStart, end: req.arrEnd, count: req.nArr },
      arrivalOrbit: { kind: 'flyby' },
    }, { signal: ac.signal, chunk: 2000, onProgress: (d, t) => progress(id, d, t, 'Lambert grid') });
    const grid = { nDep: g.nDep, nArr: g.nArr, depTimes: g.depTimes, arrTimes: g.yValues, c3: g.c3, vInfArr: g.vInfArr, dvTotal: g.dvTotal, dla: g.dla, rla: g.rla, theta: g.theta, vInfDep: g.vInfDep };
    post({ type: 'porkchop', id, ms: performance.now() - t0, grid }, [grid.c3.buffer, grid.vInfArr.buffer, grid.dvTotal.buffer, grid.dla.buffer, grid.rla.buffer, grid.theta.buffer, grid.vInfDep.buffer]);
  } finally {
    aborts.delete(id);
  }
}

/** State [x y z vx vy vz m] and time at mission time `until`, flying burns [0, i) with the scoring replay. */
function stateBefore(plan: MissionPlan, i: number, until: number): { y: Float64Array; t: number } {
  const pre = prefixPlan(plan, i, until);
  if (!pre) throw new Error('that burn starts at orbit insertion: move it later to leave room before it');
  const r = replay(pre, '-');
  if (r.outcome !== 'completed') throw new Error(`the flight before this burn does not complete (${r.outcome}: ${r.reason})`);
  return { y: Float64Array.from(r.finalState), t: r.finalT };
}

function departure(m: Extract<ToPlanner, { type: 'departure' }>): void {
  const t0w = performance.now();
  const plan = m.plan;
  const start = simulationStartOffset(plan.start);
  // Earlier burns that finish well before departure stay; the parking state is read after them.
  const keep = plan.burns.filter((b) => plan.epoch + b.start + b.duration < m.tDep - 2 * 3600);
  const lastEnd = keep.length ? keep[keep.length - 1].start + keep[keep.length - 1].duration : start;
  const until = lastEnd + 60;
  if (plan.epoch + until > m.tDep - 1800) throw new Error('the plan starts too close to (or after) the departure date: launch or start earlier');
  const { y, t } = stateBefore({ ...plan, burns: keep }, keep.length, until);
  // The stage active at the departure fires it (after a vehicle ascent: the upper stage, unless separated).
  const k = stageAt({ ...plan, burns: keep }, m.tDep - plan.epoch);
  const stage = vehicleStages(plan)[k];
  const e = stage.engines[0];
  const d = planDeparture(ephem, BODY_DATA, { departure: m.departure, vInf: m.vInf, tDep: m.tDep, parking: y, t0: t, engine: { thrust: e.thrust, isp: e.isp } });
  const b: Burn = d.burn;
  const pb = { start: b.tStart - plan.epoch, duration: b.duration, engine: 0, direction: [b.direction[0], b.direction[1], b.direction[2]] as [number, number, number], frame: { kind: 'orbital' as const, body: m.departure } };
  const node = burnToNode(pb, stage, y[6]);
  const longer = { ...plan, duration: Math.max(plan.duration, m.tArr - plan.epoch + 20 * DAY) };
  const r = addNode(longer, node);
  const info = nodesOf(r.plan)[r.index];
  const mins = info.burn.duration / 60;
  const rows = stageRows(plan);
  const split = info.short ? splitAcrossSeparation(r.plan, r.index) : null;
  const warning = info.short
    ? split
      ? `${rows[info.stage]?.name ?? 'This stage'} cannot complete this departure: it has about ${split.available.toFixed(0)} of the ${d.dvMag.toFixed(0)} m/s. Split it across a separation, with ${rows[info.stage + 1]?.name ?? 'the next stage'} finishing the last ${split.rest.toFixed(0)} m/s.`
      : `Not enough propellant: this departure needs ${d.dvMag.toFixed(0)} m/s and the burn will run the tanks dry. Refining will not fix that; use a bigger stage.`
    : mins > 30
      ? `This is a ${mins.toFixed(0)}-minute burn: so long a burn loses much of its effect (gravity loss) and the corrector may not converge. A higher-thrust stage works better.`
      : null;
  post({ type: 'departure', id: m.id, plan: r.plan, index: r.index, split: split ? { plan: split.plan, first: split.first, second: split.second } : null, dv: d.dvMag, asymptoteErrorDeg: (d.asymptoteError * 180) / Math.PI, tImpulse: d.tImpulse, ms: performance.now() - t0w, warning });
}

async function correct(m: Extract<ToPlanner, { type: 'correct' }>): Promise<void> {
  try {
    await correctInner(m);
  } catch (e) {
    if (!(e instanceof StageFailed)) throw e;
    post({ type: 'correct', id: m.id, ok: false, message: `The corrector failed (${e.message}); the plan was left as it was.`, plan: null, stages: [], measured: null, predicted: null, onTarget: false, ms: 0 });
  }
}

async function correctInner(m: Extract<ToPlanner, { type: 'correct' }>): Promise<void> {
  const t0w = performance.now();
  const { plan, target } = m;
  const i = m.burn;
  const stages: StageReport[] = [];
  const fail = (message: string) => post({ type: 'correct', id: m.id, ok: false, message, plan: null, stages, measured: null, predicted: null, onTarget: false, ms: performance.now() - t0w });
  if (!plan.burns[i]) return fail('no such burn');
  const until = beforeBurn(plan, i);
  if (until === null) return fail('this burn starts right at orbit insertion or at the end of the previous burn; move it later to leave room');
  progress(m.id, 0, 4, 'state before the burn (replay)');
  const { y: y0, t: t0 } = stateBefore(plan, i, until);
  await yieldNow();
  const bi = bodyIdx(target.body);
  const R = BODY_DATA[bi].referenceRadius;
  const mu = ephem.gm[bi];
  // The planner worker installs the core's ascent instance before any job runs (planner-worker.ts).
  const spheres = sandboxSpheres();
  if (!spheres) throw new Error('the sandbox spheres need the core (installAscentCore)');
  const soi = spheres.find((s) => s.body === target.body)?.radius ?? 1e9;
  const burn0 = toAbsBurn(plan, i, bodyIdx) as Burn;
  const burnEnd = burn0.tStart + burn0.duration;
  // Encounter search ends at the next burn (the corrector flies only this burn) or the end of the plan.
  const next = plan.burns[i + 1];
  const planEnd = plan.epoch + plan.duration;
  let tEnd = next ? plan.epoch + next.start : planEnd;
  if (target.tArr !== null) tEnd = Math.max(tEnd, target.tArr + 30 * DAY);
  // Tighter than the replay's tolerance at most: finite differences need smooth residuals.
  const rtol = Math.min(plan.rtol, 1e-11);
  const fly = (b: Burn, tq: number) => flyToTarget(ephem, bi, y0, t0, tEnd, tq, [b], { searchFrom: burnEnd + 60, rtol, dryMass: stageCutoffMass(plan, i) });
  /** A stage, restarted (fresh linearisation) up to twice while it stalls but still improves. */
  const stage = (label: string, b: Burn, tgt: BPlaneTarget | PositionTarget, tolerance: number) => {
    let r = stageOnce(label, b, tgt, tolerance);
    for (let k = 0; k < 2 && !r.converged && !('bt' in tgt && r.history[r.history.length - 1].miss < B_MISS_OK); k++) {
      const before = r.history[r.history.length - 1].miss;
      const again = stageOnce(`${label} (restart ${k + 1})`, r.burn, tgt, tolerance);
      const after = again.history[again.history.length - 1].miss;
      if (!(after < before)) break;
      r = again;
    }
    const ok = (x: typeof r) => x.converged || ('bt' in tgt && x.history[x.history.length - 1].miss < B_MISS_OK);
    if (!ok(r) && 'bt' in tgt && tgt.tPeri !== undefined) {
      // Fallback: the periapsis-time term stalls the line search; solve the B-plane alone, then re-impose the time.
      const free = stageOnce(`${label} (B-plane only)`, r.burn, { ...tgt, tPeri: undefined }, tolerance);
      if (free.history[free.history.length - 1].miss < r.history[r.history.length - 1].miss) {
        r = free;
        const timed = stageOnce(`${label} (re-timed)`, r.burn, tgt, tolerance);
        if (ok(timed) || timed.history[timed.history.length - 1].miss <= r.history[r.history.length - 1].miss) r = timed;
      }
    }
    return r;
  };
  const stageOnce = (label: string, b: Burn, tgt: BPlaneTarget | PositionTarget, tolerance: number) => {
    const s = performance.now();
    let r: ReturnType<typeof correctBurn>;
    try {
      r = correctBurn(ephem, y0, t0, b, tgt, { tolerance, maxIterations: 20, rtol });
    } catch (e) {
      // A trial trajectory the propagator cannot fly (e.g. through the body): this stage failed.
      stages.push({ label, converged: false, miss: NaN, iterations: 0, evaluations: 0, ms: performance.now() - s });
      throw new StageFailed(`${label}: ${/underflow/.test((e as Error).message) ? 'a trial trajectory ran into the body' : (e as Error).message}`);
    }
    const last = r.history[r.history.length - 1];
    stages.push({ label, converged: r.converged || ('bt' in tgt && last.miss < B_MISS_OK), miss: last.miss, iterations: r.history.length - 1, evaluations: r.evaluations, ms: performance.now() - s });
    return r;
  };
  /** Osculating B-plane and v-infinity at epoch tq. */
  const bAt = (b: Burn, tq: number) => {
    const yq = flyToTarget(ephem, bi, y0, t0, tq, tq, [b], { rtol }).y;
    const s = new Float64Array(6);
    ephem.bodyState(bi, tq, s);
    return bPlane([yq[0] - s[0], yq[1] - s[1], yq[2] - s[2]], [yq[3] - s[3], yq[4] - s[4], yq[5] - s[5]], mu);
  };

  let burn = burn0;
  let enc = fly(burn, target.tArr ?? tEnd);
  let tRef = target.tArr ?? enc.tClosest;
  if (!Number.isFinite(tRef)) return fail(`no approach to ${target.body} found before ${next ? 'the next burn' : 'the end of the plan'}`);
  // Stage 0 (far miss, or a fresh Lambert guess): aim at the body's position at the reference time.
  if (target.tArr !== null || enc.closest > soi) {
    progress(m.id, 1, 4, `aim at ${target.body}'s position`);
    await yieldNow();
    // Aim beside the body (10 radii toward ecliptic north), never at its center: trial trajectories must not pass through it.
    const tol0 = Math.min(20000e3, soi / 10);
    // A small burn (a correction, a probe node) is seeded by its delta-v vector first (#172): the corrector's
    // controls (two angles about the current direction, duration, start) are tuned for big burns, and a few
    // m/s pointed the wrong way need angles of order a radian (or a direction it cannot reach), so its first
    // stage stalled far off. The vector problem is nearly linear.
    const seeded = opts.seedSmallBurns === false ? null : seedSmallBurn(burn, y0, t0, bi, tRef, tol0, stageCutoffMass(plan, i), rtol);
    if (seeded) {
      stages.push(seeded.report);
      if (seeded.burn) burn = seeded.burn;
    }
    let r0: ReturnType<typeof correctBurn>;
    try {
      r0 = stage('Position at arrival', burn, { kind: 'position', body: bi, epoch: tRef }, tol0);
    } catch (e) {
      if (!(e instanceof StageFailed)) throw e;
      // A trial passed through the body: aim beside it instead (10 radii toward ecliptic north).
      const aside = 10 * R;
      r0 = stage('Position beside the body', burn, { kind: 'position', body: bi, epoch: tRef, offset: [0, -aside * Math.sin(OBLIQUITY), aside * Math.cos(OBLIQUITY)] }, tol0);
    }
    burn = r0.burn;
    if (!(r0.history[r0.history.length - 1].miss < soi)) return fail(`could not bring the trajectory near ${target.body} (still ${(r0.history[r0.history.length - 1].miss / 1e3).toFixed(0)} km off at the arrival time); the plan was left as it was`);
    enc = fly(burn, tRef);
    // Re-anchor on the encounter actually flown (the Lambert date is only a guess for a finite burn in N-body).
    if (Number.isFinite(enc.tClosest) && enc.closest < soi) tRef = enc.tClosest;
  }
  // Stage 1: B-plane well before the encounter, periapsis at the reference time.
  let vinfGuess = 0;
  let side = target.theta;
  {
    const probe = bAt(burn, tRef - 2 * 3600);
    vinfGuess = probe.vinf;
    if (side === null) side = sideOf(probe.bt, probe.br);
  }
  if (!Number.isFinite(vinfGuess)) return fail(`the approach to ${target.body} is not hyperbolic (captured or too slow); the corrector needs a flyby`);
  const off = stagingOffsets(soi, vinfGuess);
  const b = bForPeriapsis(R + target.altitude, vinfGuess, mu);
  const aim = bPlaneAim(b, side);
  progress(m.id, 2, 4, `B-plane ${(off.first / 3600).toFixed(0)} h out`);
  await yieldNow();
  const r1 = stage(`B-plane ${(off.first / 3600).toFixed(1)} h before`, burn, { body: bi, bt: aim.bt, br: aim.br, epoch: tRef - off.first, tPeri: tRef }, 1000);
  burn = r1.burn;
  const e1 = fly(burn, tRef);
  if (!Number.isFinite(e1.tClosest)) return fail('lost the encounter after the first B-plane stage; the plan was left as it was');
  // Stage 2: B-plane close in, at the actual approach time.
  progress(m.id, 3, 4, `B-plane ${(off.second / 3600).toFixed(1)} h out`);
  await yieldNow();
  const vinf2 = bAt(burn, e1.tClosest - off.second).vinf;
  const b2 = Number.isFinite(vinf2) ? bForPeriapsis(R + target.altitude, vinf2, mu) : b;
  const aim2 = bPlaneAim(b2, side);
  const r2 = stage(`B-plane ${(off.second / 3600).toFixed(1)} h before`, burn, { body: bi, bt: aim2.bt, br: aim2.br, epoch: e1.tClosest - off.second, tPeri: e1.tClosest }, 1000);
  // Judged on the B-plane miss: the periapsis-time term only keeps the solution on the approach branch.
  const bMiss = (r: ReturnType<typeof correctBurn>) => r.history[r.history.length - 1].miss;
  if (!(r2.converged || bMiss(r2) < B_MISS_OK)) return fail(`the corrector did not converge (last miss ${(stages[stages.length - 1].miss / 1e3).toFixed(1)} km in the B-plane); the plan was left as it was`);
  burn = r2.burn;
  let e2 = fly(burn, e1.tClosest);
  // Altitude trim: the osculating B-plane maps to periapsis only approximately
  // (third-body pull inside the sphere of influence), so rescale |B| by the
  // ratio of requested to flown periapsis radius and repeat the close stage.
  // Altitude trim: secant on |B| against the flown periapsis radius, using the
  // two trials closest to the request (the B-plane solves are noisy at the km
  // level), keeping the best trial rather than the last.
  const rpWant = R + target.altitude;
  const altTol = Math.max(1000, 0.002 * target.altitude);
  const tried: { b: number; rp: number; burn: Burn; t: number }[] = [];
  if (Number.isFinite(e2.closest)) tried.push({ b: b2, rp: e2.closest, burn, t: e2.tClosest });
  const byErr = () => [...tried].sort((x, y) => Math.abs(x.rp - rpWant) - Math.abs(y.rp - rpWant));
  for (let k = 0; k < 8 && tried.length; k++) {
    const [p0, p1] = byErr();
    if (Math.abs(p0.rp - rpWant) < altTol) break;
    const slope = p1 && p1.rp !== p0.rp ? (p1.b - p0.b) / (p1.rp - p0.rp) : p0.b / p0.rp;
    const bNext = Math.max(0.2 * p0.b, Math.min(5 * p0.b, p0.b - slope * (p0.rp - rpWant)));
    const aimK = bPlaneAim(bNext, side);
    progress(m.id, 3, 4, `altitude trim ${k + 1}`);
    await yieldNow();
    const rk = stage(`Altitude trim ${k + 1}`, p0.burn, { body: bi, bt: aimK.bt, br: aimK.br, epoch: p0.t - off.second, tPeri: p0.t }, 500);
    if (!(rk.converged || bMiss(rk) < B_MISS_OK)) continue;
    const ek = fly(rk.burn, p0.t);
    if (Number.isFinite(ek.closest)) tried.push({ b: bNext, rp: ek.closest, burn: rk.burn, t: ek.tClosest });
  }
  const best = byErr()[0];
  if (!best) return fail(`lost the encounter with ${target.body} while trimming the altitude; the plan was left as it was`);
  burn = best.burn;
  e2 = fly(burn, best.t);
  if (Math.abs(e2.closest - rpWant) > Math.max(10e3, 0.05 * target.altitude)) {
    return fail(`the corrector reached a pass at ${((e2.closest - R) / 1e3).toFixed(0)} km altitude, not the ${(target.altitude / 1e3).toFixed(0)} km altitude requested, and could not trim it closer; the plan was left as it was`);
  }
  // Ordinary node; earlier burns untouched (nodes.updateNode keeps the prefix bit-for-bit).
  const node = nodeFromAbsBurn(plan, i, burn);
  let next2 = updateNode(plan, i, { t: node.t, dv: node.dv }).plan;
  if (plan.epoch + next2.duration < e2.tClosest + DAY) next2 = { ...next2, duration: e2.tClosest + 2 * DAY - plan.epoch };
  progress(m.id, 4, 4, 'replaying the corrected plan');
  await yieldNow();
  const rr = replay(next2, m.missionId);
  const meas = measuredClosest(rr.events, target.body, burnEnd);
  post({
    type: 'correct', id: m.id, ok: true,
    message: meas ? `Closest approach in the replay: ${(meas.altitude / 1e3).toFixed(1)} km altitude${meas.impact ? ' (enters the atmosphere / impacts)' : ''}` : `The replay shows no approach to ${target.body}`,
    plan: next2, stages, measured: meas ? { ...meas, outcome: rr.outcome } : null, predicted: e2.closest - R, onTarget: onTarget(meas, target.altitude), ms: performance.now() - t0w,
  });
}

// -- Correction trims (#171) -------------------------------------------------
//
// The corrector designs a burn for the exact flight, but the game flies every burn with its execution error:
// a departure's ~1 m/s error misses Mars by ~10^5 km. Flight projects plan trajectory correction maneuvers
// (TCMs) for that; `trims` adds them to the coast after one burn (transfer.ts trimTimes: early, 75 %, late),
// in time order, each designed from the state actually flown before it (the errors of every earlier burn,
// earlier trims included). Each trim is an inertial node of the spacecraft whose delta-v vector is solved by
// Newton steps on the encounter's B-plane (B.T, B.R and the periapsis time), with an altitude secant, as the
// corrector stages do. The last trim is then iterated against the flight as flown: its own execution error
// re-rolls with every change of its values, so the residual comes from the scoring replay and the Jacobian
// from the exact flights (smooth), as in test/helpers/dispersion-repair.ts; the best try is kept.

type V3 = [number, number, number];
type TrimsResult = Extract<FromPlanner, { type: 'trims' }>;
type TrimsOut = { ok: boolean; message: string } & Partial<Pick<TrimsResult, 'plan' | 'trims' | 'separation' | 'measured' | 'predicted' | 'onTarget'>>;
const norm3 = (a: readonly number[]) => Math.hypot(...a);

function solve3(J: number[][], e: number[]): V3 | null {
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(J);
  if (!(Math.abs(d) > 0)) return null;
  return [0, 1, 2].map((c) => det(J.map((row, i) => row.map((v, j) => (j === c ? e[i] : v)))) / d) as V3;
}

/** f, or null when it throws (a trial through the body) or is not finite. */
function tryF(f: (x: V3) => number[], x: V3): number[] | null {
  try {
    const r = f(x);
    return r.every(Number.isFinite) ? r : null;
  } catch {
    return null;
  }
}

/** Forward-difference Jacobian of f at x (fx = f(x)), step h m/s; null if a trial fails. */
function jacobian(f: (x: V3) => number[], x: V3, fx: number[], h: number): number[][] | null {
  const J = fx.map(() => [0, 0, 0]);
  for (let i = 0; i < 3; i++) {
    const xi = x.slice() as V3;
    xi[i] += h;
    const fi = tryF(f, xi);
    if (!fi) return null;
    for (let k = 0; k < fx.length; k++) J[k][i] = (fi[k] - fx[k]) / h;
  }
  return J;
}

/**
 * Minimum-norm Gauss-Newton on f(x) = 0 (3 unknowns, 2 or 3 equations), slightly damped (Levenberg) and with
 * each step capped at `cap` m/s, backtracking while |f| does not drop; stops below tol. The damping keeps a
 * nearly singular case (a transfer near 180 degrees, where an out-of-plane miss is expensive to fix early)
 * from taking absurd steps: such a trim fixes what it cheaply can and leaves the rest to the next one.
 */
function newton3(f: (x: V3) => number[], x0: V3, tol: number, maxIt = 15, h = 0.01, cap = 100): { x: V3; f: number[]; miss: number; iterations: number } | null {
  let x = x0;
  let fx = tryF(f, x);
  if (!fx) return null;
  let it = 0;
  for (; it < maxIt && norm3(fx) > tol; it++) {
    const J = jacobian(f, x, fx, h);
    const dx = J && minNormStep(J, fx);
    if (!dx) break;
    const n = norm3(dx);
    if (n > cap) for (let i = 0; i < 3; i++) dx[i] *= cap / n;
    let a = 1;
    let accepted = false;
    for (let ls = 0; ls < 10; ls++, a /= 2) {
      const xn = [x[0] + a * dx[0], x[1] + a * dx[1], x[2] + a * dx[2]] as V3;
      const fn = tryF(f, xn);
      if (fn && norm3(fn) < norm3(fx)) {
        x = xn;
        fx = fn;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  return { x, f: fx, miss: norm3(fx), iterations: it };
}

/** dx = -J^T (J J^T + mu I)^-1 f, mu = 1e-9 of the largest diagonal of J J^T; null if singular. */
function minNormStep(J: number[][], f: number[]): V3 | null {
  const m = f.length;
  const A = J.map((ri) => J.map((rj) => ri[0] * rj[0] + ri[1] * rj[1] + ri[2] * rj[2]));
  const mu = 1e-9 * Math.max(...A.map((r, i) => r[i]));
  for (let i = 0; i < m; i++) A[i][i] += mu;
  let lam: number[] | null;
  if (m === 3) lam = solve3(A, f.map((v) => -v));
  else {
    const d = A[0][0] * A[1][1] - A[0][1] * A[1][0];
    lam = Math.abs(d) > 0 ? [(-f[0] * A[1][1] + f[1] * A[0][1]) / d, (-f[1] * A[0][0] + f[0] * A[1][0]) / d] : null;
  }
  if (!lam) return null;
  return [0, 1, 2].map((k) => J.reduce((s, row, q) => s + row[k] * lam![q], 0)) as V3;
}

/**
 * Engine of the stage active at mission time t that fires a trim: the one with the smallest cutoff error
 * (thrust x sigma / mass, as plan.ts burnPrecision), among those that give at least 0.01 m/s^2 (a 30 m/s trim
 * in under an hour); engine 0 when none does.
 */
function trimEngine(plan: MissionPlan, t: number, mass: number): number {
  const st = vehicleStages(plan)[stageAt(plan, t)];
  let best = 0;
  let bestErr = Infinity;
  st.engines.forEach((e, k) => {
    if (e.thrust / mass < 0.01) return;
    const err = burnPrecision(e, mass, 0).along;
    if (err < bestErr) { best = k; bestErr = err; }
  });
  return best;
}

async function trims(m: Extract<ToPlanner, { type: 'trims' }>): Promise<void> {
  const t0w = performance.now();
  const log: string[] = [];
  const done = (o: TrimsOut) =>
    post({ type: 'trims', id: m.id, ok: o.ok, message: o.message, plan: o.plan ?? null, trims: o.trims ?? [], separation: o.separation ?? null, measured: o.measured ?? null, predicted: o.predicted ?? null, onTarget: o.onTarget ?? false, log, ms: performance.now() - t0w });
  try {
    await trimsInner(m, log, done);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!(e instanceof StageFailed) && !/underflow/.test(msg)) throw e;
    done({ ok: false, message: `The trims could not be solved (${/underflow/.test(msg) ? 'a trial trajectory ran into the body' : msg}); the plan was left as it was.` });
  }
}

async function trimsInner(m: Extract<ToPlanner, { type: 'trims' }>, log: string[], done: (o: TrimsOut) => void): Promise<void> {
  const { target } = m;
  let plan = m.plan;
  const a = plan.burns[m.after];
  if (!a) return done({ ok: false, message: 'no such burn' });
  const bi = bodyIdx(target.body);
  const R = BODY_DATA[bi].referenceRadius;
  const mu = ephem.gm[bi];
  const spheres = sandboxSpheres();
  if (!spheres) throw new Error('the sandbox spheres need the core (installAscentCore)');
  const soi = spheres.find((s) => s.body === target.body)?.radius ?? 1e9;
  const rtol = Math.min(plan.rtol, 1e-11);
  const epoch = plan.epoch;
  const aEnd = epoch + a.start + a.duration;
  const nextB = plan.burns[m.after + 1];
  const tEnd0 = nextB ? epoch + nextB.start : Math.max(epoch + plan.duration, (target.tArr ?? 0) + 30 * DAY);
  progress(m.id, 0, 5, 'the encounter as flown (replay)');
  await yieldNow();
  // The encounter as the plan flies now (errors included).
  const s0 = stateBefore(plan, m.after + 1, aEnd - epoch + 600);
  const enc0 = flyToTarget(ephem, bi, s0.y, s0.t, tEnd0, target.tArr ?? tEnd0, [], { searchFrom: s0.t, rtol });
  if (!Number.isFinite(enc0.tClosest)) return done({ ok: false, message: `no approach to ${target.body} found after burn #${m.after + 1}` });
  let T = enc0.tClosest;
  if (nextB && epoch + nextB.start < T) return done({ ok: false, message: `burn #${m.after + 2} comes before the encounter with ${target.body}: trims go in the coast that ends at the encounter, so add them before adding later burns` });
  log.push(`as flown before the trims: closest ${((enc0.closest - R) / 1e3).toFixed(0)} km altitude at ${new Date(Date.UTC(2000, 0, 1, 12) + T * 1000).toISOString().slice(0, 16)}`);
  // The spacecraft fires the trims: drop a lower stage a day after the burn (a tenth of the coast if shorter).
  let separation: number | null = null;
  const stages = vehicleStages(plan);
  const sc = stages.length - 1;
  let from = aEnd + 600;
  if (stageAt(plan, from + 3600 - epoch) < sc) {
    const tSep = aEnd - epoch + Math.min(DAY, 0.1 * (T - aEnd));
    const sp = addSeparation(plan, tSep);
    if ('error' in sp) log.push(`no separation before the trims (${sp.error}); the active stage fires them`);
    else {
      plan = sp.plan;
      separation = tSep;
      from = epoch + tSep + 600;
      log.push(`separation at +${(tSep / DAY).toFixed(2)} d: the spacecraft fires the trims`);
    }
  }
  const planned = trimTimes(from, T);
  if (!planned.length) return done({ ok: false, message: `the coast to ${target.body} is too short for correction trims` });
  // A trim misses by about its cutoff error times the time left (sigma x lead). When the late trim's share of
  // that is above 40 % of the tolerance (a big engine, or a tight request), add final trims closer in, each
  // an eighth of the lead before (not under two hours), until it is not.
  const sFrom = stateBefore(plan, m.after + 1, from - epoch);
  const kFrom = stageAt(plan, from - epoch + 60);
  const sigma = burnPrecision(vehicleStages(plan)[kFrom].engines[trimEngine(plan, from - epoch + 60, sFrom.y[6])], sFrom.y[6], 0).along;
  const tol = flownTolerance(target.altitude);
  const pre = planned.slice(0, -1);
  const leads = [T - planned[planned.length - 1]];
  for (let L = leads[0]; sigma * L > 0.4 * tol && L > 7200 && leads.length < 4; leads.push(L)) L = Math.max(7200, (0.4 * tol) / sigma, L / 8);
  const n = pre.length + leads.length;
  log.push(`${n} trims planned (1-sigma cutoff error of the trims about ${sigma.toFixed(2)} m/s; last ${(leads[leads.length - 1] / 3600).toFixed(1)} h before the encounter)`);
  const want = R + target.altitude;
  const tEnd = (t: number) => (nextB ? Math.min(epoch + nextB.start, t + 60 * DAY) : t + 60 * DAY);
  const added: { index: number; t: number; dv: number }[] = [];
  let side = target.theta;
  let predicted: number | null = null;
  let prevT = from;
  for (let j = 0; j < n; j++) {
    const last = j === n - 1;
    // The arrival time is free in the trims' solves, so the encounter moves a little: the late trims keep their
    // lead on the encounter as now designed, not on the one first found.
    const tt = Math.max(j < pre.length ? pre[j] : T - leads[j - pre.length], prevT + 600);
    prevT = tt;
    if (!(tt < T - 600)) throw new StageFailed(`trim ${j + 1} would come after the encounter`);
    progress(m.id, 1 + j, n + 2, `trim ${j + 1} of ${n}`);
    await yieldNow();
    const base = plan;
    const nBefore = base.burns.filter((b) => epoch + b.start < tt).length;
    const prevEnd = nBefore > 0 ? base.burns[nBefore - 1].start + base.burns[nBefore - 1].duration : simulationStartOffset(base.start);
    const until = tt - epoch - Math.min(600, (tt - epoch - prevEnd) / 2);
    const { y: y0, t: t0 } = stateBefore(base, nBefore, until);
    const eng = trimEngine(base, tt - epoch, y0[6]);
    const withX = (x: V3) => addNode(base, { t: tt - epoch, dv: [x[0], x[1], x[2]], frame: { kind: 'inertial' }, engine: eng });
    const k = withX([0.01, 0, 0]).index;
    const dry = stageCutoffMass(withX([0.01, 0, 0]).plan, k);
    const burnsOf = (x: V3): Burn[] => (norm3(x) < 1e-9 ? [] : [toAbsBurn(withX(x).plan, k, bodyIdx) as Burn]);
    // A trial that runs into the body cannot be flown (the propagator stops): it counts as no encounter.
    const fly = (x: V3, tq: number) => {
      try {
        return flyToTarget(ephem, bi, y0, t0, tEnd(T), tq, burnsOf(x), { searchFrom: tt + 600, rtol, dryMass: dry });
      } catch {
        return { closest: NaN, tClosest: NaN };
      }
    };
    const rel = (x: V3, tq: number) => {
      const yq = flyToTarget(ephem, bi, y0, t0, tq, tq, burnsOf(x), { rtol, dryMass: dry }).y;
      const b = new Float64Array(6);
      ephem.bodyState(bi, tq, b);
      return { r: [yq[0] - b[0], yq[1] - b[1], yq[2] - b[2]] as V3, v: [yq[3] - b[3], yq[4] - b[4], yq[5] - b[5]] as V3 };
    };
    const bRes = (Tb: number, Tp: number, aim: { bt: number; br: number }, slack = 3 * DAY) => (x: V3) => {
      const s = rel(x, Tb);
      const p = bPlane(s.r, s.v, mu);
      // The arrival time is left free (2 equations, minimum-norm step): near a 180-degree transfer, holding it
      // makes the out-of-plane correction nearly singular. Receding solutions are ruled out by Tp: the pass
      // must stay within a few days of it.
      if (!(Math.abs(Tb + p.dtPeri - Tp) < slack)) return [NaN, NaN];
      return [p.bt - aim.bt, p.br - aim.br];
    };
    let x: V3 = [0, 0, 0];
    let e = fly(x, T);
    // On a collision course the flight cannot be flown through the pass: keep the encounter time as designed
    // (the B-plane stages fly only to a few hours before it).
    if (Number.isFinite(e.tClosest)) T = e.tClosest;
    else if (j === 0) throw new StageFailed(`trim ${j + 1}: no approach to ${target.body}`);
    const sv = (() => {
      for (const lead of [Math.min(2 * 3600, 0.5 * (T - tt)), Math.min(12 * 3600, 0.75 * (T - tt)), 0.9 * (T - tt)]) {
        try {
          return rel(x, T - lead);
        } catch { /* into the body: further out */ }
      }
      return null;
    })();
    if (!sv) throw new StageFailed(`trim ${j + 1}: the approach to ${target.body} cannot be flown`);
    const vinf = bPlane(sv.r, sv.v, mu);
    if (!Number.isFinite(vinf.vinf)) throw new StageFailed(`trim ${j + 1}: the approach to ${target.body} is not hyperbolic`);
    if (side === null) side = sideOf(vinf.bt, vinf.br);
    const offs = stagingOffsets(soi, vinf.vinf);
    const aim1 = bPlaneAim(bForPeriapsis(want, vinf.vinf, mu), side);
    // B-plane stages at least halfway from the trim to the encounter (a late trim comes after T - offs.first).
    const bTime = (off: number) => Math.max(T - off, tt + 0.5 * (T - tt));
    const r1 = newton3(bRes(bTime(offs.first), T, aim1, Math.max(3 * DAY, 0.2 * (T - tt))), x, 1e3);
    if (!r1) throw new StageFailed(`trim ${j + 1}: B-plane stage failed`);
    log.push(`trim ${j + 1} B-plane ${((T - bTime(offs.first)) / 3600).toFixed(0)} h out: miss ${(r1.miss / 1e3).toFixed(1)} km after ${r1.iterations} iterations, ${norm3(r1.x).toFixed(2)} m/s`);
    x = r1.x;
    e = fly(x, T);
    if (!Number.isFinite(e.tClosest)) throw new StageFailed(`trim ${j + 1}: lost the encounter`);
    T = e.tClosest;
    log.push(`trim ${j + 1}: encounter ${(e.closest / 1e3).toFixed(0)} km at +${((T - epoch) / DAY).toFixed(2)} d`);
    // Close in: B-plane a few hours out, then an altitude secant on |B| against the flown periapsis.
    const Tb = bTime(offs.second);
    const s2 = rel(x, Tb);
    const vinf2 = bPlane(s2.r, s2.v, mu).vinf;
    let bMag = bForPeriapsis(want, Number.isFinite(vinf2) ? vinf2 : vinf.vinf, mu);
    const tried: { b: number; rp: number; x: V3; miss: number }[] = [];
    for (let q = 0; q < 7; q++) {
      const rq = newton3(bRes(Tb, T, bPlaneAim(bMag, side)), x, 200);
      if (!rq) break;
      const eq = fly(rq.x, T);
      if (!Number.isFinite(eq.closest)) break;
      tried.push({ b: bMag, rp: eq.closest, x: rq.x, miss: rq.miss });
      const byErr = [...tried].sort((u, w) => Math.abs(u.rp - want) - Math.abs(w.rp - want));
      const [p0, p1] = byErr;
      if (Math.abs(p0.rp - want) < Math.max(500, 0.002 * target.altitude)) break;
      const slope = p1 && p1.rp !== p0.rp ? (p1.b - p0.b) / (p1.rp - p0.rp) : p0.b / p0.rp;
      bMag = Math.max(0.2 * p0.b, Math.min(5 * p0.b, p0.b - slope * (p0.rp - want)));
      x = p0.x;
    }
    const best = [...tried].sort((u, w) => Math.abs(u.rp - want) - Math.abs(w.rp - want))[0];
    if (!best) throw new StageFailed(`trim ${j + 1}: the close-in stage failed`);
    x = best.x;
    predicted = best.rp - R;
    // Earlier trims may leave a miss for the next one; the last one is judged as flown (onTarget).
    if (last && Math.abs(best.rp - want) > tol) log.push(`trim ${j + 1}: the exact flight reaches only ${(predicted / 1e3).toFixed(1)} km altitude`);
    log.push(`trim ${j + 1} at +${((tt - epoch) / DAY).toFixed(2)} d: ${norm3(x).toFixed(3)} m/s, exact flight ${(predicted / 1e3).toFixed(1)} km`);
    if (last) {
      // Against the flight as flown: residual from the scoring replay (the trim's own error included), Jacobian from exact flights.
      progress(m.id, n + 1, n + 2, 'last trim against the flight as flown');
      await yieldNow();
      const aim = bPlaneAim(best.b, side);
      const fEx = bRes(Tb, T, aim);
      const fx = tryF(fEx, x);
      const J = fx && jacobian(fEx, x, fx, 0.01);
      const actual = (u: V3) => {
        try {
          return actualOnce(u);
        } catch {
          return { f: [NaN, NaN], err: Infinity, rp: NaN };
        }
      };
      const actualOnce = (u: V3) => {
        const p = withX(u).plan;
        const st = stateBefore(p, k + 1, Tb - epoch);
        const b = new Float64Array(6);
        ephem.bodyState(bi, st.t, b);
        const r: V3 = [st.y[0] - b[0], st.y[1] - b[1], st.y[2] - b[2]];
        const v: V3 = [st.y[3] - b[3], st.y[4] - b[4], st.y[5] - b[5]];
        const pb = bPlane(r, v, mu);
        const rp = flyToTarget(ephem, bi, st.y, st.t, st.t + 2 * offs.second + DAY, T, [], { rtol }).closest;
        return { f: [pb.bt - aim.bt, pb.br - aim.br], err: Math.abs(rp - want), rp };
      };
      let top = { x, ...actual(x) };
      if (!J) log.push('  no Jacobian for the as-flown iteration');
      // Newton steps from the best try so far; a step that does no better is shortened for the next try (each
      // try flies different values, so a different error: the iteration ends at that noise floor).
      let step = 1;
      for (let it = 0; it < 12 && J && top.err > 0.5 * tol; it++) {
        if (!top.f.every(Number.isFinite)) break;
        const dx = minNormStep(J, top.f);
        if (!dx) break;
        const xn = [top.x[0] + step * dx[0], top.x[1] + step * dx[1], top.x[2] + step * dx[2]] as V3;
        const cur = { x: xn, ...actual(xn) };
        log.push(`  as flown try ${it + 1}: ${norm3(xn).toFixed(3)} m/s, passes at ${((cur.rp - R) / 1e3).toFixed(1)} km`);
        if (cur.err < top.err) {
          top = cur;
          step = 1;
        } else step *= 0.6;
      }
      x = top.x;
      log.push(`last trim as flown: ${norm3(x).toFixed(3)} m/s, passes at ${((top.rp - R) / 1e3).toFixed(1)} km`);
    }
    const w = withX(x);
    plan = w.plan;
    added.push({ index: w.index, t: tt, dv: norm3(x) });
    // Later trims (and the next burn) shift index: keep the earlier trims' indices right.
    for (const q of added.slice(0, -1)) if (q.index >= w.index) q.index++;
  }
  if (plan.epoch + plan.duration < T + DAY) plan = { ...plan, duration: T + 2 * DAY - plan.epoch };
  progress(m.id, n + 2, n + 2, 'replaying the trimmed plan');
  await yieldNow();
  const rr = replay(plan, m.missionId);
  const meas = measuredClosest(rr.events, target.body, aEnd);
  const hit = onTarget(meas, target.altitude);
  done({
    ok: true,
    message: meas ? `With ${added.length} trims, the closest approach as flown is ${(meas.altitude / 1e3).toFixed(1)} km altitude${meas.impact ? ' (enters the atmosphere / impacts)' : ''}` : `The replay shows no approach to ${target.body}`,
    plan, trims: added, separation, measured: meas ? { ...meas, outcome: rr.outcome } : null, predicted, onTarget: hit,
  });
}

/** Largest burn (m/s) seedSmallBurn seeds. */
const SEED_MAX_DV = 500;

/**
 * Seed for a small burn (#172): Newton on its delta-v vector (inertial, min-norm, capped steps; newton3) so the
 * flight is at the body at tRef, the burn kept centred where it is, in its own frame and engine. Returns the
 * seeded burn when it lands closer than the burn as given (null burn otherwise), with a stage report; null
 * for a big burn (a departure), which the corrector handles as before.
 */
function seedSmallBurn(b0: Burn, y0: Float64Array, t0: number, bi: number, tRef: number, tol: number, dryMass: number, rtol: number): { burn: Burn | null; report: StageReport } | null {
  const s = performance.now();
  const ve = b0.isp * G0_SEED;
  const m0 = y0[6];
  const mf = m0 - (b0.thrust / ve) * b0.duration;
  if (!(mf > 0)) return null;
  const dv0 = ve * Math.log(m0 / mf);
  if (!(dv0 < SEED_MAX_DV)) return null;
  // Frame basis at the state before the burn (the frame tracks the orbit; a correction lasts seconds to minutes).
  let basis: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (b0.frame.kind === 'orbital') {
    const c = new Float64Array(6);
    ephem.bodyState(b0.frame.body, t0, c);
    const r: V3 = [y0[0] - c[0], y0[1] - c[1], y0[2] - c[2]];
    const v: V3 = [y0[3] - c[3], y0[4] - c[4], y0[5] - c[5]];
    const u = (a: V3): V3 => { const n = norm3(a); return [a[0] / n, a[1] / n, a[2] / n]; };
    const cr = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const pg = u(v);
    const nm = u(cr(r, v));
    basis = [pg, nm, cr(pg, nm)];
  }
  const d = b0.direction;
  const dn = norm3(d);
  const x0: V3 = [0, 1, 2].map((k) => (dv0 * (d[0] * basis[0][k] + d[1] * basis[1][k] + d[2] * basis[2][k])) / dn) as V3;
  const center = b0.tStart + b0.duration / 2;
  const make = (x: V3): Burn => {
    const n = norm3(x);
    const duration = ((m0 * ve) / b0.thrust) * (1 - Math.exp(-n / ve));
    const local: V3 = [0, 1, 2].map((k) => x[0] * basis[k][0] + x[1] * basis[k][1] + x[2] * basis[k][2]) as V3;
    return { ...b0, tStart: center - duration / 2, duration, direction: local };
  };
  const tb = new Float64Array(6);
  const res = (x: V3) => {
    if (!(norm3(x) > 1e-6)) return [NaN, NaN, NaN];
    const y = flyToTarget(ephem, bi, y0, t0, tRef, tRef, [make(x)], { rtol, dryMass }).y;
    ephem.bodyState(bi, tRef, tb);
    return [y[0] - tb[0], y[1] - tb[1], y[2] - tb[2]];
  };
  const f0 = tryF(res, x0);
  const r = newton3(res, x0, tol, 15, 0.01, 100);
  const better = !!r && (!f0 || r.miss < norm3(f0));
  const report: StageReport = { label: 'Seed (delta-v vector)', converged: !!r && r.miss < tol, miss: r ? r.miss : NaN, iterations: r ? r.iterations : 0, evaluations: r ? 4 * r.iterations + 1 : 1, ms: performance.now() - s };
  return { burn: better ? make(r!.x) : null, report };
}

/** Pass side of each chain flyby toward the next body. */
const sidesOf = (r: ChainResult): number[] => r.flybys.map((f) => turnSide(f.vInfIn, f.vInfOut));

function chain(m: Extract<ToPlanner, { type: 'chain' }>): void {
  const t0 = performance.now();
  const opts = { legs: m.legs };
  let times = m.times;
  let r: ChainResult;
  let evaluations = 1;
  if (m.windowDays !== null) {
    const w = m.windowDays * DAY;
    const tw = m.tofWindows;
    const windows = tw ? m.times.map((t, i) => (i === 0 ? { start: t - w, end: t + w } : { start: tw[i - 1][0], end: tw[i - 1][1] })) : m.times.map((t) => ({ start: t - w, end: t + w }));
    const o = optimizeChain(ephem, BODY_DATA, m.seq, { windows, tof: !!tw }, opts);
    times = o.times;
    r = o.result;
    evaluations = o.evaluations;
  } else {
    r = evaluateChain(ephem, BODY_DATA, m.seq, m.times, opts);
    times = r.times;
  }
  let scan: number[][] | undefined;
  if (m.scan) {
    const { halfDays, steps, tof } = m.scan;
    scan = times.map((_, i) => {
      const row: number[] = [];
      for (let k = 0; k <= steps; k++) {
        const ts = times.slice();
        if (!tof) ts[i] = times[i] + (-halfDays + (2 * halfDays * k) / steps) * DAY;
        else {
          // Move encounter i (by a date offset for the first, by leg i's flight time for the others); later ones follow.
          const d = i === 0 ? (-halfDays + (2 * halfDays * k) / steps) * DAY : tof[i - 1][0] + ((tof[i - 1][1] - tof[i - 1][0]) * k) / steps - (times[i] - times[i - 1]);
          for (let j = i; j < ts.length; j++) ts[j] = times[j] + d;
        }
        let ok = true;
        for (let j = 1; j < ts.length; j++) if (!(ts[j] > ts[j - 1]) && !m.legs?.[j - 1]?.resonance) ok = false;
        const c = ok ? evaluateChain(ephem, BODY_DATA, m.seq, ts, opts) : null;
        row.push(c && c.ok && Number.isFinite(c.totalDv) ? c.totalDv : Infinity);
        evaluations++;
      }
      return row;
    });
  }
  post({ type: 'chain', id: m.id, times, result: r, sides: sidesOf(r), evaluations, ms: performance.now() - t0, scan });
}

/** Install chunks the main thread already has (the same bits as the core's own). */
function addChunks(chunks: readonly { k: number; coeffs: Float64Array }[]): void {
  for (const c of chunks) {
    if (!ephem.hasChunk(c.k)) ephem.addChunk(c.k, c.coeffs);
    engine.addChunk(c.k, c.coeffs);
  }
}

return { addChunks, porkchop, departure, correct, trims, chain, aborts };
}
