/**
 * Replay timing benchmark for issue #6 (cache the flight up to the last edit).
 * Skipped unless BENCH=1:
 *
 *   BENCH=1 scripts/lease.sh --preset unit -- pnpm vitest run test/replay-bench.test.ts
 *
 * Flies campaign reference solutions (test/fixtures/campaign-solutions.json) in
 * the Rust core (WASM), the engine the editor's replay worker uses for every
 * edit (src/app/replay-worker.ts -> CoreEngine.replayFull). Ephemeris chunks are
 * built first and timed separately (the worker keeps them across edits).
 *
 * "after last burn": a replay cut at the end of the last burn is bit-identical
 * to the start of the full one (the worker's preview relies on this), so
 * full - prefix is the time a checkpoint just before a late burn could save
 * (an upper bound: a resumed run still flies the edited burn itself).
 */
import { describe, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { missionById } from '../src/app/missions';
import { WORLD_FINGERPRINT } from '../src/app/mission-layer';
import { Ephemeris } from '../src/app/physics';
import { defaultSite, solutionPlan } from './helpers/campaign-solutions';
import type { CompleteMission } from '../src/mission/objectives';

const BENCH = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.BENCH;
/** [mission, duration override (days) or 0]: the last row coasts the Jupiter-Saturn plan on to 20 years. */
const CASES: [string, number][] = [['lunar-free-return', 0], ['mars-orbit', 0], ['venus-to-mercury', 0], ['solar-escape', 0], ['jupiter-saturn', 0], ['jupiter-saturn', 7305]];
const RUNS = 5;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe.skipIf(!BENCH)('replay timing (issue #6)', () => {
  it('full replay vs flight duration, and the share after the last burn', { timeout: 600_000 }, async () => {
    const engine = await loadTestCore();
    if (!engine) throw new Error('no core module: run core/scripts/build-web.sh');
    const layout = new Ephemeris();
    const rows: string[] = ['| mission | flight (d) | burns | steps | chunks (ms, once) | full replay (ms), perStep 12 / 2 | prefix to last burn end (ms) | after last burn (ms, %) |', '|---|---|---|---|---|---|---|---|'];
    for (const [id, days] of CASES) {
      const m = missionById(id)!;
      const sol = solutionPlan(m.def as unknown as CompleteMission, defaultSite(m.def as unknown as CompleteMission), WORLD_FINGERPRINT);
      const plan = days ? { ...sol, duration: days * 86400 } : sol;
      const t0 = performance.now();
      for (let k = layout.chunkIndex(plan.epoch - 3600); k <= layout.chunkIndex(plan.epoch + plan.duration + 3600); k++) engine.ensureChunk(k);
      const chunkMs = performance.now() - t0;
      const lastBurnEnd = Math.max(...plan.burns.map((b) => b.start + b.duration));
      const time = (p: typeof plan, perStep: number) => {
        engine.replayFull(p, id, m.def, perStep); // warm
        const ms: number[] = [];
        let steps = 0;
        for (let i = 0; i < RUNS; i++) {
          const a = performance.now();
          const r = engine.replayFull(p, id, m.def, perStep);
          ms.push(performance.now() - a);
          steps = r.result.steps;
        }
        return { ms: median(ms), steps };
      };
      const full = time(plan, 12);
      const lean = time(plan, 2);
      const prefix = time({ ...plan, duration: lastBurnEnd }, 12);
      const after = full.ms - prefix.ms;
      rows.push(`| ${id} | ${(plan.duration / 86400).toFixed(1)} | ${plan.burns.length} | ${full.steps} | ${chunkMs.toFixed(0)} | ${full.ms.toFixed(1)} / ${lean.ms.toFixed(1)} | ${prefix.ms.toFixed(1)} (last burn ends ${(lastBurnEnd / 86400).toFixed(1)} d) | ${after.toFixed(1)} (${((100 * after) / full.ms).toFixed(0)}%) |`);
    }
    console.log(`\n${rows.join('\n')}\n`);
  });
});
