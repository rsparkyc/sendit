import { describe, expect, it } from 'vitest';
import { CAMPAIGN, initialMissionPlan, makePlan, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { loadTestCore } from './core-test-module';
import { canonicalDigest } from '../fixtures/canonical';
import frozen from '../fixtures/core-check.json';
import * as M2 from '../fixtures/model2-replay';
import * as STAGED from '../fixtures/staged-replay';

// The Rust core as the replay engine (Node, wasm). Skipped without a module (core-test-module.ts);
// core/scripts/test.sh runs it with CORE_WASM for the scalar and the SIMD module.
const engine = await loadTestCore();

/** The check page's cases (src/check/core-worker.ts), pinned in src/fixtures/core-check.json. */
export function checkCases(fp: string): { name: string; plan: MissionPlan; missionId: string }[] {
  return [
    { name: 'model2 (sandbox)', plan: makePlan({ ...M2.PLAN, data: fp }), missionId: 'sandbox' },
    { name: 'staged (sandbox)', plan: makePlan({ ...STAGED.PLAN, data: fp }), missionId: 'sandbox' },
    ...CAMPAIGN.filter((m) => m.maxDuration <= 12 * 86400).map((m) => ({ name: `${m.id} initial plan`, plan: initialMissionPlan(m, fp), missionId: m.id })),
  ];
}

describe.skipIf(!engine)('the Rust core as the replay engine (Node, wasm)', () => {
  it('flies the pinned fixtures and short campaign plans to the frozen V8 results, bit for bit', async () => {
    expect(frozen.data).toBe(WORLD_FINGERPRINT);
    const cases = checkCases(WORLD_FINGERPRINT);
    expect(cases.map((c) => c.name)).toEqual(Object.keys(frozen.cases));
    for (const c of cases) {
      const def = CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
      const want = frozen.cases[c.name as keyof typeof frozen.cases];
      const full = engine!.replayFull(c.plan, c.missionId, def, 6);
      expect(full.result.digest, c.name).toBe(want.digest);
      // The whole ReplayResult, Evaluation and every sample (src/fixtures/canonical.ts).
      expect(await canonicalDigest({ result: full.result, evaluation: full.evaluation, samples: full.samples }), c.name).toBe(want.full);
      // The plain replay call agrees with the full one.
      const plain = engine!.replay(c.plan, c.missionId, 6);
      expect(plain.digest).toBe(want.digest);
      expect(Array.from(plain.samples)).toEqual(Array.from(full.samples));
    }
    expect(frozen.cases['model2 (sandbox)'].digest).toBe(M2.DIGEST);
    expect(frozen.cases['staged (sandbox)'].digest).toBe(STAGED.DIGEST);
  }, 120_000);
});
