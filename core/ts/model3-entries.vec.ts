/**
 * Entries already on the leaderboard from physics models 3 and 4: a release re-verifies them (issues #207, #243), which
 * sends their stored plans as they are, with allowVersionMismatch (server/leaderboard/reverify.ts). The verifier must give
 * every one the values and digest it was accepted with: the frozen answers of core/fixtures/frozen/lambda-parity.json, and
 * the check plans of the model-3 release (test/fixtures/check-plans-model3.json, as deployed). The page opens the same plans as
 * finished model-4 flights (seeds.ts carryOver): those must come to the same too.
 *
 *   CORE_WASM=public/core/sendit_core.wasm pnpm vitest run --config core/ts/vitest.config.ts core/ts/model3-entries.vec.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { decodePlan, encodePlan } from '../../src/mission/plan';
import { carryOver } from '../../src/mission/seeds';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { SOLUTIONS, solutionPlan } from '../../test/helpers/campaign-solutions';
import { wasmVerifier } from './wasm-verifier';

const WASM = process.env.CORE_WASM ?? '';
const json = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url).pathname, 'utf8'));
/* eslint-disable @typescript-eslint/no-explicit-any */
const values = (f: any) => ({ score: f.score, deltaV: f.deltaV, missionTime: f.missionTime, digest: f.digest });

it.skipIf(!WASM || !existsSync(WASM))('model-3 entries re-verify to what they were accepted with', async () => {
  const verify = await wasmVerifier(WASM);
  const fly = (id: string, version: number, plan: string, allowVersionMismatch: boolean): any => verify({ op: 'verify', missionId: id, missionVersion: String(version), plan, maxSteps: 100_000, allowVersionMismatch } as never);
  const frozen = json('../fixtures/frozen/lambda-parity.json');
  const accepted = new Map<string, any>(frozen.map((c: any) => [c.name, c]));
  let n = 0;
  for (const m of CAMPAIGN) {
    for (const site of Object.keys(SOLUTIONS[m.id] ?? {})) {
      const old = solutionPlan(m, site, WORLD_FINGERPRINT);
      expect(old.model).toBe(3);
      const r = fly(m.id, m.version, encodePlan(old), true);
      const was = accepted.get(`${m.id}/${site}`);
      // (Two references enter Mars's atmosphere after the orbits that count, and were refused then too.)
      expect(r.flight?.success, `${m.id}/${site}`).toBe(was.status === 200);
      if (was.status === 200) expect(values(r.flight), `${m.id}/${site}`).toEqual(was.body.result);
      else expect([r.flight.outcome, r.flight.digest], `${m.id}/${site}`).toEqual([was.body.detail.outcome, was.body.detail.digest]);
      expect(values(fly(m.id, m.version, encodePlan(carryOver(old)), false).flight), `${m.id}/${site}, opened in the game`).toEqual(values(r.flight));
      // A new submission of the old plan is refused, not re-judged.
      expect(fly(m.id, m.version, encodePlan(old), false).error).toBe('version-mismatch');
      n++;
    }
  }
  const check = json('../../test/fixtures/check-plans-model3.json');
  const version = CAMPAIGN.find((x) => x.id === check.missionId)!.version;
  for (const c of [check.accepted, check.tampered]) {
    const f = fly(check.missionId, version, c.plan, true).flight;
    expect(decodePlan(c.plan).model).toBe(3);
    expect({ success: f.success, digest: f.digest }).toEqual({ success: c.success, digest: c.digest });
    if (c.success) expect(values(f)).toEqual(values(c));
  }
  // Model 4: the check plans of its release, by re-verification and as a flight begun before this one and submitted after it.
  const check4 = json('../../test/fixtures/check-plans-model4.json');
  for (const c of [check4.accepted, check4.tampered]) {
    expect(decodePlan(c.plan).model).toBe(4);
    for (const allow of [true, false]) {
      const f = fly(check4.missionId, version, c.plan, allow).flight;
      expect({ success: f.success, digest: f.digest, ...values(f) }).toEqual({ success: c.success, ...values(c) });
    }
  }
  console.log(`${n} model-3 references and the check plans of models 3 and 4 re-verified to the same values and digests`);
});
