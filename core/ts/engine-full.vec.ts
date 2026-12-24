/**
 * The browser engine's full result against the retired TypeScript, in V8
 * (Node): for every plan of the replay corpus (core/ts/replay-corpus.ts: the
 * pinned fixtures, state starts, every campaign reference and its
 * perturbations) and every campaign mission's initial plan, the app's call
 * CoreEngine.replayFull (engine_replay_full: the result and the evaluation
 * serialised by core/src/mission/wire.rs) at 2 and 12 samples per step must
 * give, bit for bit, what the TypeScript's replayWithSamples + evaluateMission
 * gave: the SHA-256 of the canonical form of every ReplayResult and Evaluation
 * field and every sample, frozen in core/fixtures/frozen/engine-full.json
 * before the TypeScript physics was deleted (never re-recorded to make a test
 * pass). Those are for the missions of the release of physics model 3
 * (src/fixtures/release3.ts), so the engine flies them on that release's data.
 *
 * The campaign as it is now (its references, solved for model 5, and the
 * initial plans, 2 samples per step) has its results in engine-full-model5.json,
 * recorded from the core: they pin it across architectures and later changes. Run by core/scripts/test.sh for the scalar and the SIMD module
 * (CORE_WASM=path; skipped without it).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileCore, CoreEngine } from '../../src/app/core-engine';
import { encodePlan, initialMissionPlan, WORLD_FINGERPRINT, type MissionDefinition } from '../../src/app/mission-layer';
import { RELEASE3_CAMPAIGN, RELEASE3_DATA } from '../../src/fixtures/release3';
import { CORPUS_MODEL, currentCorpus, replayCorpus } from './replay-corpus';
import { ADD, addFrozen, digest, FREEZE, readFrozen, writeFrozen } from './frozen';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// Only with CORE_WASM (test.sh sets it right after building): in CI core/target is restored from a
// cache, so a default path would fly a stale module (#38).
const WASM = ENV.CORE_WASM ?? '';

/** Scalar leaves (numbers, strings, booleans, null) of a value. */
function leaves(v: unknown): number {
  if (v === undefined) return 0;
  if (v === null || typeof v !== 'object') return 1;
  let n = 0;
  for (const x of Object.values(v as object)) n += leaves(x);
  return n;
}

it.skipIf(!WASM || !existsSync(WASM))('engine_replay_full equals the frozen TypeScript results bit for bit', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(WASM))), asset, RELEASE3_DATA);
  const fp = WORLD_FINGERPRINT;
  const byId = (id: string): MissionDefinition | null => RELEASE3_CAMPAIGN.find((m) => m.id === id) ?? null;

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
  for (const m of RELEASE3_CAMPAIGN) add(`${m.id}/initial`, m.id, { ...initialMissionPlan(m, fp), model: CORPUS_MODEL }); // as frozen
  const frozen: Record<string, string> = readFrozen('engine-full');
  // Campaign references flown as the sandbox (no evaluation, sandbox spheres): the eight recorded, wherever a new mission goes in the campaign.
  for (const c of replayCorpus(fp).filter((x) => x.reference && `${x.name}/as-sandbox perStep 2` in frozen)) add(`${c.name}/as-sandbox`, 'sandbox', c.plan);

  const got: Record<string, string> = {};
  let values = 0;
  const outcomes = new Map<string, number>();
  let evaluated = 0;
  for (const c of cases) {
    const def = byId(c.id);
    for (const perStep of [2, 12]) {
      const core = engine.replayFull(c.plan, c.id, def, perStep);
      got[`${c.name} perStep ${perStep}`] = digest({ result: core.result, evaluation: core.evaluation, samples: core.samples });
      values += core.samples.length + leaves(core.result) + leaves(core.evaluation);
      if (perStep === 12) {
        outcomes.set(core.result.outcome, (outcomes.get(core.result.outcome) ?? 0) + 1);
        if (core.evaluation) evaluated++;
      }
    }
  }
  expect(got).toStrictEqual(frozen);
  console.log(`engine-full (${WASM.split('/').slice(-4).join('/')}): ${cases.length} plans x 2 sample densities, ${evaluated} evaluations, outcomes ${JSON.stringify(Object.fromEntries(outcomes))}, ${values} values, all equal to the frozen TypeScript results`);
});

it.skipIf(!WASM || !existsSync(WASM))('the campaign as it is now flies to its frozen results bit for bit', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(WASM))), asset);
  const got: Record<string, string> = {};
  for (const c of currentCorpus(WORLD_FINGERPRINT)) {
    const r = engine.replayFull(c.plan, c.mission!.id, c.mission!, 2);
    if (c.reference) expect(r.evaluation?.success, c.name).toBe(true);
    got[c.name] = digest({ result: r.result, evaluation: r.evaluation, samples: r.samples });
  }
  // FREEZE=1 re-records from the core (a deliberate mission change); git diff must show only the changed missions' entries.
  if (FREEZE) return writeFrozen('engine-full-model5', got);
  const frozen: Record<string, string> = readFrozen('engine-full-model5');
  if (ADD) console.log('engine-full-model5.json: added', addFrozen('engine-full-model5', new Map(Object.entries(frozen)), new Map(Object.entries(got)), Object.fromEntries));
  else expect(got).toStrictEqual(frozen);
});
