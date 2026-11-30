/**
 * The planner worker on the Rust core ('on' mode, src/app/core-propagate.ts)
 * against the TypeScript, in V8 (Node), by bits, on the planner's own jobs
 * (planner-core.ts, exactly what the worker runs):
 *  - transfers from porkchop grids (Earth to Mars and to Venus 2026): the
 *    minimum-C3 cell and a second finite cell away from it, each through
 *    departure (parking-orbit propagation, planDeparture) and the staged
 *    corrector (every iteration's propagation, the encounter search);
 *  - campaign references (lunar orbit, Venus flyby, Mars flyby): the corrector
 *    retargeting the transfer burn, and the lunar retarget of planner.test.ts.
 *
 * Two checks. Per call: while the jobs run on the TypeScript, every
 * propagation is also flown in the core and compared (final t, state,
 * accepted and rejected counts; every step's t, tPrev and state; every
 * interpolation the caller asked for, at the same times; errors on both
 * sides). End to end: the jobs run again with the core installed as the
 * planner's propagator, and every message they post must equal the
 * TypeScript run's (numbers by Object.is), timings excepted.
 * Run by core/scripts/test.sh (CORE_WASM=path; default the scalar build).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileCore, CoreEngine, firstDifference } from '../../src/app/core-engine';
import { corePropagator, type CorePropagateStats } from '../../src/app/core-propagate';
import { geocentricLatitudeDeg, launchSite, makeWorld, type MissionPlan } from '../../src/app/mission-layer';
import { initialPlan, MISSIONS, SPACECRAFT_PRESETS, withLaunch } from '../../src/app/missions';
import { addNode, setSpacecraft } from '../../src/app/nodes';
import { BODY_DATA, ReplayEphemeris } from '../../src/app/physics';
import { plannerCore } from '../../src/app/planner-core';
import { setPropagator, tsPropagate, type Propagator } from '../../src/app/planning-layer';
import { porkchopRequest } from '../../src/app/porkchop-view';
import type { FromPlanner } from '../../src/app/protocol';
import { calendarToTdb } from '../../src/app/time';
import { defaultInclination, launchOpportunities } from '../../src/app/transfer';
import { CAMPAIGN } from '../../src/mission/campaign';
import { defaultSite, solutionPlan } from '../../test/helpers/campaign-solutions';
import { digest, FREEZE, readFrozen, writeFrozen } from './frozen';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// Only with CORE_WASM (core/scripts/test.sh sets it right after building). `pnpm core:vectors` runs before the
// build, and in CI core/target is restored from a cache, so a default path would load a stale module (#38).
const WASM = ENV.CORE_WASM;
const DAY = 86400;
const date = (y: number, mo: number, d: number) => calendarToTdb({ year: y, month: mo, day: d, hour: 0, minute: 0, second: 0 });

/** Messages without timings (ms, and each stage's ms). */
function strip(m: FromPlanner): unknown {
  return JSON.parse(JSON.stringify(m, (k, v: unknown) => (k === 'ms' ? undefined : v instanceof Float64Array ? Array.from(v, (x) => (Object.is(x, -0) ? '-0' : Number.isNaN(x) ? 'NaN' : x)) : typeof v === 'number' && !Number.isFinite(v) ? String(v) : Object.is(v, -0) ? '-0' : v)));
}

