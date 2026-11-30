/**
 * The browser engine's full result against the TypeScript, in V8 (Node): for
 * every plan of the replay corpus (core/ts/replay-corpus.ts: the pinned
 * fixtures, state starts, every campaign reference and its perturbations) and
 * every campaign mission's initial plan, the app's call
 *   replayWithSamples(plan, world, replayOptions(def), perStep)
 *   evaluateMission(def, result, world, plan.epoch, plan)
 * and CoreEngine.replayFull (engine_replay_full: the result and the
 * evaluation serialised by core/src/mission/wire.rs, decoded by
 * decodeCoreJson) must agree bit for bit: every ReplayResult and Evaluation
 * field, and every sample. Run by core/scripts/test.sh for the scalar and the
 * SIMD module (CORE_WASM=path; skipped without it).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compareFull, compileCore, CoreEngine } from '../../src/app/core-engine';
import { CAMPAIGN, encodePlan, evaluateMission, initialMissionPlan, makeWorld, replayWithSamples, type MissionDefinition } from '../../src/app/mission-layer';
import { BODY_DATA, ReplayEphemeris } from '../../src/app/physics';
import { replayOptions } from '../../src/app/replay-options';
import { replayCorpus } from './replay-corpus';
import { digest, FREEZE, readFrozen, writeFrozen } from './frozen';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// Only with CORE_WASM (test.sh sets it right after building): `pnpm core:vectors` runs before the build, and in
// CI core/target is restored from a cache, so a default path would fly a stale module (#38).
const WASM = ENV.CORE_WASM ?? '';

/** Scalar leaves (numbers, strings, booleans, null) of a value. */
function leaves(v: unknown): number {
  if (v === undefined) return 0;
  if (v === null || typeof v !== 'object') return 1;
  let n = 0;
  for (const x of Object.values(v as object)) n += leaves(x);
  return n;
}

it.skipIf(!WASM || !existsSync(WASM))('engine_replay_full equals replayWithSamples + evaluateMission bit for bit', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(WASM))), asset);
  const eph = new ReplayEphemeris();
  eph.installCheckpoints(asset);
  const world = makeWorld(eph.physics, BODY_DATA);
  const fp = world.fingerprint;
  const byId = (id: string): MissionDefinition | null => CAMPAIGN.find((m) => m.id === id) ?? null;

  const cases: { name: string; id: string; plan: Parameters<typeof encodePlan>[0] }[] = [];
  const seen = new Set<string>();
  const add = (name: string, id: string, plan: Parameters<typeof encodePlan>[0]) => {
    let key: string;
    try {
      key = `${id}\n${encodePlan(plan)}`;
    } catch {
      return; // not encodable: the worker never sees it
    }
    if (!seen.has(key)) {
      seen.add(key);
      cases.push({ name, id, plan });
    }
  };
  for (const c of replayCorpus(fp)) add(c.name, c.mission?.id ?? 'sandbox', c.plan);
  for (const m of CAMPAIGN) add(`${m.id}/initial`, m.id, initialMissionPlan(m, fp));
  // A campaign reference flown as the sandbox (no evaluation, sandbox spheres).
  for (const c of replayCorpus(fp).filter((x) => x.reference).slice(0, 8)) add(`${c.name}/as-sandbox`, 'sandbox', c.plan);

  // The TypeScript's full result per case, frozen (core/fixtures/frozen/engine-full.json, FREEZE=1 writes it).
  const frozen: Record<string, string> = FREEZE ? {} : readFrozen('engine-full');
  const got: Record<string, string> = {};
  let values = 0;
  const outcomes = new Map<string, number>();
  let evaluated = 0;
  for (const c of cases) {
    // Chunks: the TypeScript builds what its replay needs; the core builds its own from the asset.
    const def = byId(c.id);
    for (const perStep of [2, 12]) {
      const ts = replayWithSamples(c.plan, world, replayOptions(def), perStep);
      const evaluation = evaluateMission(def, ts.result, world, c.plan.epoch, c.plan);
      const core = engine.replayFull(c.plan, c.id, def, perStep);
      expect(compareFull({ result: ts.result, evaluation, samples: ts.samples }, core), `${c.name} perStep ${perStep}`).toBeNull();
      const key = `${c.name} perStep ${perStep}`;
      const d = digest({ result: core.result, evaluation: core.evaluation, samples: core.samples });
      expect(digest({ result: ts.result, evaluation, samples: ts.samples }), `${key}: canonical form`).toBe(d);
      got[key] = d;
      values += ts.samples.length + leaves(ts.result) + leaves(evaluation);
      if (perStep === 12) {
        outcomes.set(ts.result.outcome, (outcomes.get(ts.result.outcome) ?? 0) + 1);
        if (evaluation) evaluated++;
      }
    }
  }
  if (FREEZE) writeFrozen('engine-full', got);
  else expect(got).toStrictEqual(frozen);
  console.log(`engine-full (${WASM.split('/').slice(-4).join('/')}): ${cases.length} plans x 2 sample densities, ${evaluated} evaluations, outcomes ${JSON.stringify(Object.fromEntries(outcomes))}, ${values} values compared, 0 mismatches`);
});
