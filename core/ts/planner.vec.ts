/**
 * The planner worker on the Rust core (src/app/core-propagate.ts, planner-core.ts,
 * exactly what the worker runs), in V8 (Node), against the retired TypeScript
 * planner by bits, on the planner's own jobs:
 *  - transfers from porkchop grids (Earth to Mars and to Venus 2026): the
 *    minimum-C3 cell and a second finite cell away from it, each through
 *    departure (parking-orbit propagation, planDeparture) and the staged
 *    corrector (every iteration's propagation, the encounter search);
 *  - campaign references as physics model 2 had them, flown without burn execution errors (lunar orbit, Venus flyby, Mars flyby): the corrector
 *    retargeting the transfer burn, and the lunar retarget of planner.test.ts.
 *
 * Every message the jobs post (numbers by bits, timings and progress
 * excepted) is digested and compared with the TypeScript planner's, frozen in
 * core/fixtures/frozen/planner.json before the TypeScript physics was deleted
 * (until then this test also compared every propagation call with the
 * TypeScript's, step by step). The porkchop jobs start their departure from
 * frozen inputs (see `frozenInputs`). Run by core/scripts/test.sh (CORE_WASM=path).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileCore, CoreEngine } from '../../src/app/core-engine';
import { installAscentCore } from '../../src/app/core-ascent';
import type { CorePropagateStats } from '../../src/app/core-propagate';
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan } from '../../src/app/mission-layer';
import { initialPlan, MISSIONS, SPACECRAFT_PRESETS, withLaunch } from '../../src/app/missions';
import { addNode, setSpacecraft } from '../../src/app/nodes';
import { plannerCore } from '../../src/app/planner-core';
import { setPropagator } from '../../src/app/planning-layer';
import { porkchopRequest } from '../../src/app/porkchop-view';
import type { FromPlanner } from '../../src/app/protocol';
import { calendarToTdb } from '../../src/app/time';
import { defaultInclination, launchOpportunities } from '../../src/app/transfer';
import { CAMPAIGN } from '../../src/mission/campaign';
import { defaultSite, solutionPlan, SOLUTIONS_MODEL2 } from '../../test/helpers/campaign-solutions';
import { digest, readFrozen } from './frozen';
import { SIX_SITES_DATA, SIX_SITES_MODEL } from '../../src/fixtures/release-six-sites';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// Only with CORE_WASM (core/scripts/test.sh sets it right after building): in CI core/target is restored
// from a cache, so a default path would load a stale module (#38).
const WASM = ENV.CORE_WASM;
const DAY = 86400;
const date = (y: number, mo: number, d: number) => calendarToTdb({ year: y, month: mo, day: d, hour: 0, minute: 0, second: 0 });

/** Messages without timings (ms, and each stage's ms). */
function strip(m: FromPlanner): unknown {
  // Plans carry the physics model they were made with: the TypeScript's were model 2; this test's are
  // SIX_SITES_MODEL or, for the older references (solutionPlan), 3 (burn execution errors, #165, #205), flown here without errors (CoreEngine.setExact), so they are compared as model 2. onTarget (the as-flown verdict, #171) and the
  // correct result's side (the pass side it flew, remembered for Correct course, #207) are newer than the frozen planner.
  return JSON.parse(JSON.stringify(m, function (this: unknown, k: string, v: unknown) {
    return (k === 'ms' || k === 'onTarget' || (k === 'side' && 'onTarget' in (this as object)) ? undefined : k === 'model' && (v === SIX_SITES_MODEL || v === 3) ? 2 : v instanceof Float64Array ? Array.from(v, (x) => (Object.is(x, -0) ? '-0' : Number.isNaN(x) ? 'NaN' : x)) : typeof v === 'number' && !Number.isFinite(v) ? String(v) : Object.is(v, -0) ? '-0' : v);
  }));
}

it.skipIf(!WASM || !existsSync(WASM))('the planner worker on the core equals the frozen TypeScript planner bit for bit', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const module = await compileCore(new Uint8Array(readFileSync(WASM!)));
  await installAscentCore(module); // planAscent (nodes, staging) runs in the core (src/app/core-ascent.ts)
  const engine = await CoreEngine.create(module, asset, SIX_SITES_DATA);
  // On the data of physics model 5: propagations take the engine's own model (core/src/wasm.rs engine_propagate), and the
  // planner was frozen before the Moon's finer gravity (model 6, #281).
  // Frozen against the retired TypeScript, which flew burns exactly: no execution errors (physics model 3, #165).
  engine.setExact(true);
  const fp = WORLD_FINGERPRINT;
  const stats: CorePropagateStats = { core: 0 };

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
  const unhex = (h: string) => { const b = new DataView(new ArrayBuffer(8)); b.setBigUint64(0, BigInt('0x' + h)); return b.getFloat64(0); };
  const frozenInputs: Record<string, string[]> = (readFrozen('planner') as { inputs: Record<string, string[]> }).inputs;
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
      plan = { ...plan, data: fp, model: SIX_SITES_MODEL };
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
        let plan: MissionPlan = { ...initialPlan(MISSIONS[0], fp), model: SIX_SITES_MODEL };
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
        const plan = solutionPlan(m, defaultSite(m), fp, SOLUTIONS_MODEL2);
        let burn = 0;
        plan.burns.forEach((b, i) => { if (b.duration > plan.burns[burn].duration) burn = i; });
        await core.correct({ type: 'correct', id: 5, plan, missionId: id, burn, target: { body, altitude, theta: null, tArr: null } });
      },
    })),
  ];

  const runAll = async () => {
    const res: { name: string; out: FromPlanner[]; ms: number }[] = [];
    try {
      for (const j of jobs) {
        const out: FromPlanner[] = [];
        const core = plannerCore(engine, (m) => out.push(m), stats, { seedSmallBurns: false });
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

  // Twice: the first run builds its chunks; the second is timed.
  const coreRun = await runAll();
  const coreCalls = stats.core;
  const coreRun2 = await runAll();

  // Every job's messages (timings and progress excepted), frozen from the TypeScript planner
  // (core/fixtures/frozen/planner.json; never re-recorded to make a test pass).
  const got: Record<string, string> = {};
  for (let q = 0; q < jobs.length; q++) got[jobs[q].name] = digest(coreRun[q].out.filter((m) => m.type !== 'progress').map(strip));
  expect(got).toStrictEqual((readFrozen('planner') as { digests: Record<string, string> }).digests);
  const summary = jobs.map((j, q) => {
    const c = coreRun[q].out.find((m) => m.type === 'correct') as Extract<FromPlanner, { type: 'correct' }> | undefined;
    const it = c?.stages.reduce((s, x) => s + x.iterations, 0) ?? 0;
    return `${j.name}: ${c ? `${c.ok ? 'ok' : 'failed'}, ${c.stages.length} stages, ${it} iterations` : 'no correct'}; ${coreRun2[q].ms.toFixed(0)} ms`;
  });
  const coreMs = coreRun2.reduce((s, r) => s + r.ms, 0);
  console.log(`planner on the core: ${coreCalls} propagations; jobs ${coreMs.toFixed(0)} ms\n  ${summary.join('\n  ')}`);
  expect(coreCalls).toBeGreaterThan(100);
});
