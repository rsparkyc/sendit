/**
 * Writes scripts/leaderboard-check-plans.json: the plans the post-deploy
 * verifier check (scripts/leaderboard-check.mjs) sends to the deployed
 * functions, with the verdicts the Rust verifier gives them as flown (burn
 * execution errors included, from the seeds in the plan, exactly as production flies them):
 *   accepted  the lunar free return from Kourou as the test pilot flies it (test/helpers/pilot.ts, fixed seeds): the
 *             references are flights of an older model
 *   tampered  the same plan with every burn a minute early (misses the return)
 * The verdicts come from the native Lambda binary (core/src/bin/lambda.rs,
 * through its Runtime API loop, the production code) and must equal the
 * WebAssembly verifier's when CORE_WASM is also given.
 * Regenerate after a physics or mission version change (the check refuses
 * stale plans by their physics version; README, "Deploy pipeline"):
 *   (cd core && cargo build --release --bin lambda)
 *   LAMBDA_BIN=core/target/release/lambda pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-check-plans.vec.ts
 * The pilot needs the web core too (sh core/scripts/build-web.sh). Skipped without LAMBDA_BIN.
 */
import { writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { encodePlan, type MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { loadTestCore } from '../../src/app/core-test-module';
import { designPlan, flyMission } from '../../test/helpers/pilot';
import { nativeLambda } from './native-lambda';
import { CHECKPOINTS, wasmVerifier } from './wasm-verifier';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const BIN = ENV.LAMBDA_BIN ?? '';
const WASM = ENV.CORE_WASM ?? '';
const OUT = new URL('../../scripts/leaderboard-check-plans.json', import.meta.url).pathname;

it.skipIf(!BIN)('writes the post-deploy check plans', async () => {
  const m = CAMPAIGN.find((x) => x.id === 'lunar-free-return')!;
  const missionVersion = String(m.version);
  const pilot = await loadTestCore();
  if (!pilot) throw new Error('no web core: sh core/scripts/build-web.sh');
  const base = (await flyMission(pilot, m, 1, designPlan(m, 'kourou'))).plan;
  if (base.model !== PHYSICS_MODEL) throw new Error(`the pilot flew model ${base.model}`);
  const tampered: MissionPlan = { ...base, burns: base.burns.map((b) => ({ ...b, start: b.start - 60 })) };
  const lambda = await nativeLambda(BIN, { CHECKPOINTS, MAX_CHUNKS: '6' });
  const wasm = WASM ? await wasmVerifier(WASM) : null;
  try {
    // The request leaderboard-check.mjs sends to the deployed verify function.
    const fly = async (p: MissionPlan) => {
      const req = { op: 'verify', missionId: m.id, missionVersion, plan: encodePlan(p), maxSteps: 100000 };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = (await lambda.invoke(req)) as any;
      if (!r.ok || !r.flight) throw new Error(`verifier refused: ${JSON.stringify(r).slice(0, 400)}`);
      if (wasm) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const w = wasm(req) as any;
        const strip = (f: Record<string, unknown>) => ({ ...f, ms: 0 });
        if (!isDeepStrictEqual(strip(w.flight), strip(r.flight))) throw new Error(`wasm and native differ: ${JSON.stringify(w.flight)} vs ${JSON.stringify(r.flight)}`);
      }
      const f = r.flight;
      return { physics: r.physics as string | undefined, out: { plan: req.plan, success: f.success, status: f.status, score: f.score, deltaV: f.deltaV, missionTime: f.missionTime, digest: f.digest } };
    };
    const a = await fly(base);
    const t = await fly(tampered);
    // What leaderboard-check.mjs asserts against the live verifier.
    if (a.out.status !== 'ok' || !a.out.success || t.out.status !== 'ok' || t.out.success) throw new Error(`unexpected reference verdicts: ${JSON.stringify([a.out, t.out]).slice(0, 600)}`);
    const out = { physics: a.physics ?? '', missionId: m.id, missionVersion, accepted: a.out, tampered: t.out };
    if (!/^\d+\.[0-9a-f]+$/.test(out.physics)) throw new Error(`no physics version in the reply: ${out.physics}`);
    writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
  } finally {
    lambda.close();
  }
});
