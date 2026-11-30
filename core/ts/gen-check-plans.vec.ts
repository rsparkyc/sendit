/**
 * Writes scripts/leaderboard-check-plans.json: the plans the post-deploy
 * verifier check (scripts/leaderboard-check.mjs) sends to the deployed
 * functions, with the verdicts the TypeScript reference engine gives them:
 *   accepted  the lunar free return's reference solution from Kourou
 *   tampered  the same plan with its burn a minute early (misses the return)
 * Regenerate after a physics or mission version change (the check refuses
 * stale plans by their physics version):
 *   pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-check-plans.vec.ts
 * HEAVY_OUT=<file>: also writes a worst-case plan for timing (jupiter-saturn's
 * reference at the tightest tolerance the rules allow), not committed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { encodePlan } from '../../src/mission/plan';
import { solutionPlan } from '../../test/helpers/campaign-solutions';
import { createEngine } from '../../server/leaderboard/ts-engine';

const ASSET = new URL('../../src/physics/data/checkpoints-1950-2100.bin', import.meta.url).pathname;
const OUT = new URL('../../scripts/leaderboard-check-plans.json', import.meta.url).pathname;

it('writes the post-deploy check plans', () => {
  const e = createEngine({ checkpoints: new Uint8Array(readFileSync(ASSET)) });
  const m = CAMPAIGN.find((x) => x.id === 'lunar-free-return')!;
  const info = e.mission(m.id)!;
  const base = solutionPlan(m, 'kourou', e.fingerprint);
  const tampered = { ...base, burns: base.burns.map((b) => ({ ...b, start: b.start - 60 })) };
  const fly = (p: typeof base) => {
    const v = e.verify(e.decode(encodePlan(p)), info, { deadline: Date.now() + 600_000, maxSteps: 100_000 });
    return { plan: encodePlan(p), success: v.success, status: v.status, score: v.score, deltaV: v.deltaV, missionTime: v.missionTime, digest: v.digest };
  };
  const a = fly(base);
  const t = fly(tampered);
  if (!a.success || t.success || t.status !== 'ok') throw new Error('unexpected reference verdicts');
  const out = { physics: e.physicsVersion, missionId: m.id, missionVersion: info.version, accepted: a, tampered: t };
  writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
  const heavyOut = process.env.HEAVY_OUT;
  if (heavyOut) {
    const j = CAMPAIGN.find((x) => x.id === 'jupiter-saturn')!;
    const site = j.start.kind === 'launch' ? j.start.site : '';
    const p = { ...solutionPlan(j, site, e.fingerprint), rtol: 1e-12 };
    writeFileSync(heavyOut, JSON.stringify({ missionId: j.id, missionVersion: String(j.version), plan: encodePlan(p), reference: encodePlan(solutionPlan(j, site, e.fingerprint)) }));
  }
});
