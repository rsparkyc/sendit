/// <reference lib="webworker" />
/**
 * The Rust core (WebAssembly) in this browser against the results pinned on V8
 * (src/fixtures/core-check.json, frozen from the retired TypeScript engine):
 * each case is flown with the game's call (CoreEngine.replayFull) and compared
 * by its digest and by the SHA-256 of the whole ReplayResult, Evaluation and
 * every trajectory sample (src/fixtures/canonical.ts), so one differing bit
 * anywhere fails the case.
 *
 * Cases: the pinned model-2 and staged fixtures (sandbox spheres) and the
 * initial plan of every campaign mission of 12 days or less, and the seeded
 * model-4 flights of src/fixtures/seeded-replay.ts (mission options:
 * their spheres, stopOnAtmosphere, vehicle ascents).
 */
import { CAMPAIGN, initialMissionPlan, makePlan, WORLD_FINGERPRINT, type MissionPlan } from '../app/mission-layer';
import { canonicalDigest } from '../fixtures/canonical';
import frozen from '../fixtures/core-check.json';
import * as M2 from '../fixtures/model2-replay';
import * as SEEDED from '../fixtures/seeded-replay';
import * as STAGED from '../fixtures/staged-replay';
import { onCore } from './load-core';

export type { CoreCheckInput } from './load-core';

export interface CoreCase {
  name: string;
  /** The core's digest here, and the one pinned on V8. */
  coreDigest: string;
  pinned: string;
  /** What differs from the pinned results (null: bit-identical). */
  mismatch: string | null;
  samples: number;
  coreMs: number;
}

export interface CoreCheckResult {
  cases: CoreCase[];
  /** Wall time, ms: loading (module compile on the page, asset, engine), and all of it. */
  loadMs: number;
  totalMs: number;
  moduleBytes: number;
}

/** The check page's cases, in the order of src/fixtures/core-check.json. */
function cases(fp: string): { name: string; plan: MissionPlan; missionId: string; pin?: { digest: string; full: string } }[] {
  // Frozen with physics model 3 (burn errors from a hash of each burn).
  const of3 = (plan: MissionPlan): MissionPlan => ({ ...plan, model: 3 });
  return [
    { name: 'model2 (sandbox)', plan: of3(makePlan({ ...M2.PLAN, data: fp })), missionId: 'sandbox' },
    { name: 'staged (sandbox)', plan: of3(makePlan({ ...STAGED.PLAN, data: fp })), missionId: 'sandbox' },
    ...CAMPAIGN.filter((m) => m.maxDuration <= 12 * 86400).map((m) => ({ name: `${m.id} initial plan`, plan: of3(initialMissionPlan(m, fp)), missionId: m.id })),
    // Physics model 4: errors from the seeds in the plan (src/fixtures/seeded-replay.ts).
    { name: 'seeded, flown to the end', plan: { ...makePlan({ ...SEEDED.PLAN, data: fp }), model: SEEDED.MODEL }, missionId: 'sandbox', pin: { digest: SEEDED.DIGEST, full: SEEDED.FULL } },
    { name: 'seeded, burn 2 not fired', plan: { ...makePlan({ ...SEEDED.HALF_PLAN, data: fp }), model: SEEDED.MODEL }, missionId: 'sandbox', pin: { digest: SEEDED.HALF_DIGEST, full: SEEDED.HALF_FULL } },
  ];
}

onCore(async (engine, { moduleBytes, compileMs, t0 }): Promise<CoreCheckResult> => {
  const loadMs = compileMs + performance.now() - t0;
  const pinned = frozen.cases as Record<string, { digest: string; full: string }>;
  const out: CoreCase[] = [];
  if (frozen.data !== WORLD_FINGERPRINT) throw new Error(`core-check.json was frozen for data ${frozen.data}, the app's is ${WORLD_FINGERPRINT}`);
  for (const c of cases(WORLD_FINGERPRINT)) {
    const want = c.pin ?? pinned[c.name];
    if (!want) throw new Error(`core-check.json has no case "${c.name}"`);
    const def = CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
    const a = performance.now();
    const r = engine.replayFull(c.plan, c.missionId, def, 6);
    const coreMs = performance.now() - a;
    const full = await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples });
    const mismatch = r.result.digest !== want.digest ? `digest ${r.result.digest}, V8 ${want.digest}` : full !== want.full ? `result, evaluation or samples differ (sha256 ${full.slice(0, 16)}, V8 ${want.full.slice(0, 16)})` : null;
    out.push({ name: c.name, coreDigest: r.result.digest, pinned: want.digest, mismatch, samples: r.samples.length / 8, coreMs });
  }
  return { cases: out, loadMs, totalMs: compileMs + performance.now() - t0, moduleBytes };
});
