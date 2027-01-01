/**
 * Planner core: the planning aids (run in planner-worker.ts, off the main thread).
 *  - porkchop: Lambert grid in chunks with progress; cancel by message.
 *  - departure: the departure burn for a selected transfer from the real
 *    parking orbit of the current plan (planDeparture), as an ordinary node.
 *  - correct: the differential corrector on one burn of the plan toward a
 *    closest-approach altitude at a body, with the staging that is known to
 *    work, then the corrected plan flown with the scoring replay to measure
 *    the closest approach actually achieved. Cancel: the client terminates.
 *  - correction: the next trajectory correction toward an encounter, from the
 *    best estimate of the flight, with what it and what waiting would do (#207).
 *  - chain: flyby-chain plausibility (fixed dates or a date search).
 *  - leg: a leg of a flyby chain after a flyby, with the correction burn that takes the least (leg-solver.ts).
 *  - capture: the burn at a closest approach that leaves the ship in an orbit.
 *
 * Everything physical runs in the Rust core (`engine`): the propagations of the
 * planning code (core-propagate.ts, installed here), the scoring replays, and
 * the ephemeris chunks, which the Lambert grid and the planning code evaluate
 * here (seeded with the chunks the main thread's pool built; the rest the core
 * builds on demand).
 */
import { simulationStartOffset, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { addNode, addSeparation, burnToNode, dvMagnitude, nodesOf, removeNode, splitAcrossSeparation, stageAt, stageCutoffMass, updateNode } from './nodes';
import { vehicleStages } from './mission-layer';
import { burnPrecision } from '../mission/plan';
import { stageRows } from './vehicle';
import { BODIES, BODY_DATA, sourcedEphemeris, type Burn } from './physics';
import type { CoreEngine } from './core-engine';
import { corePropagator, type CorePropagateStats } from './core-propagate';
import { bForPeriapsis, bPlane, computePorkchopAsync, correctBurn, evaluateChain, findBody, flyable, flyToTarget, costAfter, optimizeChain, osculatingVInf, planDeparture, propagate, restOfChain, searchChainDates, memberOf, systemOf, setPropagator, turnSide, type BPlaneTarget, type ChainResult, type PositionTarget, type RestOfChain } from './planning-layer';
import { bandRuns } from './ahead';
import { BAND_SIGMAS, aimDistance, aimPoint, cross3, passOdds, passState, periapsisRadius, makeUp } from './pass';
import { leastNorm, jacobian, minNormStep, newton3, norm3, pseudoInverse, tryF, type LeastNorm } from './newton';
import { flybyAltitude } from './chain-apply';
import { burnAt, solveLeg, type LegBurn, type LegGoal, type LegSolution } from './leg-solver';
import { moonJobs, moonMemory } from './moon-job';
import { KNOWN, openVariance } from './tracking';
import type { CorrectionOption, FromPlanner, LegOption, StageReport, ToPlanner } from './protocol';
import { sandboxSpheres } from './core-ascent';
import { bPlaneAim, beforeBurn, flownTolerance, measuredClosest, nodeFromAbsBurn, onTarget, prefixPlan, sideOf, stagingOffsets, toAbsBurn } from './transfer';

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
   * parity check (core/ts/planner.vec.ts), which compares with the TypeScript planner from before the seed, and
   * for the campaign solver (test/helpers/chain-flight.ts), whose committed references were made before it.
   */
  seedSmallBurns?: boolean;
  /** What a chain's date search minimizes instead of its cost; only for the campaign solver (test/helpers/chain-flight.ts). */
  chainCost?: (r: ChainResult) => number;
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
/** What is known of the errors of the plan's flown burns (tracking.ts planningLevels): the next job plans from that. */
let known: number[] | null = null;
function setTracking(levels: number[] | null): void {
  known = levels;
  engine.setTracking(levels);
}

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

/**
 * How near to a body a flight is aimed at it, m: its sphere of influence. A moon whose sphere is inside it or hardly larger (Phobos,
 * Deimos, Mimas) has none that a craft could be in: three radii, and `turn`, its time around its planet, for stagingOffsets.
 */
function aimingAt(id: string): { soi: number; turn?: number } {
  const spheres = sandboxSpheres();
  if (!spheres) throw new Error('the sandbox spheres need the core (installAscentCore)');
  const soi = spheres.find((s) => s.body === id)?.radius;
  if (soi !== undefined) return { soi };
  const i = bodyIdx(id), about = BODY_DATA[i].parent;
  const orbit = about === undefined ? undefined : memberOf(systemOf(BODY_DATA, about), id);
  return orbit ? { soi: 3 * BODY_DATA[i].referenceRadius, turn: orbit.period } : { soi: 1e9 };
}

const ahead = (s: number) => (s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

async function correct(m: Extract<ToPlanner, { type: 'correct' }>): Promise<void> {
  try {
    await correctInner(m);
  } catch (e) {
    if (!(e instanceof StageFailed)) throw e;
    post({ type: 'correct', id: m.id, ok: false, message: `The corrector failed (${e.message}); the plan was left as it was.`, plan: null, stages: [], measured: null, predicted: null, side: null, onTarget: false, ms: 0 });
  }
}

async function correctInner(m: Extract<ToPlanner, { type: 'correct' }>): Promise<void> {
  const t0w = performance.now();
  const { plan, target } = m;
  const i = m.burn;
  const stages: StageReport[] = [];
  const fail = (message: string) => post({ type: 'correct', id: m.id, ok: false, message, plan: null, stages, measured: null, predicted: null, side: null, onTarget: false, ms: performance.now() - t0w });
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
  const { soi, turn } = aimingAt(target.body);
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
      throw new StageFailed(`${label}: ${/underflow/.test((e as Error).message) ? 'a trial trajectory ran into the body' : /stalls/.test((e as Error).message) ? 'in a trial the burn came to point along the radius, where its direction is not defined' : (e as Error).message}`);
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
    const probe = bAt(burn, tRef - (turn === undefined ? 2 * 3600 : stagingOffsets(soi, 0, turn).first));
    vinfGuess = probe.vinf;
    if (side === null) side = sideOf(probe.bt, probe.br);
  }
  if (!Number.isFinite(vinfGuess)) return fail(`the approach to ${target.body} is not hyperbolic (captured or too slow); the corrector needs a flyby`);
  const off = stagingOffsets(soi, vinfGuess, turn);
  const b = bForPeriapsis(R + target.altitude, vinfGuess, mu);
  const aim = bPlaneAim(b, side);
  progress(m.id, 2, 4, `B-plane ${ahead(off.first)} out`);
  await yieldNow();
  const r1 = stage(`B-plane ${ahead(off.first)} before`, burn, { body: bi, bt: aim.bt, br: aim.br, epoch: tRef - off.first, tPeri: tRef }, 1000);
  burn = r1.burn;
  const e1 = fly(burn, tRef);
  if (!Number.isFinite(e1.tClosest)) return fail('lost the encounter after the first B-plane stage; the plan was left as it was');
  // Stage 2: B-plane close in, at the actual approach time.
  progress(m.id, 3, 4, `B-plane ${ahead(off.second)} out`);
  await yieldNow();
  const vinf2 = bAt(burn, e1.tClosest - off.second).vinf;
  const b2 = Number.isFinite(vinf2) ? bForPeriapsis(R + target.altitude, vinf2, mu) : b;
  const aim2 = bPlaneAim(b2, side);
  const r2 = stage(`B-plane ${ahead(off.second)} before`, burn, { body: bi, bt: aim2.bt, br: aim2.br, epoch: e1.tClosest - off.second, tPeri: e1.tClosest }, 1000);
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
  // (A small moon is met again within hours or days, maybe nearer: this is about the pass aimed at.)
  const meas = measuredClosest(turn === undefined ? rr.events : rr.events.filter((e) => Math.abs(e.t - e2.tClosest) < turn / 2), target.body, burnEnd);
  post({
    type: 'correct', id: m.id, ok: true,
    message: meas ? `Closest approach in the replay: ${(meas.altitude / 1e3).toFixed(1)} km altitude${meas.impact ? ' (enters the atmosphere / impacts)' : ''}` : `The replay shows no approach to ${target.body}`,
    plan: next2, stages, measured: meas ? { ...meas, outcome: rr.outcome } : null, predicted: e2.closest - R, side, onTarget: onTarget(meas, target.altitude), ms: performance.now() - t0w,
  });
}

type V3 = [number, number, number];
type Cov2 = [[number, number], [number, number]];
type CorrectionResult = Extract<FromPlanner, { type: 'correction' }>;
type CorrectionOut = { ok: boolean; message: string } & Partial<Pick<CorrectionResult, 'verdict' | 'plan' | 'index' | 'at' | 'start' | 'dv' | 'precision' | 'separation' | 'tEnc' | 'before' | 'after' | 'options'>>;
const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Covariance of B-plane points over the band's flights, whose errors are at BAND_SIGMAS (as pass.ts passCovariance). */
function cov2(bs: readonly (readonly [number, number])[]): Cov2 {
  const m = [0, 1].map((k) => bs.reduce((s, b) => s + b[k], 0) / Math.max(1, bs.length));
  const el = (i: number, j: number) => bs.reduce((s, b) => s + (b[i] - m[i]) * (b[j] - m[j]), 0) / Math.max(1, bs.length) / (BAND_SIGMAS * BAND_SIGMAS);
  return [[el(0, 0), el(0, 1)], [el(1, 0), el(1, 1)]];
}
/**
 * Engine of the stage active at mission time t that fires a trim: the one with the smallest cutoff error
 * (plan.ts burnPrecision), among those that give at least 0.01 m/s^2 (a 30 m/s trim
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

// -- The next correction (#207) ----------------------------------------------
//
// One trajectory correction toward the next encounter, from the best estimate of the flight (tracking.ts: never the true
// path, never an error still to come), at the time the player picks. Its delta-v vector is solved by Newton steps on the
// encounter's B-plane (B.T, B.R), with an altitude secant, as the corrector's stages do. With it come the numbers to
// decide by: how far off the pass can be without it and with it (pass.ts: 95 %, from what tracking has left open and the
// correction's own execution error), and the same for later times, since waiting makes the picture sharper and the
// correction dearer.

async function correction(m: Extract<ToPlanner, { type: 'correction' }>): Promise<void> {
  const t0w = performance.now();
  const log: string[] = [];
  const done = (o: CorrectionOut) =>
    post({ type: 'correction', id: m.id, ok: o.ok, message: o.message, verdict: o.verdict ?? null, plan: o.plan ?? null, index: o.index ?? -1, at: o.at ?? NaN, start: o.start ?? NaN, dv: o.dv ?? NaN, precision: o.precision ?? NaN, separation: o.separation ?? null, tEnc: o.tEnc ?? NaN, before: o.before ?? null, after: o.after ?? null, options: o.options ?? [], log, ms: performance.now() - t0w });
  try {
    await correctionInner(m, log, done);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!(e instanceof StageFailed) && !/underflow/.test(msg)) throw e;
    done({ ok: false, message: `The correction could not be solved (${/underflow/.test(msg) ? 'a trial trajectory ran into the body' : msg}); the plan was left as it was.` });
  }
}

async function correctionInner(m: Extract<ToPlanner, { type: 'correction' }>, log: string[], done: (o: CorrectionOut) => void): Promise<void> {
  const { target, now } = m;
  const bi = bodyIdx(target.body);
  const name = BODY_DATA[bi].name;
  const R = BODY_DATA[bi].referenceRadius;
  const mu = ephem.gm[bi];
  const { soi, turn } = aimingAt(target.body);
  const want = R + target.altitude;
  const old = m.replace !== null ? m.plan.burns[m.replace] : undefined;
  if (old && old.seed !== undefined) return done({ ok: false, message: 'That burn has already been flown.' });
  const oldAt = old ? nodesOf(m.plan)[m.replace!].node.t : null;
  const { now: _now, ...unclocked } = old ? removeNode(m.plan, m.replace!) : m.plan;
  void _now;
  const whole: MissionPlan = unclocked;
  const epoch = whole.epoch;
  const flown = whole.burns.filter((b) => b.seed !== undefined);
  const lastFlown = flown[flown.length - 1];
  const earliest = Math.max(now, lastFlown ? lastFlown.start + lastFlown.duration : simulationStartOffset(whole.start));
  const sc = vehicleStages(whole).length - 1;
  const soonest = earliest + (stageAt(whole, earliest + 600) < sc ? 1200 : 600);
  let at = Math.max(m.at ?? oldAt ?? soonest, soonest);
  const rtol = Math.min(whole.rtol, 1e-11);
  const ahead = whole.burns.slice(flown.length);
  const sooner = ahead.find((b) => b.start < at);
  if (sooner) return done({ ok: false, message: `${old ? 'Another burn' : `Burn #${whole.burns.indexOf(sooner) + 1}`} fires before then. A correction starts from a known flight: choose an earlier time, or fly that burn first.` });

  progress(m.id, 0, 4, 'the flight as it is known now');
  await yieldNow();
  // The encounter with no further burns, by the estimate. The flight has to reach it: the plan may end before.
  const tFar = Math.max(epoch + whole.duration, (target.tArr ?? 0) + 30 * DAY);
  const coast: MissionPlan = { ...whole, burns: flown, separations: (whole.separations ?? []).filter((s) => s.time <= earliest), duration: tFar - epoch, ...(flown.length ? { now: Math.min(now, tFar - epoch) } : {}) };
  if (whole.separations === undefined) delete (coast as { separations?: unknown }).separations;
  const est = engine.replayFull(coast, m.missionId, missionById(m.missionId)?.def ?? null, 2);
  const tA = epoch + earliest;
  // The pass to aim at: the one nearest the planned date, else the first one ahead.
  const passes = est.result.events.filter((e) => e.body === target.body && e.t > tA + 600 && (e.kind === 'periapsis' || e.kind === 'impact' || e.kind === 'atmosphere-entry'));
  const tWant = target.tArr;
  const pass = tWant !== null ? [...passes].sort((a, b) => Math.abs(a.t - tWant) - Math.abs(b.t - tWant))[0] : passes[0];
  let T0 = pass?.t ?? NaN;
  if (!pass) {
    const s = stateBefore(coast, flown.length, earliest + 60);
    T0 = flyToTarget(ephem, bi, s.y, s.t, tWant !== null ? tWant + 30 * DAY : tFar, tWant ?? tFar, [], { searchFrom: s.t + 600, rtol }).tClosest;
  }
  if (!Number.isFinite(T0) || T0 < tA + 1800) return done({ ok: false, message: `No approach to ${name} found ahead: a correction needs a flight that gets near it. Plan a burn toward it first.` });
  if (!(epoch + at < T0 - 900)) return done({ ok: false, message: `That is too late: the closest approach to ${name} comes first.` });
  const between = ahead.find((b) => epoch + b.start < T0 - 1.5 * stagingOffsets(soi, 3000, turn).first && epoch + b.start < T0 - 6 * 3600);
  if (between) return done({ ok: false, message: `Burn #${m.plan.burns.indexOf(between) + 1} is planned before the encounter with ${name}. Re-aim that burn instead, or remove it first.` });

  // What tracking has left open: the pass over the band's flights, and how much of it later times still leave.
  const levels = known ?? [];
  const from = levels.findIndex((l) => l !== KNOWN);
  const open = levels.filter((l) => l !== KNOWN).length;
  const earth = bodyIdx('earth');
  const relEarth = engine.relative(earth, tA - 3600, T0, 20_000);
  const left = (ts: readonly number[]) => (open ? openVariance(relEarth, epoch + now, ts.map((t) => epoch + t)) : ts.map(() => 0));
  const relEst = engine.relative(bi, Math.max(tA, T0 - 10 * DAY), T0 + 10 * DAY, 4000);
  const p0 = passState(relEst, T0);
  const b0 = p0 && aimPoint(p0.r, p0.v, mu);
  if (!p0 || !b0 || !Number.isFinite(b0.w)) return done({ ok: false, message: `The flight is in orbit around ${name}, not on its way to a pass. Plan the burn by hand.` });
  /** Speed of the approach far out (about the body), m/s. */
  const speed = Math.sqrt(Math.max(2 * b0.e, 100 ** 2));
  const far = tWant !== null && Math.hypot(...p0.r) > 3 * soi;
  const alt0 = pass ? (pass.kind !== 'periapsis' ? periapsisRadius(cross3(p0.r, p0.v), b0.e, mu) - R : pass.altitude) : Math.hypot(...p0.r) - R;
  let cov0: Cov2 = [[0, 0], [0, 0]];
  if (open) {
    const runs = bandRuns(open);
    const bs: [number, number][] = [];
    for (let r = 0; r < runs; r++) {
      if (!engine.cone(coast, from, r, T0 + 10 * DAY, 400_000, 2, runs)) continue;
      const q = passState(engine.relative(bi, Math.max(tA, T0 - 20 * DAY), T0 + 10 * DAY, 4000), T0);
      const b = q && aimPoint(q.r, q.v, mu);
      // (In the estimate's scale, should one flight be just bound and another not.)
      if (b && Number.isFinite(b.bt)) bs.push([(b.bt * b.w) / b0.w, (b.br * b.w) / b0.w]);
      if (r % 4 === 3) await yieldNow();
    }
    cov0 = cov2(bs);
  }
  const w2 = b0.w * b0.w;
  const oddsAt = (b: readonly [number, number], altitude: number, c: Cov2, asked: number) =>
    passOdds({ h: [b0.w * b[0], b0.w * b[1], 0], e: b0.e, altitude }, [[w2 * c[0][0], w2 * c[0][1], 0], [w2 * c[1][0], w2 * c[1][1], 0], [0, 0, 0]], mu, R, asked);
  const seen = oddsAt([b0.bt, b0.br], alt0, cov0, alt0);
  const side = target.theta ?? sideOf(b0.bt, b0.br);
  const aim0 = bPlaneAim(aimDistance(want, b0, mu), side);
  /** What the miss is about to cost after the pass, toward the next stop. */
  const later = (b: readonly [number, number], c: Cov2) => (m.nextStop === null ? null : makeUp({ bt: b[0], br: b[1], w: b0.w, e: b0.e }, aim0, c, mu));
  const before = { later: later([b0.bt, b0.br], cov0), altitude: alt0, t: T0, within: seen.within, off: oddsAt([b0.bt, b0.br], alt0, cov0, target.altitude).within, hit: seen.hit };
  log.push(`estimate: ${(alt0 / 1e3).toFixed(0)} km altitude ±${(before.within / 1e3).toFixed(0)} km at +${((T0 - epoch) / DAY).toFixed(2)} d`);

  /** The flight with a burn of delta-v x (ICRF) at mission time tt. */
  const setup = (tt: number) => {
    let base: MissionPlan = { ...whole, burns: flown, duration: tFar - epoch };
    let separation: number | null = null;
    if (stageAt(base, tt) < sc) {
      const tSep = Math.max(earliest + 60, tt - 600);
      const sp = addSeparation(base, tSep);
      if (!('error' in sp)) { base = sp.plan; separation = tSep; }
    }
    const until = tt - Math.min(300, (tt - earliest) / 2);
    const { y: y0, t: t0 } = stateBefore({ ...base, ...(flown.length ? { now: Math.min(now, until) } : {}) }, flown.length, until);
    const eng = trimEngine(base, tt, y0[6]);
    const withX = (x: V3) => addNode(base, { t: tt, dv: [x[0], x[1], x[2]], frame: { kind: 'inertial' }, engine: eng });
    const one = withX([0.01, 0, 0]);
    const dry = stageCutoffMass(one.plan, one.index);
    const burnsOf = (x: V3): Burn[] => (norm3(x) < 1e-9 ? [] : [toAbsBurn(withX(x).plan, one.index, bodyIdx) as Burn]);
    const rel = (x: V3, tq: number) => {
      const yq = flyToTarget(ephem, bi, y0, t0, tq, tq, burnsOf(x), { rtol, dryMass: dry }).y;
      const b = new Float64Array(6);
      ephem.bodyState(bi, tq, b);
      return aimPoint([yq[0] - b[0], yq[1] - b[1], yq[2] - b[2]], [yq[3] - b[3], yq[4] - b[4], yq[5] - b[5]], mu);
    };
    const offset = (x: V3, tq: number): number[] => {
      const yq = flyToTarget(ephem, bi, y0, t0, tq, tq, burnsOf(x), { rtol, dryMass: dry }).y;
      const b = new Float64Array(6);
      ephem.bodyState(bi, tq, b);
      // (Aimed beside the body, as the corrector does: a trial must not fly through it.)
      return [yq[0] - b[0], yq[1] - b[1] + 10 * R * Math.sin(OBLIQUITY), yq[2] - b[2] - 10 * R * Math.cos(OBLIQUITY)];
    };
    const fly = (x: V3, T: number) => {
      const span = T - epoch - tt;
      for (const past of [Math.min(10 * DAY, 0.5 * span), 0.05 * span]) {
        try {
          return flyToTarget(ephem, bi, y0, t0, T + past, T, burnsOf(x), { searchFrom: epoch + tt + 600, rtol, dryMass: dry });
        } catch { /* it ends in a body: less far */ }
      }
      // Into this one: the pass it would make, from a little before.
      const p = rel(x, T - Math.min(stagingOffsets(soi, speed, turn).second, 0.25 * span));
      const b = p.w * Math.hypot(p.bt, p.br);
      return { closest: periapsisRadius([b, 0, 0], p.e, mu), tClosest: T - Math.min(stagingOffsets(soi, speed, turn).second, 0.25 * span) + p.dtPeri };
    };
    /** B-plane miss at Tb; the arrival time is free unless `hold` (near a 180-degree transfer holding it is nearly singular). */
    const res = (Tb: number, Tp: number, aim: { bt: number; br: number }, hold: boolean) => (x: V3) => {
      const p = rel(x, Tb);
      if (!(Math.abs(Tb + p.dtPeri - Tp) < Math.max(3 * DAY, 0.2 * (Tp - epoch - tt)))) return [NaN, NaN];
      return hold ? [p.bt - aim.bt, p.br - aim.br, speed * (Tb + p.dtPeri - Tp)] : [p.bt - aim.bt, p.br - aim.br];
    };
    const precision = burnPrecision(vehicleStages(base)[stageAt(base, tt)].engines[eng], y0[6], 0).along;
    return { base, separation, withX, rel, offset, fly, res, eng, mass: y0[6], stage: stageAt(base, tt), precision };
  };
  type Setup = ReturnType<typeof setup>;
  /** First stage: the B-plane well before the encounter. Enough for the numbers of a later correction. */
  const coarse = (s: Setup, tt: number, hold: boolean, aimAt: (Tb: number) => { bt: number; br: number } = () => aim0) => {
    const off = stagingOffsets(soi, speed, turn).first;
    let T = hold ? tWant! : T0;
    let x: V3 = [0, 0, 0];
    if (far) {
      // Nowhere near: first to the body at the planned date, then the aim point.
      const r = newton3((u) => s.offset(u, tWant!), x, Math.min(20000e3, soi / 10), 25, 0.01, 300);
      log.push(`far stage: ${r ? `${(r.miss / 1e3).toFixed(0)} km after ${r.iterations}, ${norm3(r.x).toFixed(1)} m/s` : 'failed'}`);
      if (!r || r.miss > soi) return null;
      x = r.x;
      T = tWant!;
    }
    for (let k = 0; ; k++) {
      const Tb = Math.max(Math.min(hold ? T0 : T, T) - off, epoch + tt + 0.5 * (T - epoch - tt));
      const f = s.res(Tb, T, aimAt(Tb), hold);
      const r = newton3(f, x, 1e3);
      if (!r) return null;
      x = r.x;
      // Bringing in a far miss moves the encounter by hours or days: aim again across the approach as it is now.
      const T1 = Tb + s.rel(x, Tb).dtPeri;
      if (!hold && k < 4 && Math.abs(T1 - T) > 0.1 * off) { T = T1; continue; }
      // (Progress stalls on the noise floor below a kilometer or so; far above it there is no solution.)
      if (r.miss > 0.05 * want) { log.push(`B-plane ${((T - Tb) / 3600).toFixed(0)} h out: ${(r.miss / 1e3).toFixed(0)} km off, ${norm3(x).toFixed(1)} m/s`); return null; }
      const J = jacobian((u) => f(u).slice(0, 2), x, r.f.slice(0, 2), 0.01);
      return J && { x, J, T: hold ? T : T1, Tb };
    }
  };
  /** Covariance of the pass left by the correction's own execution error. */
  const ownError = (s: Setup, J: number[][], x: V3): Cov2 => {
    const n = norm3(x);
    const u = n > 0 ? x.map((v) => v / n) : [1, 0, 0];
    const e = vehicleStages(s.base)[s.stage].engines[s.eng];
    const p = burnPrecision(e, s.mass * Math.exp(-n / (e.isp * G0_SEED)), n);
    const a2 = p.along * p.along, c2 = p.across * p.across;
    const S = [0, 1, 2].map((i) => [0, 1, 2].map((j) => c2 * (i === j ? 1 : 0) + (a2 - c2) * u[i] * u[j]));
    const el = (i: number, j: number) => [0, 1, 2].reduce((q, a) => q + [0, 1, 2].reduce((w, b) => w + J[i][a] * S[a][b] * J[j][b], 0), 0);
    return [[el(0, 0), el(0, 1)], [el(1, 0), el(1, 1)]];
  };
  /** When a correction x ignites: it is centered on the time it is worked out for. */
  const ignition = (q: Setup, x: V3): number => {
    const r = q.withX(x);
    return r.plan.burns[r.index].start;
  };
  const aimB: [number, number] = [aim0.bt, aim0.br];
  const oddsAfter = (altitude: number, c: Cov2) => oddsAt(aimB, altitude, c, target.altitude);
  const plus = (a: Cov2, b: Cov2, k: number): Cov2 => [[a[0][0] + k * b[0][0], a[0][1] + k * b[0][1]], [a[1][0] + k * b[1][0], a[1][1] + k * b[1][1]]];

  progress(m.id, 1, 4, 'the correction');
  await yieldNow();
  let s = setup(at);
  let c = coarse(s, at, false);
  if (!c) throw new StageFailed(Math.hypot(...p0.r) > 3 * soi ? `the flight goes nowhere near ${name}, and no small burn changes that: plan a transfer first` : `no burn at that time brings the pass to ${(target.altitude / 1e3).toFixed(0)} km; try another time or another pass side`);
  // With another stop after this one, arriving at the planned time is worth what being late there would cost to make up.
  let hold = false;
  if (m.nextStop !== null && tWant !== null && m.nextStop > tWant + DAY) {
    const free = s.fly(c.x, T0);
    const late = Math.abs((Number.isFinite(free.tClosest) ? free.tClosest : T0) - tWant);
    const onTime = late > 60 ? coarse(s, at, true) : null;
    const makeUp = (speed * late) / (m.nextStop - tWant);
    log.push(`arrival ${(late / 3600).toFixed(2)} h off the plan, about ${makeUp.toFixed(2)} m/s to make up later; on time ${onTime ? norm3(onTime.x).toFixed(2) : '-'} against ${norm3(c.x).toFixed(2)} m/s`);
    if (onTime && norm3(onTime.x) < norm3(c.x) + makeUp) { c = onTime; hold = true; }
  }
  // It must not ignite before the clock (a long burn centered soon after now).
  const node = () => nodesOf(s.withX(c!.x).plan)[s.withX(c!.x).index];
  for (let k = 0; k < 4; k++) {
    const lag = earliest + (s.separation !== null ? 120 : 30) - node().burn.start;
    if (norm3(c.x) < 0.01 || lag <= 0) break;
    at += lag + 60;
    s = setup(at);
    c = coarse(s, at, hold);
    if (!c) throw new StageFailed('no burn this soon reaches it; choose a later time');
  }
  // Close in: the B-plane a few hours out, then an altitude secant on |B| against the flown periapsis.
  progress(m.id, 2, 4, 'the pass');
  await yieldNow();
  const closeIn = (from: { x: V3; T: number }): { rp: number; x: V3; t: number } | null => {
    let x = from.x;
    const T = s.fly(x, from.T).tClosest;
    if (!Number.isFinite(T)) return null;
    const Tb = Math.max(T - stagingOffsets(soi, speed, turn).second, epoch + at + 0.5 * (T - epoch - at));
    const near = s.rel(x, Tb);
    let bMag = aimDistance(want, Number.isFinite(near.w) ? near : b0, mu);
    const tried: { b: number; rp: number; x: V3; t: number }[] = [];
    const byErr = () => [...tried].sort((u, w) => Math.abs(u.rp - want) - Math.abs(w.rp - want));
    for (let q = 0; q < 7; q++) {
      const rq = newton3(s.res(Tb, hold ? from.T : T, bPlaneAim(bMag, side), hold), x, 200);
      const eq = rq && s.fly(rq.x, T);
      if (!rq || !Number.isFinite(eq!.closest)) break;
      tried.push({ b: bMag, rp: eq!.closest, x: rq.x, t: eq!.tClosest });
      const [a0, a1] = byErr();
      if (Math.abs(a0.rp - want) < Math.max(500, 0.002 * target.altitude)) break;
      const slope = a1 && a1.rp !== a0.rp ? (a1.b - a0.b) / (a1.rp - a0.rp) : a0.b / a0.rp;
      bMag = Math.max(0.2 * a0.b, Math.min(5 * a0.b, a0.b - slope * (a0.rp - want)));
      x = a0.x;
    }
    return byErr()[0] ?? null;
  };
  let best = closeIn(c);
  if (!best) throw new StageFailed(`the flight would not pass ${name}, or the close-in stage failed`);
  // The first aim was a two-body one, and where another body bends the approach (the Earth, near the Moon) it asked for more
  // than the pass needs; closing in from there keeps the detour. So once more from no burn at all, aimed where this one
  // crosses the plane, as long as that is cheaper and as close.
  for (let q = 0; q < 3; q++) {
    const found = best;
    const again = coarse(s, at, hold, (Tb) => s.rel(found.x, Tb));
    if (!again || norm3(again.x) > 0.98 * norm3(found.x)) break;
    const b = closeIn(again);
    if (!b || norm3(b.x) > 0.98 * norm3(found.x) || Math.abs(b.rp - want) > Math.max(500, 0.002 * target.altitude, Math.abs(found.rp - want))) break;
    c = again;
    best = b;
  }
  const { x, t: T } = best;
  const dv = norm3(x);
  const [share] = left([at]);
  const own = ownError(s, c.J, x);
  // The burn is worked out from what is known now and keeps all of today's doubt, also when it fires later: what
  // tracking finds out until then only helps if it is worked out again (`again`).
  const left0 = plus(own, cov0, 1);
  const odds = oddsAfter(best.rp - R, left0);
  const after = { later: later(aimB, left0), altitude: best.rp - R, t: T, within: odds.within, hit: odds.hit, tracking: oddsAfter(target.altitude, cov0).within, own: oddsAfter(target.altitude, own).within, again: oddsAfter(target.altitude, plus(own, cov0, share)).within };

  // The same for other times. Each aims where the flight with the burn above crosses that plane: so far out, other
  // bodies still bend it (the Earth near the Moon), and a two-body aim point there would be another pass.
  const crossing = (Tb: number) => s.rel(x, Tb);
  const span = T0 - epoch - soonest;
  const all = [0, ...[1, 3, 6, 12, 24, 48, 72, 120, 240, 480, 720, 1440, 2400, 4800, 9600, 19200].map((h) => h * 3600).filter((d) => d < 0.9 * span)].map((d) => soonest + d);
  const times = all.length <= 6 ? all : [0, 1, 2, 3, 4, 5].map((i) => all[Math.round((i * (all.length - 1)) / 5)]);
  const options: CorrectionOption[] = [];
  const shares = left(times);
  for (let i = 0; i < times.length; i++) {
    progress(m.id, 3, 4, `what waiting would do (${i + 1} of ${times.length})`);
    await yieldNow();
    if (ahead.some((b) => b.start < times[i])) break;
    try {
      const si = setup(times[i]);
      const ci = coarse(si, times[i], hold, crossing);
      if (!ci) continue;
      // What tracking finds out until then changes the correction: by as much as it is still unsure of now.
      const [g, h] = [minNormStep(ci.J, [1, 0]), minNormStep(ci.J, [0, 1])];
      const k = 1 - shares[i];
      const extra = g && h ? k * (cov0[0][0] * dot3(g, g) + 2 * cov0[0][1] * dot3(g, h) + cov0[1][1] * dot3(h, h)) : 0;
      const n = norm3(ci.x);
      const left1 = plus(ownError(si, ci.J, ci.x), cov0, shares[i]);
      options.push({ at: times[i], start: ignition(si, ci.x), dv: Math.sqrt(n * n + Math.max(0, extra)), within: oddsAfter(target.altitude, left1).within, later: later(aimB, left1) });
    } catch (e) {
      if (!/underflow/.test(String(e))) throw e;
    }
  }

  const tol = flownTolerance(target.altitude);
  // (Closer is still worth it when it saves more than it takes after the pass.)
  const saves = (before.later ?? 0) - (after.later ?? 0) - dv;
  const verdict = before.off <= tol && saves < 1 ? 'fine' : dv < 2 * s.precision ? 'small' : after.within > 0.7 * before.off && saves < 1 ? 'wait' : 'worth';
  log.push(`${dv.toFixed(3)} m/s at +${(at / DAY).toFixed(2)} d (${verdict}${hold ? ', on time' : ''}): off by up to ${(before.off / 1e3).toFixed(0)} km before, ${(after.within / 1e3).toFixed(0)} km after (tracking ${(after.tracking / 1e3).toFixed(0)}, its own error ${(after.own / 1e3).toFixed(0)}); estimate ${((best.rp - R) / 1e3).toFixed(1)} km`);
  const out = { verdict, at, start: ignition(s, x), dv, precision: s.precision, separation: s.separation, tEnc: T, before, after, options } as const;
  // Nothing the engine cannot do, and no burn for nothing.
  if (verdict === 'fine' || dv < 2 * s.precision || dv < 0.01) return done({ ok: true, message: '', ...out });
  // The burns ahead keep their nodes; one at the closest approach (a capture) moves with it.
  const moved = T - (tWant ?? T0);
  let plan: MissionPlan = s.withX(x).plan;
  const infos = nodesOf(old ? removeNode(m.plan, m.replace!) : m.plan).slice(flown.length);
  if (epoch + plan.duration !== epoch + whole.duration) plan = { ...plan, duration: whole.duration };
  for (const n of infos) {
    const near = Math.abs(epoch + n.node.t - T) < Math.max(12 * 3600, 2 * Math.abs(moved));
    plan = addNode(plan, near ? { ...n.node, t: n.node.t + moved } : n.node).plan;
  }
  if (epoch + plan.duration < T + DAY) plan = { ...plan, duration: T + 2 * DAY - epoch };
  if (m.plan.now !== undefined) plan = { ...plan, now: m.plan.now };
  const index = nodesOf(plan).findIndex((n) => n.burn.seed === undefined);
  done({ ok: true, message: '', ...out, plan, index });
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

// -- A leg of a flyby chain ----------------------------------------------------

/** Days (ticks of the system, planning/system.ts) after a flyby at which a correction is tried, and shares of the leg. */
const LEG_DAYS = [10, 30, 60, 90];
const LEG_SHARES = [0.25, 0.4, 0.55];

/** Price of being late when an arrival date is to be held, m/s: 2 km/s a day (a tick, at the system's speeds), so it is met to minutes. */
const HELD = 2000;
/** A second way to fly a leg is kept when it should not take more than this beyond the best in the end, m/s. */
const CLOSE = 400;

async function leg(m: Extract<ToPlanner, { type: 'leg' }>): Promise<void> {
  const t0w = performance.now();
  const { plan } = m;
  const { seq, at } = m.chain;
  const last = at + 1 === seq.length - 1;
  const body = seq[at + 1];
  const tFlyby = m.chain.times[at];
  const bi = bodyIdx(body);
  const R = BODY_DATA[bi].referenceRadius;
  const name = BODIES.find((b) => b.id === body)?.name ?? body;
  const spheres = sandboxSpheres();
  if (!spheres) throw new Error('the sandbox spheres need the core (installAscentCore)');
  const n = plan.burns.length;
  const rtol = Math.min(plan.rtol, 1e-11);
  const tried: Extract<FromPlanner, { type: 'leg' }>['tried'] = [];
  progress(m.id, 0, 4, 'the flight after the flyby');
  // The best dates from here on, given when the ship really passed. What is asked of a pass is what fits its date.
  const { center, tick, speed } = systemOf(BODY_DATA, m.chain.central);
  const held = (HELD * speed) / tick;
  const settings = { arrivalOrbit: m.arrivalOrbit };
  const sphere = (id: string) => spheres.find((s) => s.body === id)?.radius ?? 1e9;
  const flown = { ...m.chain, soi: seq.map(sphere), arrival: BODY_DATA[bodyIdx(seq[seq.length - 1])].referenceRadius + m.arrival };
  type Aim = { altitude: number; theta: number | null; goal: LegGoal; rest: RestOfChain; result: ChainResult };
  const aimOf = (rest: RestOfChain, late?: number): Aim | null => {
    const { result, times } = rest;
    if (!result) return null;
    const f = last ? null : result.flybys[at];
    const altitude = f ? flybyAltitude(f) : m.arrival;
    if (altitude === null) return null;
    const theta = f ? turnSide(f.vInfIn, f.vInfOut) : null;
    const { v2 } = result.legs[at];
    const v = result.states[at + 1];
    const goal: LegGoal = { body: bi, mu: ephem.gm[bi], radius: R, soi: sphere(body), rp: R + altitude, theta, t: times[at + 1], vInf: [v2[0] - v[3], v2[1] - v[4], v2[2] - v[5]], next: last ? null : times[at + 2], late, tick };
    return { altitude, theta, goal, rest, result };
  };
  const first = aimOf(restOfChain(ephem, BODY_DATA, flown, settings));
  const done = (o: Partial<Extract<FromPlanner, { type: 'leg' }>> & { ok: boolean; message: string }) => post({ type: 'leg', id: m.id, options: [], burn: null, tried, ms: performance.now() - t0w, ...o });
  if (!first) return done({ ok: false, message: 'from here the rest of the chain cannot be flown' });
  const { goal } = first;
  const as = (a: Aim) => ({ asked: a.altitude, rest: { times: a.rest.times, legs: a.rest.legs } });
  const options: LegOption[] = [];
  const span = goal.t - tFlyby;
  const longer = { ...plan, duration: Math.max(plan.duration, goal.t + 2 * tick - plan.epoch) };
  const free = tFlyby + Math.min(tick, 0.05 * span);
  const after = stateBefore(longer, n, free - plan.epoch);
  const from = bodyIdx(seq[at]);
  /** Burns between the passes are relative to what the chain goes around. */
  const about = { kind: 'orbital', body: bodyIdx(center.id) } as const;
  const stageOf = (t: number) => vehicleStages(longer)[stageAt(longer, t - plan.epoch)].engines[0];
  /** What the rest takes from an arrival at t on. */
  const restAt = (t: number) => (last && m.arrivalOrbit.kind === 'flyby' ? 0 : restOfChain(ephem, BODY_DATA, { ...flown, times: first.rest.times.map((q, i) => (i === at + 1 ? t : q)), legs: first.rest.legs, met: true }, settings).cost);
  // Perhaps the flight passes as asked already.
  try {
    const e = flyToTarget(ephem, bi, after.y, after.t, goal.t + 5 * tick, goal.t, [], { rtol, searchFrom: goal.t - Math.min(60 * tick, 0.3 * span) });
    if (Math.abs(e.closest - goal.rp) < 0.5 * flownTolerance(first.altitude)) {
      const tb = e.tClosest - tick / 4;
      const { y } = flyToTarget(ephem, bi, after.y, after.t, tb, tb, [], { rtol });
      const b = new Float64Array(6);
      ephem.bodyState(bi, tb, b);
      const p = aimPoint([y[0] - b[0], y[1] - b[1], y[2] - b[2]], [y[3] - b[3], y[4] - b[4], y[5] - b[5]], goal.mu);
      const side = sideOf(p.bt, p.br);
      const rr = replay({ ...longer, duration: Math.max(longer.duration, e.tClosest + 2 * tick - plan.epoch) }, m.missionId);
      const meas = measuredClosest(rr.events, body, tFlyby + 0.5 * span);
      if (onTarget(meas, first.altitude) && (goal.theta === null || Math.cos(((side - goal.theta) * Math.PI) / 180) > 0.998)) {
        return done({ ok: true, message: '', options: [{ plan: longer, burn: null, days: null, measured: { ...meas!, outcome: rr.outcome }, side, after: restAt(meas!.t), ...as(first) }] });
      }
    }
  } catch { /* it ends in a body: not as asked */ }
  /** A burn at a time, for an aim. `near`: one that does nearly that. */
  type Way = { days: number; solve(g: LegGoal, near?: readonly number[]): LegSolution | null };
  const ways: Way[] = [];
  const left = first.result.flybys[at - 1];
  const burnAtFlyby = left ? Math.sign(left.mismatch) * left.periapsisDv : 0;
  // A burn the chain has at the flyby itself does most there; a small one is only what the planets' real pull leaves.
  if (Math.abs(burnAtFlyby) > 20) {
    const engine = stageOf(tFlyby);
    const before = plan.burns[n - 1];
    const lead = Math.max(tick / 8, 2 * burnAt(0, [burnAtFlyby, 0, 0], after.y[6], engine, about).duration);
    const t = Math.max(tFlyby - plan.epoch - lead, before ? before.start + before.duration + 60 : -Infinity);
    const start = stateBefore(longer, n, t);
    ways.push({ days: 0, solve: (g, near) => solveLeg(ephem, start, tFlyby, engine, { kind: 'orbital', body: from }, g, rtol, near ?? [burnAtFlyby, 0, 0], null, !!near) });
  }
  const shortest = Math.min(2 * tick, 0.1 * span);
  for (const d of [...new Set([shortest, ...LEG_DAYS.map((q) => q * tick), ...LEG_SHARES.map((q) => q * span)])].filter((q) => q <= 0.6 * span).sort((x, y) => x - y)) {
    ways.push({ days: d / tick, solve: (g, near) => solveLeg(ephem, after, tFlyby + d, stageOf(tFlyby + d), about, g, rtol, near, null, !!near) });
  }
  type Found = { way: Way; s: LegSolution; aim: Aim; total: number };
  const found: Found[] = [];
  const planned = last && Math.abs(goal.t - m.chain.times[at + 1]) > 5 * tick ? aimOf(restOfChain(ephem, BODY_DATA, { ...flown, met: true }, settings)) : null;
  const tryable = m.near ? ways.filter((w) => m.near!.some((q) => Math.abs(q.days - w.days) < 0.1)) : ways;
  const some = tryable.length ? tryable : ways;
  // The burn at the flyby, then from the longest of the fixed waits outward, then inward. A leg that takes far more than the
  // best only gets dearer that way, and past two waits that cannot be solved there is seldom one that can.
  const waits = some.filter((w) => w.days);
  const mid = Math.max(0, waits.filter((w) => w.days <= LEG_DAYS[LEG_DAYS.length - 1]).length - 1);
  let count = 0;
  let enough = false;
  for (const [side, group] of [some.filter((w) => !w.days), waits.slice(mid), waits.slice(0, mid).reverse()].entries()) {
    let without = 0;
    for (const way of group) {
      if (enough || (without === 2 && (side === 2 || found.length))) break;
      progress(m.id, 1 + count++ / some.length, 4, way.days ? `a correction ${tick === DAY ? `${Math.round(way.days)} days` : `${((way.days * tick) / 3600).toFixed(0)} h`} after the flyby` : 'the burn at the flyby');
      await yieldNow();
      const near = m.near?.find((q) => Math.abs(q.days - way.days) < 0.1)?.dv;
      const s = way.solve(goal, near);
      // (At the last stop, where the date is free, a dear burn ends in one of several places: also from where the plan has it.)
      const s2 = planned && !way.days ? way.solve(planned.goal) : null;
      tried.push({ days: way.days, dv: s || s2 ? Math.min(s?.cost ?? Infinity, s2?.cost ?? Infinity) : null, burn: (s ?? s2)?.dv });
      if (s2) found.push({ way, s: s2, aim: planned!, total: s2.cost + restAt(s2.tPass) });
      if (!s) { without++; continue; }
      without = 0;
      found.push({ way, s, aim: first, total: s.cost + restAt(s.tPass) });
      // (It does not get cheaper than that by enough to matter.)
      enough = s.cost < 2;
      if (s.cost > 2 * Math.min(...found.map((q) => q.s.cost)) + 50) break;
    }
  }
  tried.sort((a, b) => a.days - b.days);
  const order = () => found.sort((a, b) => a.total - b.total);
  order();
  // Those were free to arrive when it is cheapest for this leg alone. With another stop to come, what a day costs there
  // counts too: the burn is close to linear in the date, so two of them tell what any date takes, and the best is flown.
  if ((!last || m.arrivalOrbit.kind !== 'flyby') && found.length && found[0].s.cost >= 2) {
    for (const [i, { way, s: a }] of found.slice(0, 3).filter((q) => !last || q.total < found[0].total + (CLOSE * speed) / 4).entries()) {
      progress(m.id, 2 + i / 3, 4, 'when best to arrive');
      await yieldNow();
      const apart = a.tPass - goal.t;
      const tb = Math.abs(apart) > 0.2 * tick ? goal.t : goal.t + 0.5 * tick;
      const b = way.solve({ ...goal, t: tb, late: held }, a.dv);
      if (!b || Math.abs(b.tPass - a.tPass) < 0.02 * tick) continue;
      const dvAt = (t: number) => a.dv.map((v, k) => v + ((b.dv[k] - v) * (t - a.tPass)) / (b.tPass - a.tPass));
      const best = restOfChain(ephem, BODY_DATA, { ...flown, times: first.rest.times, legs: first.rest.legs }, settings, (t) => norm3(dvAt(t)));
      const aim = aimOf(best, held);
      const s = aim && way.solve(aim.goal, dvAt(aim.goal.t));
      if (s) found.push({ way, s, aim, total: s.cost + costAfter(aim.result, at) });
    }
    order();
  }
  let why = `no correction of the flight brings it to ${name}`;
  let lacks: LegOption['burn'] = null;
  /** The burn closed in on the pass and flown in the replay; null, with the reason in `why`. `again`: aimed beside it already. */
  const fly = (q: Found, again = false): LegOption | null => {
    const { way, s, aim } = q;
    const { altitude } = aim;
    const b: LegBurn | null = s.refine();
    if (!b || Math.abs(b.rp - aim.goal.rp) > flownTolerance(altitude)) { why = `a correction reaches ${name}, but not the altitude asked`; return null; }
    const added = addNode(longer, { t: b.t - plan.epoch, dv: b.dv, frame: { kind: 'orbital', body: way.days ? center.id : seq[at] }, engine: 0 });
    const next = { ...added.plan, duration: Math.max(added.plan.duration, b.tPass + 2 * tick - plan.epoch) };
    const info = nodesOf(next)[added.index];
    const { isp } = vehicleStages(next)[info.stage].engines[0];
    const has = isp * G0_SEED * Math.log(info.m0 / stageCutoffMass(next, added.index));
    const burn = { index: added.index, dv: norm3(b.dv), has };
    if (info.short) {
      lacks = lacks && lacks.dv < burn.dv ? lacks : burn;
      return null;
    }
    const rr = replay(next, m.missionId);
    // (A burn at the flyby bends that pass too.)
    const was = way.days ? null : measuredClosest(rr.events.filter((e) => Math.abs(e.t - tFlyby) < 2 * tick), seq[at]);
    if (was && !(was.altitude > 0.9 * m.altitude && !was.impact)) { why = 'the burn at the flyby takes the ship too low there'; return null; }
    const meas = measuredClosest(rr.events, body, tFlyby + 0.5 * span);
    if (!onTarget(meas, altitude) && meas && !meas.impact && !again && Math.abs(meas.altitude - altitude) < 20 * flownTolerance(altitude)) {
      // Over a leg of decades the two paths end some tens of km apart: aim as much to the other side.
      const goal = { ...aim.goal, rp: aim.goal.rp + altitude - meas.altitude };
      const beside = way.solve(goal, b.dv);
      if (beside) return fly({ ...q, s: beside, aim: { ...aim, goal } }, true);
    }
    if (!onTarget(meas, altitude)) { why = meas ? `the flight passes at ${(meas.altitude / 1e3).toFixed(0)} km altitude, not the ${(altitude / 1e3).toFixed(0)} km altitude requested` : `the replay shows no approach to ${name}`; return null; }
    return { plan: next, burn, days: way.days, measured: { ...meas!, outcome: rr.outcome }, side: b.side, after: restAt(meas!.t), ...as(aim) };
  };
  progress(m.id, 3, 4, 'closing in on the pass');
  let left0 = found;
  for (const q of found.slice(0, 5)) {
    await yieldNow();
    left0 = left0.filter((o) => o !== q);
    const o = fly(q);
    if (!o) continue;
    options.push(o);
    // The planets' other pulls move the best date by hours, which only the flight of the next leg shows: with one that is
    // cheaper so far, the chain is flown on both.
    const other = last && m.arrivalOrbit.kind === 'flyby' ? undefined : left0.filter((w) => w.total < q.total + CLOSE * speed && w.s.cost < q.s.cost + 1 && Math.abs(w.s.tPass - q.s.tPass) > tick / 72).sort((a, b) => a.s.cost - b.s.cost)[0];
    const o2 = other && fly(other);
    if (o2) options.push(o2);
    break;
  }
  if (options.length) return done({ ok: true, message: '', options });
  const none = lacks as LegOption['burn'];
  if (none) return done({ ok: false, message: `not enough propellant: the correction takes ${none.dv.toFixed(0)} m/s and the active stage has about ${none.has.toFixed(0)} m/s left`, burn: none });
  done({ ok: false, message: why });
}

// -- A departure in two parts --------------------------------------------------

/** Units of the first part's ignition time, s, and of its direction, rad, beside m/s of the second: a few tens are much. */
const FIRST_TIME = 6;
const FIRST_TURN = 0.006;

/**
 * The stage that starts a departure burns out, is dropped (nodes.ts splitAcrossSeparation), and the next one finishes.
 * That one's engine is often weak: it burns for most of an hour while the ship climbs away, where a burn does less, so
 * it takes more than what was missing. Both parts are worked out together, as they are flown: when the first fires and
 * which way it points, and all of the second, for the least the second can take.
 */
async function split(m: Extract<ToPlanner, { type: 'split' }>): Promise<void> {
  const t0w = performance.now();
  const { plan, target, burn: i } = m;
  const done = (o: Partial<Extract<FromPlanner, { type: 'split' }>> & { ok: boolean; message: string }) => post({ type: 'split', id: m.id, plan: null, parts: null, measured: null, side: null, onTarget: false, ms: performance.now() - t0w, ...o });
  const bi = bodyIdx(target.body);
  const R = BODY_DATA[bi].referenceRadius;
  const name = BODIES.find((b) => b.id === target.body)?.name ?? target.body;
  const spheres = sandboxSpheres();
  if (!spheres) throw new Error('the sandbox spheres need the core (installAscentCore)');
  const whole = nodesOf(plan)[i].node;
  const straight = splitAcrossSeparation(plan, i);
  if (!straight || whole.frame.kind !== 'orbital') return done({ ok: false, message: 'this departure cannot be split across a separation' });
  const { frame } = whole;
  const rtol = Math.min(plan.rtol, 1e-11);
  progress(m.id, 0, 4, 'the flight before the departure');
  const lastEnd = i > 0 ? plan.burns[i - 1].start + plan.burns[i - 1].duration : simulationStartOffset(plan.start);
  const start = plan.burns[i].start;
  const until = Math.max(lastEnd + 1, start - 1800);
  if (!(until < start - 60)) return done({ ok: false, message: 'there is no time in orbit before the departure' });
  const { y: y0, t: t0 } = stateBefore(plan, i, until);
  const n0 = norm3(whole.dv);
  const [p0, q0, r0] = whole.dv.map((v) => v / n0);
  /** The plan with the first part moved and turned, its separation, and the rest straight after it. */
  const cut = (u: readonly number[]) => {
    const d = [p0, q0 + FIRST_TURN * u[2], r0 + FIRST_TURN * u[1]];
    const k = n0 / norm3(d);
    const sp = splitAcrossSeparation(updateNode(plan, i, { t: whole.t + FIRST_TIME * u[0], dv: [d[0] * k, d[1] * k, d[2] * k] }).plan, i);
    if (!sp) throw new Error('not to be split there');
    return sp;
  };
  /** The ship when the first part is over and dropped, for a time and direction of it. */
  let held: { key: string; from: { y: Float64Array; t: number } } | null = null;
  const dropped = (u: readonly number[]) => {
    const key = u.join();
    if (held?.key === key) return held.from;
    if (!(Math.hypot(u[1], u[2]) * FIRST_TURN < 0.6)) throw new Error('turned too far');
    const sp = cut(u);
    const b = toAbsBurn(sp.plan, sp.first, bodyIdx) as Burn;
    const t = b.tStart + b.duration + 1;
    if (!(b.tStart > t0)) throw new Error('too early');
    const y = Float64Array.from(propagate(ephem, y0, t0, t, [b], { rtol }).y);
    y[6] = nodesOf(sp.plan)[sp.second].m0;
    held = { key, from: { y, t } };
    return held.from;
  };
  const next = nodesOf(straight.plan)[straight.second];
  const engine = vehicleStages(plan)[next.stage].engines[0];
  const goal: LegGoal = {
    body: bi, mu: ephem.gm[bi], radius: R, soi: spheres.find((s) => s.body === target.body)?.radius ?? 1e9, rp: R + target.altitude, theta: target.theta,
    t: target.tArr, vInf: [m.vInf[0], m.vInf[1], m.vInf[2]], next: m.nextStop,
  };
  const absFrame = { kind: 'orbital', body: bodyIdx(frame.body) } as const;
  const tBurn = plan.epoch + next.burn.start + next.burn.duration / 2;
  /** v-infinity out of the planet's pull, less the chain's. x: the second part's delta-v, and the first's time and direction. */
  const leaving = (x: readonly number[]) => {
    const s = dropped(x.slice(3));
    const b = { ...burnAt(0, x, s.y[6], engine, absFrame), tStart: s.t + 1 };
    const tq = b.tStart + b.duration + 1;
    const { vinf, dir } = osculatingVInf(ephem, absFrame.body, tq, propagate(ephem, s.y, s.t, tq, [b], { rtol }).y);
    return m.leave.map((v, k) => vinf * dir[k] - v);
  };
  // First what leaves as the chain does, for the least. Then the pass, by changes of v-infinity: months later the time and
  // the direction of the first part and the size of the second come to nearly the same, and could not be told apart.
  const base = [1.2, 1.6, 2].map((more) => () => leastNorm(leaving, [more * straight.rest, 0, 0, 0, 0, 0], 0.01, Array<number>(6).fill(0.01), 300, 40));
  progress(m.id, 1, 4, 'the two parts of the departure');
  await yieldNow();
  let out: LeastNorm | null = null;
  for (const f of base) if (!out || out.miss > 1) out = f();
  if (!out || out.miss > 1) return done({ ok: false, message: 'no burn of the next stage finishes this departure' });
  const inverse = pseudoInverse(out.J);
  if (!inverse) return done({ ok: false, message: 'no burn of the next stage finishes this departure' });
  const x0 = out.x;
  const both = (w: ArrayLike<number>) => x0.map((v, i) => v + inverse[i][0] * w[0] + inverse[i][1] * w[1] + inverse[i][2] * w[2]);
  progress(m.id, 2, 4, `the way to ${name}`);
  await yieldNow();
  const s = solveLeg(ephem, dropped(x0.slice(3)), tBurn, engine, absFrame, goal, rtol, [0, 0, 0], (w) => { const x = both(w); return { from: dropped(x.slice(3)), dv: [x[0], x[1], x[2]] }; });
  if (!s) return done({ ok: false, message: `no burn of the next stage brings it to ${name}` });
  progress(m.id, 3, 4, 'closing in on the pass');
  await yieldNow();
  const b = s.refine();
  if (!b || Math.abs(b.rp - goal.rp) > flownTolerance(target.altitude)) return done({ ok: false, message: `the departure reaches ${name}, but not the altitude asked` });
  const sp = cut(both(b.x).slice(3));
  const second = nodesOf(sp.plan)[sp.second];
  const length = burnAt(0, b.dv, second.m0, engine, absFrame).duration;
  const set = updateNode(sp.plan, sp.second, { t: second.burn.start + length / 2, dv: b.dv });
  const full = { ...set.plan, duration: Math.max(set.plan.duration, b.tPass + 2 * DAY - plan.epoch) };
  const infos = nodesOf(full);
  const parts = [sp.first, set.index].map((index) => {
    const x = infos[index];
    return { index, dv: dvMagnitude(x.node.dv), has: vehicleStages(full)[x.stage].engines[0].isp * G0_SEED * Math.log(x.m0 / stageCutoffMass(full, index)), duration: x.burn.duration };
  });
  if (infos[set.index].short) return done({ ok: false, message: 'not enough propellant for the departure', parts });
  const rr = replay(full, m.missionId);
  const meas = measuredClosest(rr.events, target.body, full.epoch + full.burns[set.index].start + length);
  if (!onTarget(meas, target.altitude)) return done({ ok: false, message: meas ? `the flight passes at ${(meas.altitude / 1e3).toFixed(0)} km altitude, not the ${(target.altitude / 1e3).toFixed(0)} km altitude requested` : `the replay shows no approach to ${name}` });
  done({ ok: true, message: '', plan: full, parts, measured: { ...meas!, outcome: rr.outcome }, side: b.side, onTarget: true });
}

// -- Capture -----------------------------------------------------------------

/**
 * A burn around the closest approach that leaves the ship in an orbit with the periapsis and apoapsis asked for. Worked
 * out on the flight as it is planned, with the burn as long as the active stage's main engine takes: the smallest, over its
 * prograde and radial parts and when it is, that gives the orbit's size and its periapsis (which way the orbit points is
 * free: holding that costs a weak engine tens of m/s). The size aimed at is the one that flies up to the apoapsis asked for: close to a flattened
 * planet the speed of an orbit is not the two-body one (near Jupiter by 200 m/s, which would cost as much and end far short).
 */
async function capture(m: Extract<ToPlanner, { type: 'capture' }>, answer: (m: Extract<FromPlanner, { type: 'capture' }>) => void = post, quiet = false): Promise<void> {
  const t0w = performance.now();
  const { plan } = m;
  const bi = bodyIdx(m.body);
  const R = BODY_DATA[bi].referenceRadius;
  const name = BODIES.find((b) => b.id === m.body)?.name ?? m.body;
  const mu = ephem.gm[bi];
  const done = (o: Partial<Pick<Extract<FromPlanner, { type: 'capture' }>, 'plan' | 'index' | 'dv' | 'has' | 'duration' | 'orbit' | 'pass'>> & { ok: boolean; message: string }) =>
    answer({ type: 'capture', id: m.id, plan: null, index: -1, dv: NaN, has: null, duration: NaN, orbit: null, pass: null, ms: performance.now() - t0w, ...o });
  const n = plan.burns.length;
  const free = n ? plan.burns[n - 1].start + plan.burns[n - 1].duration : simulationStartOffset(plan.start);
  const progress1 = (done: number, label: string) => { if (!quiet) progress(m.id, done, 3, label); };
  progress1(0, 'the approach');
  const rtol = Math.min(plan.rtol, 1e-11);
  /** The state at `t` (s TDB) relative to the body. */
  const about = (y: ArrayLike<number>, t: number): { r: V3; v: V3 } => {
    const b = new Float64Array(6);
    ephem.bodyState(bi, t, b);
    return { r: [y[0] - b[0], y[1] - b[1], y[2] - b[2]], v: [y[3] - b[3], y[4] - b[4], y[5] - b[5]] };
  };
  const tEarly = Math.max(free + 60, m.tPeri - plan.epoch - 6 * 3600);
  if (!(plan.epoch + tEarly < m.tPeri - 600)) return done({ ok: false, message: `there is no time for a burn before the closest approach to ${name}` });
  const early = stateBefore(plan, n, tEarly);
  const enc = flyToTarget(ephem, bi, early.y, early.t, m.tPeri + 3600, m.tPeri, [], { rtol });
  const tp = enc.tClosest;
  const peri = about(flyToTarget(ephem, bi, early.y, early.t, tp, tp, [], { rtol }).y, tp);
  const [r0, v0] = [norm3(peri.r), norm3(peri.v)];
  const rp = R + m.periapsis;
  const ra = R + m.apoapsis;
  const a = (rp + ra) / 2;
  /** Two-body energy, J/kg, of a state about the body. */
  const energy = (q: { r: V3; v: V3 }) => dot3(q.v, q.v) / 2 - mu / norm3(q.r);
  // 1/a of the orbit just after the burn: less what the approach gains near the body beyond the two-body energy.
  let alpha = 1 / a - (2 * (energy(peri) - energy(about(early.y, early.t)))) / mu;

  // What an instant burn takes, whether the stage has it, and how long it burns.
  const dv0 = v0 - Math.sqrt(mu * (2 / r0 - alpha));
  if (!(dv0 > 0)) return done({ ok: false, message: `the flight is no faster than the orbit asked for at ${name}` });
  /** Unit of the burn's time in what is solved for, s: so large that it hardly counts beside the m/s. */
  const LATER = 100;
  const at = (x: V3) => addNode(plan, { t: tp - plan.epoch + LATER * x[1], dv: [-x[0], 0, x[2]], frame: { kind: 'orbital', body: m.body }, engine: 0 });
  const first = at([dv0, 0, 0]);
  const info = nodesOf(first.plan)[first.index];
  const { thrust, isp } = vehicleStages(plan)[info.stage].engines[0];
  const has = isp * G0_SEED * Math.log(info.m0 / stageCutoffMass(first.plan, first.index));
  const mins = (s: number) => (s >= 5400 ? `${(s / 3600).toFixed(1)} hours` : `${Math.max(1, Math.round(s / 60))} minutes`);
  if (info.short) return done({ ok: false, dv: dv0, has, message: `not enough propellant: the capture takes ${dv0.toFixed(0)} m/s and the active stage has about ${has.toFixed(0)} m/s left` });
  const { duration } = info.burn;
  const weak = () => done({ ok: false, dv: dv0, duration, message: `the engine is too weak: ${dv0.toFixed(0)} m/s takes it ${mins(duration)}, and so long a burn does not bring it into that orbit with the ${has.toFixed(0)} m/s it has` });
  // From well before it starts, however the solution moves it.
  const until = tp - plan.epoch - 0.5 * duration - Math.max(600, 0.5 * duration);
  if (until < free + 60) return weak();
  progress1(1, 'the capture burn');
  await yieldNow();
  const { y: y0, t: t0 } = stateBefore(plan, n, until);
  const toward: V3 = [peri.r[0] / r0, peri.r[1] / r0, peri.r[2] / r0];
  const normal = cross3(peri.r, peri.v);
  const across = cross3([normal[0], normal[1], normal[2]], toward).map((q) => q / norm3(normal));
  /** How far off the orbit after a burn is, m: its size (by the inverse, which has no jump where the orbit opens) and its eccentricity vector. */
  const after = (x: V3): { size: number; e: V3 } => {
    const nowhere = { size: NaN, e: [NaN, NaN, NaN] as V3 };
    const b = at(x);
    const burn = toAbsBurn(b.plan, b.index, bodyIdx) as Burn;
    // (A burn much off the closest approach, or mostly up or down, can turn the motion straight up or down, where the orbital frame turns over and over: the core gives up on such a flight, after a quarter of a second.)
    if (!(burn.tStart > t0 && Math.abs(LATER * x[1]) < 0.5 * duration + 300 && Math.abs(x[2]) < 0.8 * x[0]) || nodesOf(b.plan)[b.index].short) return nowhere;
    const tEnd = burn.tStart + burn.duration + 1;
    const s = about(flyToTarget(ephem, bi, y0, t0, tEnd, tEnd, [burn], { rtol, dryMass: stageCutoffMass(b.plan, b.index) }).y, tEnd);
    const r = norm3(s.r);
    const v2 = dot3(s.v, s.v);
    const rv = dot3(s.r, s.v);
    const ev = s.r.map((q, k) => ((v2 - mu / r) * q - rv * s.v[k]) / mu);
    return { size: a * a * (2 / r - v2 / mu - alpha), e: [ev[0], ev[1], ev[2]] };
  };
  const eAsked = () => 1 - rp * alpha;
  /** With the periapsis where the approach has it: three equations. */
  const miss = (x: V3) => { const q = after(x); return [q.size, a * (dot3(q.e, toward) - eAsked()), a * dot3(q.e, across)]; };
  /** Wherever it is: two. */
  const missFree = (x: V3) => { const q = after(x); return [q.size, a * (norm3(q.e) - eAsked())]; };
  const tol = Math.max(200, 1e-5 * a);
  const plain: V3 = [dv0, 0, 0];
  /** A burn that gets there: with the periapsis kept where it is, which is found from nearly anywhere. */
  const reachIt = (from: V3): V3 | null => {
    let best = newton3(miss, from, tol, 30, 0.05, 300);
    // A long burn: start from what it loses to gravity.
    for (const more of [1.03, 1.1, 1.25]) {
      if (!best || best.miss <= tol) break;
      const again = newton3(miss, [from[0] * more, from[1], from[2]], tol, 30, 0.05, 300);
      if (again && again.miss < best.miss) best = again;
    }
    return best && best.miss <= Math.max(tol, 0.005 * rp) ? best.x : null;
  };
  /** From there, or from anywhere it can be reached that way, as small as it goes. */
  const least = (from: V3): V3 | null => {
    const q = leastNorm((x) => missFree([x[0], x[1], x[2]]), from, 0.2 * tol, [0.05, 0.05, 0.05], 0.1 * dv0, 30);
    return q && q.miss <= tol ? [q.x[0], q.x[1], q.x[2]] : null;
  };
  const period = 2 * Math.PI * Math.sqrt((a * a * a) / mu);
  /** As the real replay flies it, for `turns`: the first apoapsis and what comes after it. */
  const flight = (x: V3, turns: number) => {
    const node = at(x);
    const { burn } = nodesOf(node.plan)[node.index];
    const end = burn.start + burn.duration;
    const plan2 = { ...node.plan, duration: Math.max(plan.duration, end + 1.6 * period) };
    const seen = replay({ ...plan2, duration: end + turns * period }, m.missionId).events.filter((q) => q.body === m.body && q.t > early.t);
    const after = seen.filter((q) => q.t > plan.epoch + end + 1);
    const apo = after.find((q) => q.kind === 'apoapsis');
    // (A burn that ends before the closest approach has that one still ahead: the orbit's own periapsis comes after its apoapsis.)
    const lows = seen.filter((q) => q.kind === 'periapsis' || q.kind === 'impact' || q.kind === 'atmosphere-entry');
    return { node, burn, plan2, apo, pass: lows.find((q) => !(apo && q.t > apo.t)), per: lows.find((q) => apo ? q.t > apo.t : q.t > plan.epoch + end + 1), crash: after.find((q) => q.kind === 'impact') };
  };
  progress1(2, 'replaying the plan with the capture');
  await yieldNow();
  type Flown = ReturnType<typeof flight>;
  const off = (q: Flown) => Math.abs(1 / (R + (q.apo?.altitude ?? Infinity)) - 1 / ra) * ra;
  const alpha0 = alpha;
  /** The burn `solve` finds, for the apoapsis as flown. */
  const settle = (solve: (from: V3) => V3 | null): { x: V3; off: number } | null => {
    alpha = alpha0;
    let x = solve(plain);
    if (!x) return null;
    let f = flight(x, 0.8);
    let step = 1;
    for (let k = 0; k < 8 && off(f) > 0.002; k++) {
      // (No apoapsis yet by then: too large an orbit, by an amount not known.)
      const was = alpha;
      alpha += step * (1 / a - 2 / (rp + R + (f.apo?.altitude ?? 2 * ra)));
      const again = solve(x);
      const g = again && flight(again, 0.8);
      if (!again || !g || off(g) >= off(f)) {
        // No nearer: half as far.
        alpha = was;
        step /= 2;
        continue;
      }
      x = again;
      f = g;
    }
    return { x, off: off(f) };
  };
  // Smallest a little before the closest approach or a little after it, which fly to different heights: each by itself.
  const ways = [settle(least), settle((from) => { const x = reachIt(from); return x && (least(x) ?? x); })].filter((w) => w !== null);
  if (!ways.length) return weak();
  const good = ways.filter((w) => w.off <= 0.005);
  const best = good.length ? good.reduce((p, q) => (Math.hypot(q.x[0], q.x[2]) < Math.hypot(p.x[0], p.x[2]) ? q : p)) : ways.reduce((p, q) => (q.off < p.off ? q : p));
  const f = flight(best.x, 1.6);
  const { node, apo, per, pass, crash, plan2: next } = f;
  const b = nodesOf(node.plan)[node.index];
  // (No turn flown: then it is the orbit asked for as far as the burn goes.)
  const orbit = apo && per ? { periapsis: per.altitude, apoapsis: apo.altitude, flown: true } : { periapsis: m.periapsis, apoapsis: apo?.altitude ?? m.apoapsis, flown: false };
  // (The orbit then goes down to there: whoever asks can aim the arrival higher.)
  if (pass && pass.kind !== 'periapsis') return done({ ok: false, orbit: { ...orbit, periapsis: pass.altitude, flown: true }, pass: pass.altitude, message: `the burn takes the ship down into ${pass.kind === 'impact' ? name : `the atmosphere of ${name}`}` });
  if (crash) return done({ ok: false, orbit, pass: pass?.altitude ?? null, message: `after the burn the replay ends in ${name}` });
  done({ ok: true, message: '', plan: next, index: node.index, dv: dvMagnitude(b.node.dv), duration: b.burn.duration, orbit, pass: pass?.altitude ?? null });
}

/** Pass side of each chain flyby toward the next body. */
const sidesOf = (r: ChainResult): number[] => r.flybys.map((f) => turnSide(f.vInfIn, f.vInfOut));

function chain(m: Extract<ToPlanner, { type: 'chain' }>): void {
  const t0 = performance.now();
  const settings = { central: m.central, legs: m.legs, arrivalOrbit: m.arrivalOrbit };
  if (m.search) {
    const { from, to } = m.search;
    // (The page has seen to planet positions from the first departure on; how far they go from there is all there is.)
    const range = m.search.range ?? { from: ephem.coveredRange(from)?.tStart ?? from, to: ephem.coveredRange(from)?.tEnd ?? to };
    const o = searchChainDates(ephem, BODY_DATA, m.seq, { ...m.search, range }, settings);
    post({ type: 'chain', id: m.id, times: o.times, result: o.result, legs: o.legs, flyable: o.flyable, sides: sidesOf(o.result), evaluations: o.evaluations, ms: performance.now() - t0 });
    return;
  }
  let times = m.times;
  let r: ChainResult;
  let evaluations = 1;
  if (m.windowDays !== null) {
    const w = m.windowDays * DAY;
    const tw = m.tofWindows;
    const windows = tw ? m.times.map((t, i) => (i === 0 ? { start: t - w, end: t + w } : { start: tw[i - 1][0], end: tw[i - 1][1] })) : m.times.map((t) => ({ start: t - w, end: t + w }));
    const o = optimizeChain(ephem, BODY_DATA, m.seq, { windows, tof: !!tw, cost: opts.chainCost }, settings);
    times = o.times;
    r = o.result;
    evaluations = o.evaluations;
  } else {
    r = evaluateChain(ephem, BODY_DATA, m.seq, m.times, { ...settings, headStart: m.headStart });
    times = r.times;
  }
  post({ type: 'chain', id: m.id, times, result: r, flyable: flyable(r), sides: sidesOf(r), evaluations, ms: performance.now() - t0 });
}

/** Install chunks the main thread already has (the same bits as the core's own). */
function addChunks(chunks: readonly { k: number; coeffs: Float64Array }[]): void {
  for (const c of chunks) {
    if (!ephem.hasChunk(c.k)) ephem.addChunk(c.k, c.coeffs);
    engine.addChunk(c.k, c.coeffs);
  }
}

// -- Capture with the help of moons ------------------------------------------

const moonKept = moonMemory();
/** One at a time, with an answer to 'cancel' between its steps. */
async function moonJob(id: number, run: (jobs: ReturnType<typeof moonJobs>) => Promise<void>): Promise<void> {
  const ac = new AbortController();
  aborts.set(id, ac);
  try {
    await run(moonJobs(ephem, {
      stateBefore, replay, post, now: () => performance.now(),
      pause: async () => { await yieldNow(); ac.signal.throwIfAborted(); },
      capture: async (job) => { let a: Extract<FromPlanner, { type: 'capture' }> | null = null; await capture({ ...job, id }, (q) => { a = q; }, true); return a!; },
    }, moonKept));
  } finally {
    aborts.delete(id);
  }
}
const moonSearch = (m: Extract<ToPlanner, { type: 'moon-search' }>) => moonJob(m.id, (j) => j.search(m));
const moonNext = (m: Extract<ToPlanner, { type: 'moon-next' }>) => moonJob(m.id, (j) => j.next(m));
const moonFly = (m: Extract<ToPlanner, { type: 'moon-fly' }>) => moonJob(m.id, (j) => j.fly(m));

  return { moonSearch, moonNext, moonFly, addChunks, porkchop, departure, correct, correction, leg, split, chain, capture, setTracking, aborts };
}
