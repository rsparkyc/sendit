/**
 * The check page's cases of the campaign as it is now, src/fixtures/core-check-high-apogee.json: the default site's reference
 * of every mission of 12 days or less, flown to its end. The check page (check.html) and src/app/core-engine.test.ts hold
 * every engine to them. FREEZE=add (scripts/add-frozen.sh) adds the cases of new missions; those already there must come
 * out as they are (src/fixtures/frozen-add.ts). FREEZE=1 records all of them again (a deliberate mission change).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileCore, CoreEngine } from '../../src/app/core-engine';
import { CAMPAIGN, encodePlan, WORLD_FINGERPRINT } from '../../src/app/mission-layer';
import { canonicalDigest } from '../../src/fixtures/canonical';
import { addOnly } from '../../src/fixtures/frozen-add';
import { defaultSite, flownSolution } from '../../test/helpers/campaign-solutions';
import { ADD, FREEZE } from './frozen';

const FILE = new URL('../../src/fixtures/core-check-high-apogee.json', import.meta.url);
interface Pin { missionId: string; plan: string; digest: string; full: string }

it.skipIf(!ADD && !FREEZE)('adds the check page\'s cases of new missions', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(process.env.CORE_WASM!))), asset);
  const file = JSON.parse(readFileSync(FILE, 'utf8')) as { data: string; cases: Record<string, Pin> };
  expect(file.data).toBe(WORLD_FINGERPRINT);
  const made = new Map<string, Pin>();
  for (const m of CAMPAIGN.filter((x) => x.maxDuration <= 12 * 86400)) {
    const plan = flownSolution(m, defaultSite(m), WORLD_FINGERPRINT);
    const r = engine.replayFull(plan, m.id, m, 6);
    made.set(`${m.id} reference`, { missionId: m.id, plan: encodePlan(plan), digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) });
  }
  const before = Object.keys(file.cases);
  const all = FREEZE ? made : addOnly('core-check-high-apogee.json', new Map(Object.entries(file.cases)), made);
  if (FREEZE || all.size > before.length) writeFileSync(FILE, `${JSON.stringify({ ...file, cases: Object.fromEntries(all) }, null, 1)}\n`);
  console.log('core-check-high-apogee.json: added', [...all.keys()].filter((x) => !before.includes(x)));
});
