/**
 * Flights of physics models 3 to 6 still replay in the core to the values they were accepted with (what the frozen
 * answers rest on), and this release takes none of them. The boards of the missions' new versions start empty, so
 * nothing re-verifies them; were an old board ever re-verified, on that release's missions, this is what it would get:
 * stored plans sent as they are, with allowVersionMismatch (server/leaderboard/reverify.ts).
 *
 *   CORE_WASM=public/core/sendit_core.wasm pnpm vitest run --config core/ts/vitest.config.ts core/ts/model3-entries.vec.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { findSite } from '../../src/mission/launch';
import { decodePlan, encodePlan } from '../../src/mission/plan';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { RELEASE3_CAMPAIGN, RELEASE3_DATA } from '../../src/fixtures/release3';
import { RELEASE6_CAMPAIGN, RELEASE6_DATA } from '../../src/fixtures/release6';
import { SIX_SITES_CAMPAIGN, SIX_SITES_DATA } from '../../src/fixtures/release-six-sites';
import { SOLUTIONS_MODEL3, solutionPlan } from '../../test/helpers/campaign-solutions';
import { flownToEnd } from '../../test/helpers/hash-seeds';
import { wasmVerifier } from './wasm-verifier';

const WASM = process.env.CORE_WASM ?? '';
const json = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url).pathname, 'utf8'));
/* eslint-disable @typescript-eslint/no-explicit-any */
const values = (f: any) => ({ score: f.score, deltaV: f.deltaV, missionTime: f.missionTime, digest: f.digest });

it.skipIf(!WASM || !existsSync(WASM))('flights of models 3 to 6 replay to what they were accepted with, and are not taken now', async () => {
  const now = await wasmVerifier(WASM), then = await wasmVerifier(WASM, RELEASE3_DATA);
  /** Re-verified on the missions of its release. */
  const fly = (id: string, version: number, plan: string): any => then({ op: 'verify', missionId: id, missionVersion: String(version), plan, maxSteps: 100_000, allowVersionMismatch: true } as never);
  /** Submitted now. */
  const submit = (id: string, plan: string): any => now({ op: 'verify', missionId: id, missionVersion: String(CAMPAIGN.find((x) => x.id === id)!.version), plan, maxSteps: 100_000, allowVersionMismatch: false } as never);
  const frozen = json('../fixtures/frozen/lambda-parity.json');
  const accepted = new Map<string, any>(frozen.map((c: any) => [c.name, c]));
  let n = 0;
  for (const m of RELEASE3_CAMPAIGN) {
    for (const site of Object.keys(SOLUTIONS_MODEL3[m.id] ?? {})) {
      const old = solutionPlan(m, site, WORLD_FINGERPRINT, SOLUTIONS_MODEL3);
      expect(old.model).toBe(3);
      const r = fly(m.id, m.version, encodePlan(old));
      const was = accepted.get(`${m.id}/${site}`);
      // (Two references enter Mars's atmosphere after the orbits that count, and were refused then too.)
      expect(r.flight?.success, `${m.id}/${site}`).toBe(was.status === 200);
      if (was.status === 200) expect(values(r.flight), `${m.id}/${site}`).toEqual(was.body.result);
      else expect([r.flight.outcome, r.flight.digest], `${m.id}/${site}`).toEqual([was.body.detail.outcome, was.body.detail.digest]);
      const old4 = encodePlan(flownToEnd(old));
      expect(decodePlan(old4).model).toBe(4);
      expect(values(fly(m.id, m.version, old4).flight), `${m.id}/${site}, as a flight of model 4`).toEqual(values(r.flight));
      // (A site that has been removed since is refused first: the plan is not valid.)
      for (const p of [encodePlan(old), old4]) expect(submit(m.id, p).error, `${m.id}/${site}`).toBe(findSite(site) ? 'version-mismatch' : 'invalid-plan');
      n++;
    }
  }
  const check = json('../../test/fixtures/check-plans-model3.json');
  const version = RELEASE3_CAMPAIGN.find((x) => x.id === check.missionId)!.version;
  for (const c of [check.accepted, check.tampered]) {
    const f = fly(check.missionId, version, c.plan).flight;
    expect(decodePlan(c.plan).model).toBe(3);
    expect({ success: f.success, digest: f.digest }).toEqual({ success: c.success, digest: c.digest });
    if (c.success) expect(values(f)).toEqual(values(c));
  }
  const check4 = json('../../test/fixtures/check-plans-model4.json');
  for (const c of [check4.accepted, check4.tampered]) {
    expect(decodePlan(c.plan).model).toBe(4);
    const f = fly(check4.missionId, version, c.plan).flight;
    expect({ success: f.success, digest: f.digest, ...values(f) }).toEqual({ success: c.success, ...values(c) });
    expect(submit(check4.missionId, c.plan).error).toBe('version-mismatch');
  }
  // Models 5 and 6, on the missions of the last release of each (their references: lambda-parity-six-sites.json, lambda-parity-model6.json).
  for (const [model, data, campaign] of [[5, SIX_SITES_DATA, SIX_SITES_CAMPAIGN], [6, RELEASE6_DATA, RELEASE6_CAMPAIGN]] as const) {
    const last = await wasmVerifier(WASM, data);
    const plans = json(`../../test/fixtures/check-plans-model${model}.json`);
    for (const c of [plans.accepted, plans.tampered]) {
      expect(decodePlan(c.plan).model).toBe(model);
      const version = String(campaign.find((x) => x.id === plans.missionId)!.version);
      const f = (last({ op: 'verify', missionId: plans.missionId, missionVersion: version, plan: c.plan, maxSteps: 100_000, allowVersionMismatch: false } as never) as any).flight;
      expect({ success: f.success, ...values(f) }).toEqual({ success: c.success, ...values(c) });
      expect(submit(plans.missionId, c.plan).error).toBe('version-mismatch');
    }
  }
  console.log(`${n} model-3 references and the check plans of models 3 to 6 replayed to the same values and digests, and refused as submissions`);
});