it.skipIf(!WASM || !existsSync(WASM))('the planner worker on the core equals the TypeScript planner bit for bit', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(WASM!))), asset);
  const eph = new ReplayEphemeris();
  eph.installCheckpoints(asset);
  const fp = makeWorld(eph.physics, BODY_DATA).fingerprint;
  const stats: CorePropagateStats = { core: 0, typescript: 0, reruns: 0 };
  const failures: string[] = [];
  const viaCore = corePropagator(engine, stats, (m) => failures.push(m));

  // Per-call check: the TypeScript drives the planner; each call is re-flown in the core.
  const calls = { n: 0, steps: 0, interps: 0, errors: 0, mismatches: [] as string[] };
  const checking: Propagator = (ephem, y0, t0, t1, burns, opts) => {
    calls.n++;
    const rec: { t: number; tPrev: number; y: Float64Array; q: { t: number; out: Float64Array }[] }[] = [];
    const user = opts.onStep;
    let ts: ReturnType<Propagator> | null = null;
    let tsErr: unknown = null;
    try {
      ts = tsPropagate(ephem, y0, t0, t1, burns, {
        ...opts,
        onStep: user && ((t, y, interp, tPrev) => {
          const r = { t, tPrev, y: y.slice(), q: [] as { t: number; out: Float64Array }[] };
          rec.push(r);
          return user(t, y, (tq, out) => { interp(tq, out); r.q.push({ t: tq, out: out.slice() }); }, tPrev);
        }),
      });
    } catch (e) {
      tsErr = e;
    }
    const reruns = stats.reruns;
    let i = 0;
    const bad = (m: string) => { if (calls.mismatches.length < 20) calls.mismatches.push(`call ${calls.n}: ${m}`); };
    let core: ReturnType<Propagator> | null = null;
    // A core propagation error re-runs in TypeScript (stats.reruns), which then throws the TypeScript's error.
    try {
      core = viaCore(ephem, y0, t0, t1, burns, {
        ...opts,
        onStep: user && ((t, y, interp, tPrev) => {
          const r = rec[i++];
          if (!r) { bad(`core step ${i - 1} beyond the TypeScript's ${rec.length}`); return; }
          const d = firstDifference([r.t, r.tPrev, r.y], [t, tPrev, y]);
          if (d) bad(`step ${i - 1}: ${d}`);
          calls.steps++;
          const out = new Float64Array(7);
          for (const q of r.q) {
            interp(q.t, out);
            calls.interps++;
            const dq = firstDifference(q.out, out);
            if (dq) bad(`step ${i - 1} interpolate(${q.t}): ${dq}`);
          }
        }),
      });
    } catch (e) {
      if (!tsErr) bad(`core threw ${String(e)}, TypeScript did not`);
      else if (String(e) !== String(tsErr)) bad(`core rerun threw ${String(e)}, TypeScript ${String(tsErr)}`);
    }
    if (tsErr) {
      calls.errors++;
      if (stats.reruns === reruns) bad(`TypeScript threw ${String(tsErr)}, the core did not report an error`);
      throw tsErr;
    }
    if (stats.reruns !== reruns) bad('the core reported an error, TypeScript did not');
    else if (core) {
      if (user && i !== rec.length) bad(`core ${i} steps, TypeScript ${rec.length}`);
      const d = firstDifference({ t: ts!.t, y: ts!.y, accepted: ts!.accepted, rejected: ts!.rejected }, { t: core.t, y: core.y, accepted: core.accepted, rejected: core.rejected });
      if (d) bad(d);
    }
    return ts!;
  };

  // The jobs.
  type Job = { name: string; run: (core: ReturnType<typeof plannerCore>, out: FromPlanner[]) => Promise<void> };
  const take = <T extends FromPlanner['type']>(out: FromPlanner[], type: T) => {
    const m = out.filter((x) => x.type === type).at(-1);
    if (!m) throw new Error(`no ${type}`);
    return m as Extract<FromPlanner, { type: T }>;
  };
  // The porkchop jobs' departure inputs (cell, launch time and azimuth), frozen as hex: the Lambert grid
  // and the launch geometry are TypeScript planning math whose libm calls (pow, acosh, sinh...) differ in
  // the last bit between machines, so the frozen check starts the departure from fixed inputs and leaves
  // the grid itself out (it propagates nothing).
  const hex = (x: number) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); return b.getBigUint64(0).toString(16).padStart(16, '0'); };
  const unhex = (h: string) => { const b = new DataView(new ArrayBuffer(8)); b.setBigUint64(0, BigInt('0x' + h)); return b.getFloat64(0); };
  const frozenInputs: Record<string, string[]> = FREEZE ? {} : (readFrozen('planner') as { inputs: Record<string, string[]> }).inputs;
  const inputs: Record<string, string[]> = {};
  const transfer = (arrival: string, dep: [number, number], arr: [number, number], altitude: number, cell: 'min' | 'other'): Job => ({
    name: `earth-${arrival} porkchop ${cell}`,
    run: async (core, out) => {
      await core.porkchop(1, porkchopRequest('earth', arrival, dep[0], dep[1], arr[0], arr[1], 160, 160));
      const g = take(out, 'porkchop').grid;
      let k = -1;
      for (let q = 0; q < g.c3.length; q++) if (Number.isFinite(g.c3[q]) && (k < 0 || g.c3[q] < g.c3[k])) k = q;
      if (cell === 'other') {
        // A finite cell 6 departure days and 10 arrival days off the minimum, with C3 under twice the minimum.
        const k0 = k;
        for (const [di, dj] of [[6, 10], [-6, 10], [6, -10], [-6, -10], [3, 5]]) {
          const q = k0 + di + dj * g.nDep;
          if (q >= 0 && q < g.c3.length && Number.isFinite(g.c3[q]) && g.c3[q] < 2 * g.c3[k0]) { k = q; break; }
        }
      }
      const i = k % g.nDep;
      const j = (k - i) / g.nDep;
      let tDep = g.depTimes[i];
      let tArr = g.arrTimes[j];
      const v = g.vInfDep[k];
      const dla = g.dla[k];
      const rla = g.rla[k];
      const vInf = [v * Math.cos(dla) * Math.cos(rla), v * Math.cos(dla) * Math.sin(rla), v * Math.sin(dla)];
      const site = 'cape-canaveral';
      const inc = defaultInclination(geocentricLatitudeDeg(launchSite(site)), (dla * 180) / Math.PI);
      const op = launchOpportunities(site, vInf, tDep, inc, tDep - 2 * DAY, tDep).filter((o) => o.allowed && o.t < tDep - 3 * 3600).at(-1)!;
      const name = `earth-${arrival} porkchop ${cell}`;
      inputs[name] = [...vInf, tDep, tArr, op.t, op.azimuthDeg].map(hex);
      const f = frozenInputs[name]?.map(unhex);
      if (f) {
        [vInf[0], vInf[1], vInf[2]] = f;
        [tDep, tArr] = [f[3], f[4]];
        [op.t, op.azimuthDeg] = [f[5], f[6]];
      }
      // Only what follows (departure and correction) goes into the frozen digest.
      out.length = 0;
      let plan: MissionPlan = setSpacecraft(initialPlan(MISSIONS[0], fp), SPACECRAFT_PRESETS[0].craft);
      plan = withLaunch(plan, { site, time: op.t, azimuthDeg: op.azimuthDeg, altitudeM: 200e3 });
      plan = { ...plan, data: fp };
      core.departure({ type: 'departure', id: 2, plan, departure: 'earth', vInf, tDep, tArr });
      const d = take(out, 'departure');
      await core.correct({ type: 'correct', id: 3, plan: d.plan, missionId: 'sandbox', burn: d.index, target: { body: arrival, altitude, theta: null, tArr } });
    },
  });
  const jobs: Job[] = [
    transfer('mars', [date(2026, 9, 1), date(2026, 12, 31)], [date(2027, 6, 1), date(2027, 11, 1)], 500e3, 'min'),
    transfer('mars', [date(2026, 9, 1), date(2026, 12, 31)], [date(2027, 6, 1), date(2027, 11, 1)], 2000e3, 'other'),
    transfer('venus', [date(2026, 3, 1), date(2026, 8, 31)], [date(2026, 6, 1), date(2027, 2, 1)], 1000e3, 'min'),
    {
      name: 'lunar retarget',
      run: async (core) => {
        let plan = initialPlan(MISSIONS[0], fp);
        plan = withLaunch(plan, { site: 'kourou', time: calendarToTdb({ year: 2027, month: 1, day: 10, hour: 20, minute: 23, second: 4 }), azimuthDeg: 62.7669, altitudeM: 200e3 });
        plan = addNode(plan, { t: 1500, dv: [2, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
        plan = addNode(plan, { t: 3019.5, dv: [3100, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
        await core.correct({ type: 'correct', id: 4, plan, missionId: 'sandbox', burn: 1, target: { body: 'moon', altitude: 300e3, theta: null, tArr: null } });
      },
    },
    // Campaign references: retarget the longest burn (the transfer) to another pass altitude.
    ...([['lunar-orbit', 'moon', 1000e3], ['venus-flyby', 'venus', 5000e3], ['mars-flyby', 'mars', 3000e3]] as const).map(([id, body, altitude]): Job => ({
      name: `campaign ${id}`,
      run: async (core) => {
        const m = CAMPAIGN.find((x) => x.id === id)!;
        const plan = solutionPlan(m, defaultSite(m), fp);
        let burn = 0;
        plan.burns.forEach((b, i) => { if (b.duration > plan.burns[burn].duration) burn = i; });
        await core.correct({ type: 'correct', id: 5, plan, missionId: id, burn, target: { body, altitude, theta: null, tArr: null } });
      },
    })),
  ];

  const runAll = async (p: Propagator) => {
    setPropagator(p);
    const res: { name: string; out: FromPlanner[]; ms: number }[] = [];
    try {
      for (const j of jobs) {
        const out: FromPlanner[] = [];
        const core = plannerCore(eph, (m) => out.push(m));
        const s = performance.now();
        try {
          await j.run(core, out);
        } catch (e) {
          out.push({ type: 'error', id: -1, message: String(e) });
        }
        res.push({ name: j.name, out, ms: performance.now() - s });
      }
    } finally {
      setPropagator(null);
    }
    return res;
  };

  // Each engine twice (the first run builds its chunks; the second is timed), then the per-call check.
  const tsRun = await runAll(tsPropagate);
  const before = { ...stats };
  const coreRun = await runAll(viaCore);
  const coreCalls = stats.core - before.core;
  const tsRun2 = await runAll(tsPropagate);
  const coreRun2 = await runAll(viaCore);
  await runAll(checking);

  const diffs: string[] = [];
  for (let q = 0; q < jobs.length; q++) {
    const a = tsRun[q].out.filter((m) => m.type !== 'progress').map(strip);
    const b = coreRun[q].out.filter((m) => m.type !== 'progress').map(strip);
    const d = firstDifference(a, b, jobs[q].name);
    if (d) diffs.push(d);
  }
  // Every job's messages (timings and progress excepted), frozen from the TypeScript planner
  // (core/fixtures/frozen/planner.json, FREEZE=1 writes it).
  const got: Record<string, string> = {};
  for (let q = 0; q < jobs.length; q++) {
    const d = digest(coreRun[q].out.filter((m) => m.type !== 'progress').map(strip));
    expect(digest(tsRun[q].out.filter((m) => m.type !== 'progress').map(strip)), jobs[q].name).toBe(d);
    got[jobs[q].name] = d;
  }
  if (FREEZE) writeFrozen('planner', { digests: got, inputs });
  else expect(got).toStrictEqual((readFrozen('planner') as { digests: Record<string, string> }).digests);
  const summary = jobs.map((j, q) => {
    const c = tsRun[q].out.find((m) => m.type === 'correct') as Extract<FromPlanner, { type: 'correct' }> | undefined;
    const it = c?.stages.reduce((s, x) => s + x.iterations, 0) ?? 0;
    return `${j.name}: ${c ? `${c.ok ? 'ok' : 'failed'}, ${c.stages.length} stages, ${it} iterations` : 'no correct'}; TypeScript ${tsRun2[q].ms.toFixed(0)} ms, core ${coreRun2[q].ms.toFixed(0)} ms`;
  });
  const tsMs = tsRun2.reduce((s, r) => s + r.ms, 0);
  const coreMs = coreRun2.reduce((s, r) => s + r.ms, 0);
  console.log(`planner on the core: ${calls.n} propagations checked (${calls.steps} steps, ${calls.interps} interpolations, ${calls.errors} errors on both sides), ${coreCalls} flown in the core end to end (${stats.reruns} core errors re-run in TypeScript); jobs TypeScript ${tsMs.toFixed(0)} ms, core ${coreMs.toFixed(0)} ms (x${(tsMs / coreMs).toFixed(2)})\n  ${summary.join('\n  ')}`);
  expect(failures).toEqual([]);
  expect(calls.mismatches).toEqual([]);
  expect(diffs).toEqual([]);
  expect(calls.n).toBeGreaterThan(100);
  expect(calls.interps).toBeGreaterThan(1000);
});
